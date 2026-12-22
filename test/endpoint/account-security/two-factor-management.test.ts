import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the two sensitive 2FA changes (tier 2, user).
 *   POST /me/security/2fa/disable                    → docs/endpoints/scenarios/account-security/POST_me_security_2fa_disable.md
 *   POST /me/security/2fa/recovery-codes/regenerate  → docs/endpoints/scenarios/account-security/POST_me_security_2fa_recovery-codes_regenerate.md
 *
 * Both go through the same `assertSecondFactor`, so they share a file and the
 * proof fixture. `test/integration/account-2fa.test.ts` walks the ordinary
 * cycle; what is here is the proof gate itself and the row-level guarantees
 * AC2 and AC3 ask for.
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
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotp, generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { generateRecoveryCodes, hashRecoveryCode } =
  await import("../../../src/lib/security/recovery-codes.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { TWO_FACTOR_POLICY_KEY } =
  await import("../../../src/services/security/two-factor-policy.js");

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

const PASSWORD = "a-perfectly-good-passphrase";

/** An account with TOTP live and a known recovery set. Optionally with a password. */
async function enrolled(withPassword = false) {
  const user = await asUser(app);
  const secret = generateTotpSecret();
  const { plain, hashes } = generateRecoveryCodes();
  await prisma.user.update({
    where: { id: user.id },
    data: {
      twoFactorSecret: encryptSecret(secret),
      twoFactorEnabledAt: new Date(),
      ...(withPassword ? { passwordHash: await hashPassword(PASSWORD) } : {}),
    },
  });
  await prisma.recoveryCode.createMany({
    data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
  });
  return { user, secret, recoveryCodes: plain };
}

const disable = (cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/security/2fa/disable",
    payload,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const regenerate = (cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/security/2fa/recovery-codes/regenerate",
    payload,
    ...(cookie ? { headers: { cookie } } : {}),
  });

describe("POST /me/security/2fa/disable — turn the second factor off", () => {
  it("S1 200 round-trip — a live TOTP clears EVERY piece of 2FA state", async () => {
    const { user, secret } = await enrolled();

    const res = await disable(user.cookie, { code: generateTotp(secret) });
    expect(res.statusCode).toBe(200);

    // Not "the flag is off" — all five. A disable that left the secret behind
    // would leave a credential nobody can see and nobody expects.
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorSecret).toBeNull();
    expect(row.twoFactorPendingSecret).toBeNull();
    expect(row.twoFactorEnabledAt).toBeNull();
    expect(row.twoFactorLastStep).toBeNull();
    expect(
      await prisma.recoveryCode.count({ where: { userId: user.id } }),
      "recovery codes for a factor that no longer exists must not survive",
    ).toBe(0);
  });

  it("🔴 S1b 200 — F-008: with a passkey still on, the recovery codes stay", async () => {
    // A passkey still demands a second step after the authenticator is gone, and
    // the recovery codes are the way back if that passkey is lost (#856).
    const { user, secret, recoveryCodes } = await enrolled();
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-still-here",
        publicKey: Buffer.from([9]).toString("base64"),
        transports: "internal",
      },
    });

    expect((await disable(user.cookie, { code: generateTotp(secret) })).statusCode).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorSecret).toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(
      recoveryCodes.length,
    );
  });

  it("S2 200 — a DIFFERENT input: an unused recovery code is accepted as the proof", async () => {
    const { user, recoveryCodes } = await enrolled();
    const res = await disable(user.cookie, { code: recoveryCodes[0]! });
    expect(res.statusCode).toBe(200);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });

  it("S3 200 — the owner is told", async () => {
    const { user, secret } = await enrolled();
    await disable(user.cookie, { code: generateTotp(secret) });
    expect(mockNotify.notify.mock.calls.some((c) => c[0] === "auth.2fa_disabled")).toBe(true);
  });

  it("S4 400 🔴 — a wrong code changes nothing", async () => {
    const { user } = await enrolled();
    expectError(await disable(user.cookie, { code: "000000" }), 400);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorEnabledAt, "2FA survives a failed disable").not.toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBeGreaterThan(0);
  });

  it("S5 400 🔴 — the password is required too when the account has one", async () => {
    // Otherwise a borrowed unlocked laptop is enough: the session is already
    // there, and a TOTP code is on the phone sitting next to it.
    const { user, secret } = await enrolled(true);

    expectError(await disable(user.cookie, { code: generateTotp(secret) }), 400);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).not.toBeNull();

    // With the password, the same request succeeds.
    const ok = await disable(user.cookie, { code: generateTotp(secret), password: PASSWORD });
    expect(ok.statusCode).toBe(200);
  });

  it("S6 400 — an account with no 2FA has nothing to disable", async () => {
    const user = await asUser(app);
    expectError(await disable(user.cookie, { code: "123456" }), 400);
  });

  it("S7 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await disable(undefined, {}), 401, "UNAUTHORIZED");
    expect(envelope.details?.fields).toBeUndefined();
  });

  it("S8 400 — a body with no code names the field", async () => {
    const { user } = await enrolled();
    expectValidationError(await disable(user.cookie, {}), "code");
  });

  it("S9 🔴 200 — one account's disable never reaches another's factor", async () => {
    const alice = await enrolled();
    const bob = await enrolled();

    await disable(alice.user.cookie, { code: generateTotp(alice.secret) });

    const bobRow = await prisma.user.findUniqueOrThrow({ where: { id: bob.user.id } });
    expect(bobRow.twoFactorEnabledAt, "Bob was not disabling anything").not.toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: bob.user.id } })).toBeGreaterThan(0);
  });

  it("S10 200 — a `required` role policy does NOT refuse the disable (documented behaviour)", async () => {
    // AC3 as originally written asked for a refusal here. It was amended during
    // this bundle, because the policy is deliberately never a server-side lock:
    // two-factor-policy.ts:33 — "only surfaced ... never enforced as a
    // server-side lock (owner decision «قفل نکن»)". Asserted rather than left
    // untested, so that building the lock later is a visible decision that
    // turns this red rather than a quiet change nobody notices.
    const { user, secret } = await enrolled();
    await prisma.setting.upsert({
      where: { key: TWO_FACTOR_POLICY_KEY },
      update: { value: JSON.stringify({ CUSTOMER: "required" }) },
      create: {
        key: TWO_FACTOR_POLICY_KEY,
        group: "security",
        label: TWO_FACTOR_POLICY_KEY,
        type: "TEXT",
        value: JSON.stringify({ CUSTOMER: "required" }),
      },
    });

    const res = await disable(user.cookie, { code: generateTotp(secret) });
    expect(res.statusCode, "the policy is surfaced, not enforced").toBe(200);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });

  it("S11 200 — the body carries no credential material", async () => {
    const { user, secret } = await enrolled();
    expectNoPii((await disable(user.cookie, { code: generateTotp(secret) })).json());
  });
});

