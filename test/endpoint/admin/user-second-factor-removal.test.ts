import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { SYSTEM_ROLES } = await import("../../../src/services/authz/system-roles.js");

/**
 * DELETE /admin/users/{id}/second-factor — F-277: nobody could remove a lost second step.
 *
 * `clearTwoFactor` ran only from the owner's own "disable", which asks for a code the
 * person no longer has. The door: who may open it, that it takes away everything, that
 * the person is told, and that a refusal wrote nothing.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

async function operator(capabilities: Parameters<typeof asAdminWithCapability>[1]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

/** A person with an authenticator, one passkey and three recovery codes. */
async function lockedOut() {
  const person = await asUser(app, { firstName: "Roya" });
  await prisma.user.update({
    where: { id: person.id },
    data: {
      twoFactorSecret: encryptSecret("JBSWY3DPEHPK3PXP"),
      twoFactorEnabledAt: new Date(),
      twoFactorLastStep: 7,
    },
  });
  await prisma.webAuthnCredential.create({
    data: { userId: person.id, credentialId: `cred-${person.id}`, publicKey: "AAAA" },
  });
  await prisma.recoveryCode.createMany({
    data: ["a", "b", "c"].map((codeHash) => ({
      userId: person.id,
      codeHash: codeHash + person.id,
    })),
  });
  return person;
}

const remove = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "DELETE",
    url: `/admin/users/${id}/second-factor`,
    headers: cookie ? { cookie } : {},
  });

const left = async (userId: string) => ({
  secret: (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorSecret,
  passkeys: await prisma.webAuthnCredential.count({ where: { userId } }),
  codes: await prisma.recoveryCode.count({ where: { userId } }),
});

describe("DELETE /admin/users/{id}/second-factor — F-277: an operator removes a lost second step", () => {
  it("🔴 F-277: S1 takes away the authenticator, the passkeys and the codes, audits it, and tells the person", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    const person = await lockedOut();

    const res = await remove(admin.fresh, person.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toEqual({
      user: { id: person.id },
      removed: { authenticator: true, passkeys: 1, codes: 3 },
      changed: true,
    });
    expect(await left(person.id)).toEqual({ secret: null, passkeys: 0, codes: 0 });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect([row.twoFactorEnabledAt, row.twoFactorLastStep]).toEqual([null, null]);

    const audit = await prisma.auditLog.findMany({
      where: { action: "user.second_factor_remove" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: admin.id, targetId: person.id });
    expect(audit[0]!.metadata).toEqual({ authenticator: true, passkeys: 1, codes: 3 });

    expect(notifyMock.notify).toHaveBeenCalledWith(
      "account.second_factor_removed_by_support",
      expect.objectContaining({ firstName: "Roya" }),
      expect.objectContaining({ user: person.email }),
    );
  });

  it("S2 an account with no second step answers 200 `changed: false`, writes nothing and tells nobody", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    const person = await asUser(app);

    const res = await remove(admin.fresh, person.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().changed).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "user.second_factor_remove" } })).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S3 only `second_factor_reset:manage` reaches it: `users:manage` does not, and nothing changed", async () => {
    const person = await lockedOut();
    const manager = await operator(["users:manage"]);

    expectError(await remove(manager.fresh, person.id), 403, "FORBIDDEN");
    expect(await left(person.id)).toEqual({
      secret: expect.any(String),
      passkeys: 1,
      codes: 3,
    });
  });

  it("S4 a stale step-up is answered the challenge, and the same operator is let through once fresh", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    const person = await lockedOut();

    expectError(await remove(admin.stale, person.id), 403, "STEP_UP_REQUIRED");
    expect((await left(person.id)).passkeys).toBe(1);
    expect((await remove(admin.fresh, person.id)).statusCode).toBe(200);
  });

  it("S5 your own account is refused: that is the owner's route, with its proof", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    await prisma.recoveryCode.create({ data: { userId: admin.id, codeHash: "mine" } });

    const res = await remove(admin.fresh, admin.id);

    expect(expectError(res, 403, "FORBIDDEN").key).toBe("security.second_factor_not_your_own");
    expect(await prisma.recoveryCode.count({ where: { userId: admin.id } })).toBe(1);
  });

  it("S6 an operator the caller does not outrank is refused, and keeps their second step", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    const owner = await lockedOut();
    await giveSystemRole(owner.id, SYSTEM_ROLES.find((role) => role.key === "developer")!.key);

    const res = await remove(admin.fresh, owner.id);

    expect(expectError(res, 403, "FORBIDDEN").key).toBe(
      "role.cannot_act_on_role_at_or_above_your_level",
    );
    expect((await left(owner.id)).passkeys).toBe(1);
  });

  it("S6b a company's own operator is refused, even holding the capability, and nothing changes", async () => {
    const person = await lockedOut();
    const org = await prisma.organization.create({ data: { key: "org-s", name: "S" } });
    const outsider = await asOperatorIn(app, org, ["second_factor_reset:manage"]);
    const stepUp = await mintStepUpToken(app, outsider.id);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/users/${person.id}/second-factor`,
      headers: { ...outsider.headers, cookie: `${outsider.cookie}; step_up=${stepUp.token}` },
    });

    expect(expectError(res, 403, "FORBIDDEN").key).toBe("security.second_factor_is_the_instances");
    expect((await left(person.id)).passkeys).toBe(1);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("S7 404 for an account nobody has; 401 without a cookie; 403 for a customer", async () => {
    const admin = await operator(["second_factor_reset:manage"]);
    const person = await lockedOut();
    const customer = await asUser(app);

    expectError(await remove(admin.fresh, "nobody"), 404);
    expectError(await remove(undefined, person.id), 401);
    expectError(await remove(customer.cookie, person.id), 403);
  });
});
