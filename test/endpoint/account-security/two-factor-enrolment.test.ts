import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the two halves of TOTP enrolment (tier 2, user).
 *   POST /me/security/2fa/setup   → docs/endpoints/scenarios/account-security/POST_me_security_2fa_setup.md
 *   POST /me/security/2fa/enable  → docs/endpoints/scenarios/account-security/POST_me_security_2fa_enable.md
 *
 * One file, two `describe`s, because the second endpoint cannot be exercised
 * without the first and splitting them would duplicate the whole fixture.
 *
 * The flow-level walk (setup → enable → status → disable) is
 * `test/integration/account-2fa.test.ts` and is referenced, not copied. What is
 * here is the half-finished states that flow never visits: enrolment abandoned,
 * enrolment restarted, and a code that is valid for the wrong secret.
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
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { decryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotp } = await import("../../../src/lib/security/totp.js");
const { hashRecoveryCode } = await import("../../../src/lib/security/recovery-codes.js");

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

const { asCookieUser } = await import("../../helpers/step-up.js");

// Both step up as the cookie's own user unless told not to: once the account
// has a second factor, enrolling another needs it (F-006).
const setup = async (cookie?: string, opts = { stepUp: true }) =>
  app.inject({
    method: "POST",
    url: "/me/security/2fa/setup",
    headers: await asCookieUser(app, cookie, opts),
  });

const enable = async (
  cookie: string | undefined,
  payload: Record<string, unknown>,
  opts = { stepUp: true },
) =>
  app.inject({
    method: "POST",
    url: "/me/security/2fa/enable",
    payload,
    headers: await asCookieUser(app, cookie, opts),
  });

