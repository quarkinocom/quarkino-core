import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the two halves of passkey enrolment (tier 2, user).
 *   POST /me/security/webauthn/register/options → docs/endpoints/scenarios/account-security/POST_me_security_webauthn_register_options.md
 *   POST /me/security/webauthn/register/verify  → docs/endpoints/scenarios/account-security/POST_me_security_webauthn_register_verify.md
 *
 * `@simplewebauthn/server` is mocked wholesale, the same seam
 * `test/integration/webauthn.test.ts` uses. The crypto is the library's job —
 * pinned and audited — and what is under test is OUR wiring: how the challenge
 * is carried between the two calls, whose session it belongs to, and what is
 * stored afterwards.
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

const mockWebauthn = vi.hoisted(() => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
vi.mock("@simplewebauthn/server", () => mockWebauthn);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { replaceRecoveryCodes } =
  await import("../../../src/repositories/security/two-factor.repository.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  mockWebauthn.generateRegistrationOptions.mockResolvedValue({ challenge: "reg-chal" });
  mockWebauthn.verifyRegistrationResponse.mockResolvedValue({
    verified: true,
    registrationInfo: {
      credential: {
        id: "cred-new",
        publicKey: new Uint8Array([1, 2, 3]),
        counter: 0,
        transports: ["internal"],
      },
    },
  });
});

const { asCookieUser } = await import("../../helpers/step-up.js");

const attested = (id: string) => ({
  verified: true,
  registrationInfo: {
    credential: {
      id,
      publicKey: new Uint8Array([1, 2, 3]),
      counter: 0,
      transports: ["internal"],
    },
  },
});

/**
 * Enrolling a passkey on an account that already has a second factor needs a
 * fresh step-up (F-009). The helper steps up as the cookie's own user unless
 * told not to; the first passkey of an account with no factor needs none.
 */
const options = async (cookie?: string, opts = { stepUp: true }) =>
  app.inject({
    method: "POST",
    url: "/me/security/webauthn/register/options",
    headers: await asCookieUser(app, cookie, opts),
  });

const verify = (cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/security/webauthn/register/verify",
    payload,
    ...(cookie ? { headers: { cookie } } : {}),
  });

