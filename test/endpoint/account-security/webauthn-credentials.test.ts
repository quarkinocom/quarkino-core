import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — reading and removing passkeys (tier 2, user).
 *   GET    /me/security/webauthn      → docs/endpoints/scenarios/account-security/GET_me_security_webauthn.md
 *   DELETE /me/security/webauthn/{id} → docs/endpoints/scenarios/account-security/DELETE_me_security_webauthn_id.md
 *
 * The WebAuthn library is NOT mocked here. These two endpoints touch no crypto,
 * and the AC4 scenario has to drive a real sign-in afterwards to mean anything.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { expectGone } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;
let ipCounter = 0;
const ip = () => `10.30.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

async function seedKey(userId: string, credentialId: string, label: string | null = null) {
  return prisma.webAuthnCredential.create({
    data: {
      userId,
      credentialId,
      publicKey: Buffer.from([9, 9, 9]).toString("base64"),
      transports: "internal",
      label,
    },
  });
}

const list = (cookie?: string) =>
  app.inject({
    method: "GET",
    url: "/me/security/webauthn",
    ...(cookie ? { headers: { cookie } } : {}),
  });

const { asCookieUser } = await import("../../helpers/step-up.js");

/**
 * Removing a passkey needs a fresh step-up (F-009): an account with one has a
 * second factor. The helper steps up as the cookie's own user unless told not
 * to; the refusal without one is its own case below.
 */
const remove = async (cookie: string | undefined, id: string, options = { stepUp: true }) =>
  app.inject({
    method: "DELETE",
    url: `/me/security/webauthn/${id}`,
    headers: await asCookieUser(app, cookie, options),
  });

describe("GET /me/security/webauthn — the caller's registered passkeys", () => {
  it("S1 200 — the empty set is an empty array, not an absent field", async () => {
    // The screen renders "no passkeys yet" from this. A missing key would make
    // the client choose between a crash and inventing a default.
    const user = await asUser(app);
    const res = await list(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ credentials: [] });
  });

  it("S2 200 — a DIFFERENT input: two keys come back with their labels and transports", async () => {
    const user = await asUser(app);
    await seedKey(user.id, "cred-a", "Phone");
    await seedKey(user.id, "cred-b", null);

    const res = await list(user.cookie);
    const rows = res.json().credentials as { id: string; label: string | null }[];
    expect(rows).toHaveLength(2);
    // Compared as a set: `Array.sort()` stringifies, so `null` sorts after
    // "Phone" rather than before it, and ordering here is not a contract anyway.
    expect(new Set(rows.map((r) => r.label))).toEqual(new Set([null, "Phone"]));
    // The id is the ROW id, which is what DELETE takes — not the credentialId,
    // which is the authenticator's. Confusing the two would make every delete
    // a 404, and it is the sort of thing a response schema quietly changes.
    const dbRows = await prisma.webAuthnCredential.findMany({ where: { userId: user.id } });
    expect(rows.map((r) => r.id).sort()).toEqual(dbRows.map((r) => r.id).sort());
  });

  it("S3 401 — no credentials", async () => {
    expectError(await list(undefined), 401, "UNAUTHORIZED");
  });

  it("S4 🔴 200 — one account never sees another's keys", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await seedKey(alice.id, "alice-key", "Alice phone");
    await seedKey(bob.id, "bob-key", "Bob phone");

    const rows = (await list(alice.cookie)).json().credentials as { id: string }[];
    expect(rows).toHaveLength(1);
    const bobRow = await prisma.webAuthnCredential.findFirstOrThrow({ where: { userId: bob.id } });
    expect(rows.some((r) => r.id === bobRow.id)).toBe(false);
  });

  it("S5 🔴 200 — the stored public key never reaches the body", async () => {
    const user = await asUser(app);
    await seedKey(user.id, "cred-pii", "Key");
    const res = await list(user.cookie);
    expectNoPii(res.json());
    expect(res.body).not.toContain("publicKey");
    expect(res.body).not.toContain("cred-pii");
  });
});

describe("DELETE /me/security/webauthn/{id} — remove one passkey", () => {
  it("S1 200 round-trip — the row is gone and the list agrees", async () => {
    const user = await asUser(app);
    const doomed = await seedKey(user.id, "cred-doomed", "Old phone");
    const kept = await seedKey(user.id, "cred-kept", "New phone");

    const res = await remove(user.cookie, doomed.id);
    expect(res.statusCode).toBe(200);

    await expectGone("webAuthnCredential", { id: doomed.id });
    const rows = (await list(user.cookie)).json().credentials as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual([kept.id]);
  });

  it("S2 404 — an id that does not exist", async () => {
    const user = await asUser(app);
    expectError(await remove(user.cookie, "clfakeidfakeidfake"), 404);
  });

  it("S3 🔴 404 — another account's passkey, and it survives", async () => {
    // A DIFFERENT input to the 404: this one exists. The delete is scoped by
    // userId in the WHERE, so a stranger's id is indistinguishable from a
    // missing one — which is both the right refusal and the right non-answer.
    const alice = await asUser(app);
    const bob = await asUser(app);
    const bobKey = await seedKey(bob.id, "bob-key", "Bob phone");

    expectError(await remove(alice.cookie, bobKey.id), 404);
    expect(
      await prisma.webAuthnCredential.count({ where: { id: bobKey.id } }),
      "Bob's key must survive Alice's request",
    ).toBe(1);
  });

  it("S4 401 — no credentials", async () => {
    const user = await asUser(app);
    const key = await seedKey(user.id, "cred-guarded");
    expectError(await remove(undefined, key.id), 401, "UNAUTHORIZED");
    expect(await prisma.webAuthnCredential.count({ where: { id: key.id } })).toBe(1);
  });

  it("S5 404 — deleting the same key twice is a clean refusal, not a 500", async () => {
    const user = await asUser(app);
    const key = await seedKey(user.id, "cred-twice");
    expect((await remove(user.cookie, key.id)).statusCode).toBe(200);
    expectError(await remove(user.cookie, key.id), 404);
  });

  it("S6 🔴 200 round-trip — removing the LAST passkey leaves the account usable (AC4)", async () => {
    // The question AC4 asks. With no passkey and no TOTP,
    // `userRequiresSecondFactor` goes false, so the one-time code alone signs
    // the person in again. Asserted by actually signing in, because the row
    // count proves the removal and not the consequence.
    const user = await asUser(app, { email: "last-key@b.com" });
    const key = await seedKey(user.id, "cred-last");

    // Before: the first factor is not enough — a challenge, no session.
    const before = await signIn("last-key@b.com");
    expect(before.challenged, "a passkey holder is challenged").toBe(true);
    expect(before.session).toBeFalsy();

    expect((await remove(user.cookie, key.id)).statusCode).toBe(200);
    expect(await prisma.webAuthnCredential.count({ where: { userId: user.id } })).toBe(0);

    // After: the same first factor now completes the sign-in.
    const after = await signIn("last-key@b.com");
    expect(after.challenged, "with no factor left there is nothing to challenge").toBe(false);
    expect(after.session, "the account is reachable again").toBeTruthy();
  });

  it("🔴 S8 403 — F-009: no step-up, no removal; the key survives", async () => {
    const user = await asUser(app);
    const key = await seedKey(user.id, "cred-needs-proof");

    const res = await remove(user.cookie, key.id, { stepUp: false });
    expectError(res, 403);
    expect(res.json().error.code).toBe("STEP_UP_REQUIRED");
    expect(await prisma.webAuthnCredential.count({ where: { id: key.id } })).toBe(1);
  });

  it("🔴 S9 200 — F-009: a removal is audited and told to the owner", async () => {
    const user = await asUser(app);
    const key = await seedKey(user.id, "cred-announced");

    expect((await remove(user.cookie, key.id)).statusCode).toBe(200);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "account.passkey.remove", targetId: user.id },
    });
    expect(row.actorId).toBe(user.id);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "auth.passkey_removed",
      expect.anything(),
      expect.anything(),
    );
  });

  it("S7 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    const key = await seedKey(user.id, "cred-body");
    expectNoPii((await remove(user.cookie, key.id)).json());
  });
});

/** A real one-time-code sign-in, so the AC4 scenario asserts a consequence rather than a row. */
async function signIn(email: string) {
  const address = ip();
  await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { email },
    remoteAddress: address,
  });
  const code = (
    mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as {
      code?: string;
    }
  )?.code;
  const res = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { email, code },
    remoteAddress: address,
  });
  const body = res.json() as { twoFactorRequired?: boolean };
  return {
    challenged: body.twoFactorRequired === true,
    session: res.cookies.find((c) => c.name === "access_token")?.value,
  };
}
