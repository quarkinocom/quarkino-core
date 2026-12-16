import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * An account's role, status and address leave a trace (#756).
 *
 * The registry's reason for tracking `User` is that "an account is the record a
 * person disputes", and the sharpest version of that is who was made an
 * administrator and when. Seven write paths changed a tracked column and
 * recorded nothing: the two privilege guards, the erasure tombstone, the three
 * pending-email steps and the consent switch.
 *
 * ## Why these assertions are behavioural and not structural
 *
 * `test/unit/history-capture-sites.test.ts` already asserts that a capture call
 * EXISTS in each of these functions, and that is deliberately not enough. It
 * cannot see whether the before-state is the row this write replaced or the row
 * as it looked a moment earlier — and a capture that reads the row after the
 * update records nothing changing while satisfying every structural check. So
 * each case here asserts the FIELDS of the record, from and to.
 *
 * ## 🔒 What must NOT be here
 *
 * `passwordHash`, `pendingEmailTokenHash` and the verification hashes are in the
 * registry's `excluded` map and must never reach a history row. `demote` clears
 * a password hash and `applyPendingEmailChange` burns a token in the same write
 * as a tracked column, so both are the natural place for one to leak. Asserted
 * on the record's own fields rather than on a shape one layer up.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const users = await import("../../src/repositories/user/user.repository.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

let sequence = 0;
const freshEmail = () => `history-${(sequence += 1)}-${Date.now()}@example.test`;

async function makeUser(over: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: { email: freshEmail(), role: "CUSTOMER", status: "ACTIVE", ...over },
  });
}

/** Every change record for one account, newest last, with the fields that moved. */
async function historyFor(userId: string) {
  return prisma.changeRecord.findMany({
    where: { targetType: "user", targetId: userId },
    orderBy: { occurredAt: "asc" },
    include: { fields: true },
  });
}

/** `field → { old, new }` for the LAST record, which is the write under test. */
async function lastChange(userId: string) {
  const records = await historyFor(userId);
  const last = records[records.length - 1];
  return {
    count: records.length,
    fields: Object.fromEntries(
      (last?.fields ?? []).map((field) => [
        field.field,
        { from: field.oldValue, to: field.newValue },
      ]),
    ) as Record<string, { from: unknown; to: unknown }>,
  };
}

/** Every value ever written into this account's history, for the leak assertions. */
async function everyRecordedValue(userId: string): Promise<string> {
  const records = await historyFor(userId);
  return JSON.stringify(records);
}