describe("POST /me/security/webauthn/register/options — begin passkey enrolment", () => {
  it("S1 200 round-trip — the token carries this account and the challenge just issued", async () => {
    const user = await asUser(app);
    const res = await options(user.cookie);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { options: { challenge: string }; token: string };
    expect(body.options.challenge).toBe("reg-chal");

    // The server keeps no state between the two calls, so the token IS the
    // persistence and verifying it with the server's own key is the read-back.
    const decoded = app.jwt.verify<{ userId: string; purpose: string; challenge: string }>(
      body.token,
    );
    expect(decoded.userId).toBe(user.id);
    expect(decoded.purpose).toBe("webauthn-reg");
    expect(decoded.challenge).toBe(body.options.challenge);
  });

  it("S2 200 — a DIFFERENT input: an account that already has a passkey excludes it", async () => {
    // Otherwise the browser happily enrols the same authenticator twice and the
    // person ends up with two entries for one key they cannot tell apart.
    const user = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-existing",
        publicKey: Buffer.from([9]).toString("base64"),
        transports: "internal",
      },
    });

    await options(user.cookie);
    const passed = mockWebauthn.generateRegistrationOptions.mock.calls.at(-1)?.[0] as {
      excludeCredentials: { id: string }[];
      userName: string;
    };
    expect(passed.excludeCredentials.map((c) => c.id)).toEqual(["cred-existing"]);
    expect(passed.userName).toBe(user.email);
  });

  it("S3 200 — the response is marked un-cacheable", async () => {
    const user = await asUser(app);
    expect((await options(user.cookie)).headers["cache-control"]).toContain("no-store");
  });

  it("S4 401 — no credentials", async () => {
    expectError(await options(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 401 — a garbage token", async () => {
    expectError(await options("access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S6 🔴 401 — a 2FA challenge token cannot open enrolment", async () => {
    // This endpoint mints a credential-registration challenge. A purpose-scoped
    // token reaching it would let a half-finished LOGIN enrol a new passkey.
    const user = await asUser(app);
    const challenge = app.jwt.sign({ userId: user.id, purpose: "2fa", ctx: "customer" });
    expectError(await options(`access_token=${challenge}`), 401, "UNAUTHORIZED");
  });

  it("S7 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    expectNoPii((await options(user.cookie)).json());
  });
});

describe("POST /me/security/webauthn/register/verify — finish passkey enrolment", () => {
  async function begin(cookie: string) {
    return (await options(cookie)).json() as { token: string };
  }

  it("S1 200 round-trip — the credential is stored against this account", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);

    const res = await verify(user.cookie, {
      token,
      response: { id: "cred-new" },
      label: "Yubikey at the office",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ label: "Yubikey at the office" });

    const stored = await expectPersisted<{ counter: bigint; transports: string | null }>(
      "webAuthnCredential",
      { credentialId: "cred-new" },
      { userId: user.id, label: "Yubikey at the office" },
    );
    // The counter starts where the authenticator says, and clone detection is
    // built on it advancing — a column defaulting to something else would break
    // that silently, later.
    expect(stored.counter).toBe(0n);
    expect(stored.transports).toBe("internal");
  });

  it("S2 200 — a DIFFERENT input: no label is stored as null, not as an empty string", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    const res = await verify(user.cookie, { token, response: { id: "cred-new" } });

    expect(res.statusCode).toBe(200);
    const stored = await prisma.webAuthnCredential.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(stored.label, "an unlabelled key is null, so a client can render a default").toBeNull();
  });

  it("S3 🔴 400 — a challenge issued to ANOTHER session is refused", async () => {
    // AC4's second half. The token names its subject, and the handler compares
    // it to the session rather than trusting it — so Alice's enrolment token is
    // worthless on Bob's session even though both are valid signatures.
    const alice = await asUser(app);
    const bob = await asUser(app);
    const { token } = await begin(alice.cookie);

    expectError(await verify(bob.cookie, { token, response: { id: "cred-new" } }), 400);
    expect(await prisma.webAuthnCredential.count(), "nothing was enrolled for either").toBe(0);
  });

  it("S4 400 — an expired challenge token is refused", async () => {
    const user = await asUser(app);
    const expired = app.jwt.sign(
      { userId: user.id, purpose: "webauthn-reg", challenge: "reg-chal" },
      { expiresIn: "-1s" },
    );
    // `token: expired`, not a field called `expired` — the first version of this
    // sent the wrong key and got its 400 from schema validation instead of from
    // the expiry check, which is a pass for the wrong reason and reads exactly
    // like a pass for the right one.
    const res = await verify(user.cookie, { token: expired, response: { id: "cred-new" } });
    expectError(res, 400);
    expect(res.json().error.code, "refused for expiry, not for a malformed body").not.toBe(
      "REQUEST_VALIDATION",
    );
    expect(await prisma.webAuthnCredential.count()).toBe(0);
  });

  it("S5 400 — a token of the wrong purpose is refused", async () => {
    // A login-side `webauthn-auth` token carries a userId and a challenge too.
    // Only the registration purpose may enrol a credential.
    const user = await asUser(app);
    const wrongPurpose = app.jwt.sign({
      userId: user.id,
      purpose: "webauthn-auth",
      challenge: "reg-chal",
    });
    expectError(await verify(user.cookie, { token: wrongPurpose, response: { id: "x" } }), 400);
    expect(await prisma.webAuthnCredential.count()).toBe(0);
  });

  it("S6 400 — a failed attestation stores nothing", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    mockWebauthn.verifyRegistrationResponse.mockResolvedValueOnce({ verified: false });

    expectError(await verify(user.cookie, { token, response: { id: "cred-new" } }), 400);
    expect(await prisma.webAuthnCredential.count()).toBe(0);
  });

  it("S7 400 — a body with no token names the field", async () => {
    const user = await asUser(app);
    expectValidationError(await verify(user.cookie, { response: { id: "x" } }), "token");
  });

  it("S8 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await verify(undefined, {}), 401, "UNAUTHORIZED");
    expect(envelope.details?.fields).toBeUndefined();
  });

  it("S9 200 — the stored public key is never returned", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    const res = await verify(user.cookie, { token, response: { id: "cred-new" } });

    // 🔴 `recoveryCodes` is lifted out, exactly as `two-factor-enrolment.test.ts`
    // lifts it out of the enable response, and for the same reason: the key is on
    // `expectNoPii`'s forbidden list because on every OTHER response it is a
    // leak. This endpoint became a third place where handing them over IS the
    // contract (#856) — an account whose only way in is the passkey it just
    // enrolled has to be given a way back, and the moment of enrolment is the
    // only moment it can be told.
    //
    // Lifted rather than skipped: the depth walk still runs over everything else,
    // so the response is not exempted from the check because one field in it is
    // allowed to be there.
    const { recoveryCodes, ...rest } = res.json() as { recoveryCodes?: string[] };
    expectNoPii(rest);
    expect(res.body).not.toContain("publicKey");

    // And it is not a leak by accident: this account has no other factor, so the
    // codes are the repair rather than a surprise.
    expect(
      recoveryCodes?.length,
      "a passkey-only enrolment hands over a recovery set",
    ).toBeGreaterThan(0);
  });

  it("🔴 S11 — F-009: the first passkey needs no step-up; a second one does", async () => {
    const user = await asUser(app);
    expect((await options(user.cookie, { stepUp: false })).statusCode).toBe(200);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-first",
        publicKey: Buffer.from([9]).toString("base64"),
        transports: "internal",
      },
    });

    const refused = await options(user.cookie, { stepUp: false });
    expectError(refused, 403);
    expect(refused.json().error.code).toBe("STEP_UP_REQUIRED");
    expect((await options(user.cookie)).statusCode).toBe(200);
  });

  it("🔴 S12 200 — F-009: an added passkey is audited and told to the owner", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    await verify(user.cookie, { token, response: { id: "cred-new" } });

    expect(
      await prisma.auditLog.count({ where: { action: "account.passkey.add", targetId: user.id } }),
    ).toBe(1);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "auth.passkey_added",
      expect.anything(),
      expect.anything(),
    );
  });

  it("S10 200 — a second passkey does not re-issue the codes the first one printed", async () => {
    // 🔴 The guard on the guard. `replaceRecoveryCodes` REPLACES, so issuing on
    // every enrolment would quietly invalidate the set the person wrote down at
    // the first one — a recovery path that looks intact and is not, which is
    // worse than the lockout #856 describes because nobody finds out until they
    // need it.
    const user = await asUser(app);
    const first = await begin(user.cookie);
    const one = await verify(user.cookie, { token: first.token, response: { id: "cred-a" } });
    expect((one.json() as { recoveryCodes?: string[] }).recoveryCodes?.length).toBeGreaterThan(0);

    // A fresh challenge, as the library makes one each time: a constant one
    // would give the same token twice, and that token is spent.
    mockWebauthn.generateRegistrationOptions.mockResolvedValueOnce({ challenge: "reg-chal-2" });
    const second = await begin(user.cookie);
    mockWebauthn.verifyRegistrationResponse.mockResolvedValueOnce(attested("cred-b"));
    const two = await verify(user.cookie, { token: second.token, response: { id: "cred-b" } });
    expect(two.statusCode, "the second enrolment must be a real one").toBe(200);
    expect(
      (two.json() as { recoveryCodes?: string[] }).recoveryCodes,
      "the second enrolment mints nothing",
    ).toBeUndefined();
  });
});

