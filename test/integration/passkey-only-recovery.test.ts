import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A passkey-only account can get back in (#856).
 *
 * ## What was measured before this
 *
 * Enrolling a passkey while TOTP is off makes that passkey the account's ONLY
 * way in, and every door then shut:
 *
 * 1. `userRequiresSecondFactor` is true for an account with any passkey, so the
 *    first factor stopped signing them in — the emailed code still worked and was
 *    worthless on its own.
 * 2. `completeTwoFactorLogin`'s code branch was guarded by `user.twoFactorSecret
 *    &&`, null here, so a recovery code could not be ATTEMPTED.
 * 3. There were none to attempt: `replaceRecoveryCodes` was called only from the
 *    two TOTP enrolment paths.
 * 4. They could not mint any: `regenerateRecoveryCodes` threw
 *    `security.2fa_not_enabled`, so the endpoint that exists to hand out recovery
 *    codes refused the one account that most needed them.
 * 5. They could not remove the passkey, because that needs a session.
 *
 * One lost, broken or reset phone and the account was gone — order history,
 * addresses, wallet — with no self-service route back and no server-side one
 * short of a database edit. The person had done nothing wrong: they enrolled the
 * STRONGER factor, which is what the product would advise.
 *
 * ## Why this file is an integration test and not three endpoint scenarios
 *
 * The defect is not in any one endpoint. Each of the five doors is individually
 * defensible — it is their conjunction that is the lockout, and a test that
 * asserts one of them proves nothing about whether a person can get back in.
 * What is driven here is the whole route back: enrol, lose the device, sign in
 * with what is left.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { issueRecoveryCodesIfUnrecoverable } =
  await import("../../src/services/security/webauthn.service.js");
const { mintTwoFactorChallenge, userRequiresSecondFactor } =
  await import("../../src/services/security/two-factor-login.service.js");
const { regenerateRecoveryCodes } =
  await import("../../src/services/security/two-factor.service.js");
const { countActiveRecoveryCodes } =
  await import("../../src/repositories/security/two-factor.repository.js");

describe("#856 — a passkey is not a one-way door", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    mockNotify.notify.mockClear();
  });

  /**
   * Enrol a passkey the way the endpoint does, without a WebAuthn authenticator.
   *
   * `finishWebAuthnRegistration` needs a real attestation, which a test cannot
   * produce — so the credential row is written directly and the codes are minted
   * through the same call the enrolment makes. What is under test is the
   * RECOVERY, not the attestation, and `webauthn-registration.test.ts` already
   * covers the attestation.
   */
  async function passkeyOnly(email: string) {
    const user = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: `cred-${user.id}`,
        publicKey: Buffer.from([1, 2, 3]).toString("base64"),
      },
    });
    return user;
  }

  it("the account IS behind a second factor, which is what closes every other door", async () => {
    // The premise the other three cases rest on. Stated first so that if this
    // ever stops being true, the file fails here rather than in a confusing way
    // further down.
    const user = await passkeyOnly("premise@b.com");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await userRequiresSecondFactor(row)).toBe(true);
    expect(row.twoFactorSecret, "and it has no TOTP secret to fall back on").toBeNull();
  });

  it("a recovery code satisfies a passkey-only challenge", async () => {
    // 🔴 The load-bearing one. Before the repair this was a 401 with
    // `security.invalid_two_factor_challenge`, because the code branch was
    // guarded by `user.twoFactorSecret &&` and fell through to the final `else`.
    const user = await passkeyOnly("recover@b.com");
    const codes = await regenerateRecoveryCodes(user.id, { code: "unused" }).catch(() => null);
    expect(codes, "an account with no codes cannot prove possession to mint more").toBeNull();

    // So the codes have to come from the enrolment itself, which is the other
    // half of the repair. Seeded here the way enrolment seeds them.
    const { generateRecoveryCodes } = await import("../../src/lib/security/recovery-codes.js");
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const res = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      payload: { challengeToken: mintTwoFactorChallenge(app, user.id, "customer"), code: plain[0] },
    });
    expect(res.statusCode, "a recovery code must be attemptable at all").toBe(200);
    expect(res.cookies.find((c) => c.name === "access_token")?.value).toBeTruthy();
  });

  it("a wrong code on a passkey-only account is still refused", async () => {
    // The positive control. A branch that accepts anything typed would satisfy
    // the case above and be very much worse than the lockout it replaced.
    const user = await passkeyOnly("wrong@b.com");
    const { generateRecoveryCodes } = await import("../../src/lib/security/recovery-codes.js");
    const { hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const res = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      payload: {
        challengeToken: mintTwoFactorChallenge(app, user.id, "customer"),
        code: "not-a-real-code",
      },
    });
    expect(res.statusCode).toBe(401);
  });

  it("enrolling a passkey on an unprotected account issues the codes it will need", async () => {
    // The route that stops the lockout being created at all, tested on the
    // DECISION rather than through the endpoint: `finishWebAuthnRegistration`
    // needs a real attestation, which a test cannot produce, and the attestation
    // is covered next door in `webauthn-registration.test.ts`.
    const user = await prisma.user.create({ data: { email: "enrol@b.com", role: "CUSTOMER" } });
    expect(await countActiveRecoveryCodes(user.id)).toBe(0);

    const codes = await issueRecoveryCodesIfUnrecoverable(user.id);
    expect(codes?.length, "an account with nothing else is given a set").toBeGreaterThan(0);
    expect(await countActiveRecoveryCodes(user.id)).toBe(codes!.length);
  });

  it("enrolling a SECOND passkey does not silently replace the codes already printed", async () => {
    // 🔴 The case that makes the one above safe. `replaceRecoveryCodes` replaces,
    // so calling it on every enrolment would invalidate the ten codes the person
    // has already written down — turning a recovery path into a broken one, which
    // is worse than the lockout because they would not find out until they needed
    // it.
    const user = await passkeyOnly("second@b.com");
    const first = await issueRecoveryCodesIfUnrecoverable(user.id);
    expect(first?.length).toBeGreaterThan(0);

    // The second passkey is written before the call, as the enrolment does.
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-second",
        publicKey: Buffer.from([2]).toString("base64"),
      },
    });
    const second = await issueRecoveryCodesIfUnrecoverable(user.id);
    expect(second, "a second enrolment mints nothing").toBeUndefined();
    expect(await countActiveRecoveryCodes(user.id)).toBe(first!.length);
  });

  it("a TOTP account enrolling a passkey keeps the codes TOTP gave it", async () => {
    // The other exclusion: an account that enrolled TOTP first already has ten
    // codes and a recovery path. It is not unrecoverable and must not be touched.
    const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
    const { generateTotpSecret } = await import("../../src/lib/security/totp.js");
    const user = await prisma.user.create({
      data: {
        email: "totp@b.com",
        role: "CUSTOMER",
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });

    expect(await issueRecoveryCodesIfUnrecoverable(user.id)).toBeUndefined();
  });
});