describe("a change to an account is recorded (#756)", () => {
  it("🔒 a promotion to ADMIN records the role it came from", async () => {
    const user = await makeUser();

    await users.promoteUserToAdmin(user.id, "argon2-hash-that-must-not-be-recorded");

    const { fields } = await lastChange(user.id);
    // `role` is one of the two User columns recorded WITH its values, and it is
    // recorded that way precisely so this question has an answer.
    expect(fields.role).toEqual({ from: "CUSTOMER", to: "ADMIN" });
    // 🔒 The hash rode in on the same write and is `excluded` by the registry.
    expect(await everyRecordedValue(user.id)).not.toContain("argon2-hash");
    expect(fields.passwordHash, "passwordHash must never reach a history row").toBeUndefined();
  });

  it("🔒 a demotion records it too, and does not carry the cleared hash", async () => {
    const admin = await makeUser({ role: "ADMIN", passwordHash: "argon2-old-hash" });
    // A second active admin, so the last-admin guard does not refuse.
    await makeUser({ role: "ADMIN", passwordHash: "argon2-other" });

    expect(await users.demoteAdminIfAllowed(admin.id)).toBe("ok");

    const { fields } = await lastChange(admin.id);
    expect(fields.role).toEqual({ from: "ADMIN", to: "CUSTOMER" });
    expect(await everyRecordedValue(admin.id)).not.toContain("argon2-old-hash");
  });

  it("a refused privilege change records NOTHING", async () => {
    // The other direction, and the one a capture bolted on carelessly gets
    // wrong: the last admin cannot be demoted, so there is no change, so there
    // must be no record. A history that logged attempts would answer a
    // different question than the one it claims to.
    const onlyAdmin = await makeUser({ role: "ADMIN" });

    expect(await users.demoteAdminIfAllowed(onlyAdmin.id)).toBe("last_admin");
    expect(await users.deactivateUserIfAllowed(onlyAdmin.id)).toBe("last_admin");

    expect(await historyFor(onlyAdmin.id)).toEqual([]);
  });

  it("a deactivation records the status it came from", async () => {
    const user = await makeUser();

    expect(await users.deactivateUserIfAllowed(user.id)).toBe("ok");

    const { fields } = await lastChange(user.id);
    expect(fields.status).toEqual({ from: "ACTIVE", to: "DISABLED" });
  });

  it("🔒 an erasure leaves a record that outlives the person and names nobody", async () => {
    const user = await makeUser({ firstName: "Sentinel", phone: "+989120000000" });

    expect(await users.softDeleteUserIfAllowed(user.id)).toBe("ok");

    const { fields } = await lastChange(user.id);
    // `status` identifies nobody, so it keeps its values.
    expect(fields.status).toEqual({ from: "ACTIVE", to: "DISABLED" });
    // 🔒 …and everything that DOES identify somebody is recorded as having
    // changed and nothing more. `ChangeRecord` declares `erase: "retain"`, so
    // this row survives the erasure — which is exactly why a value here would
    // be the copy the erasure missed.
    const recorded = await everyRecordedValue(user.id);
    for (const sentinel of ["Sentinel", "+989120000000", user.email]) {
      expect(recorded, `"${sentinel}" survived the erasure inside its own history`).not.toContain(
        sentinel,
      );
    }
    expect(
      fields.firstName?.from,
      "firstName is tracked as `changed`, never as a value",
    ).toBeNull();
  });

  it("🔒 the pending-email dance is recorded without the token that moves the address", async () => {
    const user = await makeUser();

    await users.setPendingEmailChange(user.id, {
      email: "moved@example.test",
      tokenHash: "token-hash-that-must-not-be-recorded",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const requested = await lastChange(user.id);
    expect(Object.keys(requested.fields)).toContain("pendingEmail");
    // `pendingEmail` is `changed`, not `values` — the address being moved TO is
    // a person's contact detail like any other.
    expect(requested.fields.pendingEmail?.to).toBeNull();

    await users.applyPendingEmailChange(user.id, "moved@example.test");
    const applied = await lastChange(user.id);
    expect(Object.keys(applied.fields).sort()).toEqual(["email", "pendingEmail"]);

    // 🔒 `pendingEmailTokenHash` is a live credential for taking the address
    // over, and it rode in on both writes.
    const recorded = await everyRecordedValue(user.id);
    expect(recorded).not.toContain("token-hash-that-must-not-be-recorded");
    expect(recorded).not.toContain("moved@example.test");
  });

  it("a consent switch is recorded, and flipping it back records the return", async () => {
    const user = await makeUser({ marketingConsent: false });

    await users.setMarketingConsent(user.id, true);
    expect(Object.keys((await lastChange(user.id)).fields)).toContain("marketingConsent");

    await users.setMarketingConsent(user.id, false);
    const back = await lastChange(user.id);
    expect(Object.keys(back.fields)).toContain("marketingConsent");
    // Two records, not one overwritten: a consent history that kept only the
    // current answer could not evidence the moment somebody opted in.
    expect(back.count).toBe(2);
  });

  it("a write that changes no tracked column records nothing", async () => {
    // The rule the helper's own comment gives, asserted rather than assumed:
    // capture is a no-op when nothing tracked moved, which is what makes it
    // cheap to call from a repository that updates one column.
    const user = await makeUser({ marketingConsent: true });

    await users.setMarketingConsent(user.id, true); // same value

    expect(await historyFor(user.id)).toEqual([]);
  });
});