describe("POST /me/security/2fa/setup — begin TOTP enrolment", () => {
  it("S1 200 round-trip — hands back a secret and stores it as PENDING, not active", async () => {
    const user = await asUser(app);
    const res = await setup(user.cookie);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { secret: string; otpauthUri: string };
    expect(body.secret).toBeTruthy();
    expect(body.otpauthUri).toContain("otpauth://totp/");
    expect(body.otpauthUri).toContain(encodeURIComponent(user.email));

    // 🔴 AC1. Setup must not enable. The account is still single-factor, and the
    // secret is parked in the PENDING column — the two columns are the whole
    // difference between "enrolling" and "enrolled".
    const row = await expectPersisted<{
      twoFactorPendingSecret: string | null;
      twoFactorSecret: string | null;
      twoFactorEnabledAt: Date | null;
    }>("user", { id: user.id }, { twoFactorSecret: null, twoFactorEnabledAt: null });
    expect(row.twoFactorPendingSecret, "the pending secret is stored").not.toBeNull();
    // Stored encrypted, and decrypting it yields exactly what was handed out.
    expect(decryptSecret(row.twoFactorPendingSecret!)).toBe(body.secret);
    expect(row.twoFactorPendingSecret).not.toBe(body.secret);
  });

  it("S2 200 — a DIFFERENT input: calling it twice replaces the pending secret", async () => {
    // Someone who closes the tab and starts again. The second secret is the one
    // that counts; leaving the first live would mean an abandoned enrolment
    // stayed spendable.
    const user = await asUser(app);
    const first = (await setup(user.cookie)).json() as { secret: string };
    const second = (await setup(user.cookie)).json() as { secret: string };
    expect(second.secret).not.toBe(first.secret);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(decryptSecret(row.twoFactorPendingSecret!)).toBe(second.secret);

    // And the abandoned one is dead: a valid code for it cannot enable.
    const stale = await enable(user.cookie, { code: generateTotp(first.secret) });
    expectError(stale, 400);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });

  it("S3 401 — no credentials", async () => {
    expectError(await setup(undefined), 401, "UNAUTHORIZED");
  });

  it("S4 401 — a garbage token", async () => {
    expectError(await setup("access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S5 200 — the response is marked un-cacheable", async () => {
    // The body contains a live enrolment secret. A shared cache holding it would
    // hand somebody else the seed for this account's second factor.
    const user = await asUser(app);
    const res = await setup(user.cookie);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("S6 🔴 200 — one account's setup never touches another's", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await setup(alice.cookie);

    const bobRow = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });
    expect(bobRow.twoFactorPendingSecret, "Bob was not enrolling").toBeNull();
  });
});

describe("POST /me/security/2fa/enable — finish enrolment with a live code", () => {
  /** Enrol far enough to have a pending secret, and keep it. */
  async function pending(cookie: string) {
    return (await setup(cookie)).json() as { secret: string };
  }

  it("S1 200 round-trip — a live code promotes the secret and issues the recovery set", async () => {
    const user = await asUser(app);
    const { secret } = await pending(user.cookie);

    const res = await enable(user.cookie, { code: generateTotp(secret) });
    expect(res.statusCode).toBe(200);
    const codes = (res.json() as { recoveryCodes: string[] }).recoveryCodes;
    expect(codes.length).toBeGreaterThan(0);

    // The row is the proof: pending promoted to active, enabled stamped.
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorPendingSecret, "the pending column is cleared").toBeNull();
    expect(row.twoFactorSecret, "the secret is now active").not.toBeNull();
    expect(decryptSecret(row.twoFactorSecret!)).toBe(secret);
    expect(row.twoFactorEnabledAt).not.toBeNull();
    expect(row.twoFactorLastStep, "the replay guard is seeded").not.toBeNull();

    // 🔴 AC2, first half. The codes are returned once and stored HASHED — the
    // row must not contain anything a reader of the table could present.
    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(codes.length);
    for (const plain of codes) {
      expect(
        stored.some((r) => r.codeHash === plain),
        "a code was stored in the clear",
      ).toBe(false);
      expect(stored.some((r) => r.codeHash === hashRecoveryCode(plain))).toBe(true);
    }
    expect(stored.every((r) => r.usedAt === null)).toBe(true);
  });

  it("S2 200 — the owner is told, because enrolment is a security event", async () => {
    const user = await asUser(app);
    const { secret } = await pending(user.cookie);
    await enable(user.cookie, { code: generateTotp(secret) });

    expect(
      mockNotify.notify.mock.calls.some((c) => c[0] === "auth.2fa_enabled"),
      "somebody enrolling a factor on this account must hear about it",
    ).toBe(true);
  });

  it("S3 400 — enabling with no setup first is refused, and enables nothing", async () => {
    const user = await asUser(app);
    const res = await enable(user.cookie, { code: "123456" });
    expectError(res, 400);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });

  it("S4 400 — a DIFFERENT failure: a wrong code leaves the enrolment pending, not cancelled", async () => {
    // The half-finished state that matters. A wrong digit must not throw away
    // the secret the authenticator app has already stored, or the person has to
    // start over and delete an entry they cannot tell apart from the new one.
    const user = await asUser(app);
    const { secret } = await pending(user.cookie);

    expectError(await enable(user.cookie, { code: "000000" }), 400);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorEnabledAt, "2FA stays off after a wrong code").toBeNull();
    expect(row.twoFactorPendingSecret, "the enrolment survives a typo").not.toBeNull();
    // And the right code still works afterwards.
    expect((await enable(user.cookie, { code: generateTotp(secret) })).statusCode).toBe(200);
  });

  it("S5 400 — a code valid for somebody ELSE's pending secret is refused", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await pending(alice.cookie);
    const bobSecret = await pending(bob.cookie);

    // Bob's code, presented on Alice's session. The secret is read from the
    // session's own row, so there is nothing in the request to confuse.
    expectError(await enable(alice.cookie, { code: generateTotp(bobSecret.secret) }), 400);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });

  it("S6 400 — a body with no code names the field", async () => {
    const user = await asUser(app);
    expectValidationError(await enable(user.cookie, {}), "code");
  });

  it("S7 400 — the body is closed against unknown fields", async () => {
    const user = await asUser(app);
    await pending(user.cookie);
    expectValidationError(await enable(user.cookie, { code: "123456", userId: "somebody-else" }));
  });

  it("S8 401 — no credentials, whatever the body", async () => {
    // The guard runs in `onRequest`, ahead of schema validation, so an
    // anonymous caller gets 401 rather than 400 even with a malformed body.
    const res = await enable(undefined, {});
    const envelope = expectError(res, 401, "UNAUTHORIZED");
    expect(envelope.details?.fields, "a 401 must not carry validation detail").toBeUndefined();
  });

  it("S9 🔴 200 — the codes are the ONLY thing in the body, and the secret is not echoed", async () => {
    const user = await asUser(app);
    const { secret } = await pending(user.cookie);
    const res = await enable(user.cookie, { code: generateTotp(secret) });

    // `expectNoPii` cannot be used verbatim here, and that is not a gap in the
    // helper: `recoveryCodes` is on its forbidden list because on every OTHER
    // response it is a leak. This endpoint and the regenerate one are the two
    // places in the system where handing them over IS the contract, and they
    // hand them over exactly once. So the field is lifted out deliberately and
    // the depth walk still runs over everything else, rather than the check
    // being dropped for the one response that returns credential material.
    const { recoveryCodes, ...rest } = res.json() as { recoveryCodes: string[] };
    expectNoPii(rest);
    expect(Object.keys(res.json())).toEqual(["recoveryCodes"]);
    expect(recoveryCodes.every((c) => typeof c === "string" && c.length > 0)).toBe(true);
    // The secret is never echoed back on enable — the person already has it,
    // and a second copy is a second place it can be captured from.
    expect(res.body).not.toContain(secret);
  });

  it("S10 🔴 200 — re-enabling replaces the recovery set rather than adding to it", async () => {
    // AC2's last clause reached by the other door: `enable` also calls
    // `replaceRecoveryCodes`, so a second enrolment must invalidate the first
    // set. Codes that accumulated would mean a set the owner believes is gone.
    const user = await asUser(app);
    const first = await pending(user.cookie);
    const firstCodes = (
      (await enable(user.cookie, { code: generateTotp(first.secret) })).json() as {
        recoveryCodes: string[];
      }
    ).recoveryCodes;

    const second = await pending(user.cookie);
    const secondCodes = (
      (await enable(user.cookie, { code: generateTotp(second.secret) })).json() as {
        recoveryCodes: string[];
      }
    ).recoveryCodes;

    const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(secondCodes.length);
    const hashes = new Set(stored.map((r) => r.codeHash));
    for (const old of firstCodes) {
      expect(hashes.has(hashRecoveryCode(old)), "an old code survived re-enrolment").toBe(false);
    }
  });

  describe("🔴 F-006: with a second factor on, re-enrolment needs proof of it", () => {
    it("setup and enable refuse without a step-up, and replace nothing", async () => {
      const user = await asUser(app);
      const first = (await setup(user.cookie, { stepUp: false })).json() as { secret: string };
      const enabled = await enable(
        user.cookie,
        { code: generateTotp(first.secret) },
        { stepUp: false },
      );
      expect(enabled.statusCode, "the FIRST factor needs no step-up").toBe(200);
      const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      const codesBefore = await prisma.recoveryCode.count({ where: { userId: user.id } });

      const setupRefused = await setup(user.cookie, { stepUp: false });
      expectError(setupRefused, 403);
      expect(setupRefused.json().error.code).toBe("STEP_UP_REQUIRED");
      const enableRefused = await enable(user.cookie, { code: "000000" }, { stepUp: false });
      expectError(enableRefused, 403);

      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.twoFactorSecret).toBe(before.twoFactorSecret);
      expect(after.twoFactorPendingSecret).toBe(before.twoFactorPendingSecret);
      expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(codesBefore);

      // With the step-up, re-enrolment goes through.
      expect((await setup(user.cookie)).statusCode).toBe(200);
    });
  });
});