describe("POST /me/security/2fa/recovery-codes/regenerate — replace the recovery set", () => {
  it("S1 200 round-trip 🔴 — every previously issued code stops working", async () => {
    // AC2's last clause, and the only assertion that can prove it: an old code
    // presented as the proof AFTER regeneration must be refused. Counting rows
    // would pass just as well if the old set were still there alongside.
    const { user, secret, recoveryCodes } = await enrolled();

    const res = await regenerate(user.cookie, { code: generateTotp(secret) });
    expect(res.statusCode).toBe(200);
    const fresh = (res.json() as { recoveryCodes: string[] }).recoveryCodes;
    expect(fresh.length).toBeGreaterThan(0);

    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(fresh.length);
    const hashes = new Set(stored.map((r) => r.codeHash));
    for (const old of recoveryCodes) {
      expect(hashes.has(hashRecoveryCode(old)), "an old code survived regeneration").toBe(false);
    }
    // The behavioural half: an old code is now worthless as a factor.
    expectError(await regenerate(user.cookie, { code: recoveryCodes[0]! }), 400);
    // And a NEW one works.
    expect((await regenerate(user.cookie, { code: fresh[0]! })).statusCode).toBe(200);
  });

  it("S2 200 — a DIFFERENT input: an unused recovery code is itself a valid proof", async () => {
    const { user, recoveryCodes } = await enrolled();
    const res = await regenerate(user.cookie, { code: recoveryCodes[1]! });
    expect(res.statusCode).toBe(200);
  });

  it("S3 200 🔴 — the new codes are stored hashed and unused", async () => {
    const { user, secret } = await enrolled();
    const fresh = (
      (await regenerate(user.cookie, { code: generateTotp(secret) })).json() as {
        recoveryCodes: string[];
      }
    ).recoveryCodes;

    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    for (const plain of fresh) {
      expect(
        stored.some((r) => r.codeHash === plain),
        "a code was stored in the clear",
      ).toBe(false);
      expect(stored.some((r) => r.codeHash === hashRecoveryCode(plain))).toBe(true);
    }
    expect(stored.every((r) => r.usedAt === null)).toBe(true);
  });

  it("S4 400 — a wrong code leaves the existing set alone", async () => {
    const { user, recoveryCodes } = await enrolled();
    expectError(await regenerate(user.cookie, { code: "000000" }), 400);

    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    const hashes = new Set(stored.map((r) => r.codeHash));
    expect(hashes.has(hashRecoveryCode(recoveryCodes[0]!)), "the old set must survive").toBe(true);
  });

  it("S2b 200 — a passkey-only account regenerates with one of its recovery codes (#856)", async () => {
    // No TOTP secret, so the only proof such an account can type is a recovery
    // code. It was refused with `security.2fa_not_enabled` before the repair.
    const user = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-regen",
        publicKey: Buffer.from([4, 5]).toString("base64"),
      },
    });
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const res = await regenerate(user.cookie, { code: plain[0]! });
    expect(res.statusCode).toBe(200);
    const fresh = (res.json() as { recoveryCodes: string[] }).recoveryCodes;
    expect(fresh.length).toBeGreaterThan(0);
    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(fresh.length);
    expect(stored.some((r) => r.codeHash === hashRecoveryCode(plain[0]!))).toBe(false);
  });

  it("S5 400 — an account with no 2FA cannot regenerate codes it never had", async () => {
    const user = await asUser(app);
    expectError(await regenerate(user.cookie, { code: "123456" }), 400);
  });

  it("S6 401 — no credentials", async () => {
    expectError(await regenerate(undefined, {}), 401, "UNAUTHORIZED");
  });

  it("S7 400 — a body with no code names the field", async () => {
    const { user } = await enrolled();
    expectValidationError(await regenerate(user.cookie, {}), "code");
  });

  it("S8 🔴 200 — regenerating never touches another account's set", async () => {
    const alice = await enrolled();
    const bob = await enrolled();

    await regenerate(alice.user.cookie, { code: generateTotp(alice.secret) });

    const bobStored = await prisma.recoveryCode.findMany({ where: { userId: bob.user.id } });
    expect(bobStored.some((r) => r.codeHash === hashRecoveryCode(bob.recoveryCodes[0]!))).toBe(
      true,
    );
  });

  it("S9 200 — the codes are the only thing in the body", async () => {
    const { user, secret } = await enrolled();
    const res = await regenerate(user.cookie, { code: generateTotp(secret) });
    // Same deliberate exception as `/2fa/enable` S9: `recoveryCodes` is on the
    // helper's forbidden list because on every other response it is a leak.
    const { recoveryCodes: handed, ...rest } = res.json() as { recoveryCodes: string[] };
    expectNoPii(rest);
    expect(Object.keys(res.json())).toEqual(["recoveryCodes"]);
    expect(handed.length).toBeGreaterThan(0);
  });
});