describe("POST /me/security/webauthn/register/verify — F-272, F-273, F-274: the library throws, a token is spent once, stale codes", () => {
  const begin = async (cookie: string) => (await options(cookie)).json() as { token: string };

  it("🔴 F-272: the library throwing for a wrong origin or challenge is the verify refusal, not a 500", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    mockWebauthn.verifyRegistrationResponse.mockRejectedValueOnce(
      new Error("Unexpected registration response origin"),
    );

    const res = await verify(user.cookie, { token, response: { id: "cred-new" } });

    expect(expectError(res, 400).key).toBe("security.webauthn_verify_failed");
    expect(await prisma.webAuthnCredential.count({ where: { userId: user.id } })).toBe(0);
  });

  it("🔴 F-273: a registration token is single-use, and a replay with another credential is refused", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    const first = await verify(user.cookie, { token, response: { id: "cred-a" } });
    expect(first.statusCode).toBe(200);

    mockWebauthn.verifyRegistrationResponse.mockResolvedValueOnce(attested("cred-other"));
    const replay = await verify(user.cookie, { token, response: { id: "cred-other" } });

    expect(replay.statusCode, "the same token enrolled a second credential").toBe(400);
    expect(expectError(replay, 400).key).toBe("security.webauthn_challenge_used");
    expect(await prisma.webAuthnCredential.count({ where: { userId: user.id } })).toBe(1);
  });

  it("🔴 F-273: replaying the very same attestation is a named 4xx, not a server error", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    expect((await verify(user.cookie, { token, response: { id: "cred-new" } })).statusCode).toBe(
      200,
    );
    const replay = await verify(user.cookie, { token, response: { id: "cred-new" } });
    expect(expectError(replay, 400).key).toBe("security.webauthn_challenge_used");
  });

  it("F-273: two at once with one token enrol one credential", async () => {
    const user = await asUser(app);
    const { token } = await begin(user.cookie);
    mockWebauthn.verifyRegistrationResponse
      .mockResolvedValueOnce(attested("cred-x"))
      .mockResolvedValueOnce(attested("cred-y"));
    const both = await Promise.all([
      verify(user.cookie, { token, response: { id: "cred-x" } }),
      verify(user.cookie, { token, response: { id: "cred-y" } }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    expect(await prisma.webAuthnCredential.count({ where: { userId: user.id } })).toBe(1);
  });

  it("🔴 F-274: a first passkey after only stale codes issues a fresh set", async () => {
    const user = await asUser(app);
    // Codes left from keys removed long ago: unused, and nothing else to use.
    await replaceRecoveryCodes(user.id, ["stale-hash-1", "stale-hash-2"]);

    const { token } = await begin(user.cookie);
    const res = await verify(user.cookie, { token, response: { id: "cred-new" } });

    expect(res.statusCode).toBe(200);
    expect(
      (res.json() as { recoveryCodes?: string[] }).recoveryCodes?.length,
      "stale codes stopped a new set from being issued",
    ).toBeGreaterThan(0);
    expect(await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } })).toBe(
      (res.json() as { recoveryCodes: string[] }).recoveryCodes.length,
    );
  });

  it("F-274: a second passkey beside codes still in use is not given a second set", async () => {
    const user = await asUser(app);
    const first = await begin(user.cookie);
    await verify(user.cookie, { token: first.token, response: { id: "cred-a" } });
    // A fresh challenge, as the library makes one each time: a constant one
    // would give the same token twice, and that token is spent.
    mockWebauthn.generateRegistrationOptions.mockResolvedValueOnce({ challenge: "reg-chal-2" });
    mockWebauthn.generateRegistrationOptions.mockResolvedValueOnce({ challenge: "reg-chal-2" });
    const second = await begin(user.cookie);
    mockWebauthn.verifyRegistrationResponse.mockResolvedValueOnce(attested("cred-b"));
    const res = await verify(user.cookie, { token: second.token, response: { id: "cred-b" } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { recoveryCodes?: string[] }).recoveryCodes).toBeUndefined();
  });
});
