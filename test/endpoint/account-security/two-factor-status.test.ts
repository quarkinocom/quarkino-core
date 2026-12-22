import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /me/security/2fa  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/account-security/GET_me_security_2fa.md
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser, asGuest } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { generateRecoveryCodes } = await import("../../../src/lib/security/recovery-codes.js");
const { userRequiresSecondFactor } =
  await import("../../../src/services/security/two-factor-login.service.js");

describe("GET /me/security/2fa — the caller's second-factor status", () => {
  let app: FastifyInstance;

  const status = (cookie?: string) =>
    app.inject({
      method: "GET",
      url: "/me/security/2fa",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 — an account with nothing enrolled reports off, with no count", async () => {
    const user = await asUser(app);
    const res = await status(user.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      enabled: false,
      enabledAt: null,
      recoveryCodesRemaining: 0,
      // Both added in W4.9 (#857) and both false/zero here, which is the point:
      // an account with nothing enrolled is the one shape where the old field
      // and the new one agree, so the difference between them shows up in S8
      // rather than being hidden by a fixture that has neither factor.
      hasSecondFactor: false,
      passkeys: { count: 0 },
    });
  });

  it("🔴 F-574: a passkey-only account that was given codes reports how many remain", async () => {
    const user = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-only",
        publicKey: Buffer.from([1]).toString("base64"),
      },
    });
    const { hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const body = (await status(user.cookie)).json();

    expect(body.enabled).toBe(false);
    expect(
      body.recoveryCodesRemaining,
      "the page would urge a person with codes to make new ones",
    ).toBe(hashes.length);
  });

  it("S2 200 — a DIFFERENT input: a TOTP account reports on, with the time and the count", async () => {
    const user = await asUser(app);
    const enabledAt = new Date("2026-03-04T05:06:07.000Z");
    await prisma.user.update({
      where: { id: user.id },
      data: { twoFactorEnabledAt: enabledAt, twoFactorSecret: encryptSecret(generateTotpSecret()) },
    });
    const { hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const res = await status(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      recoveryCodesRemaining: hashes.length,
    });
  });

  it("S3 200 — the count follows the rows, not the enable event", async () => {
    // What a person actually needs from this endpoint: how many codes they have
    // LEFT. A count that reported the size of the issued set would say ten
    // forever and be worthless exactly when it matters.
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    const { hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });
    const first = await prisma.recoveryCode.findFirstOrThrow({ where: { userId: user.id } });
    await prisma.recoveryCode.update({
      where: { id: first.id },
      data: { usedAt: new Date() },
    });

    expect((await status(user.cookie)).json().recoveryCodesRemaining).toBe(hashes.length - 1);
  });

  it("S4 401 — no credentials", async () => {
    expectError(await status(asGuest().cookie), 401, "UNAUTHORIZED");
  });

  it("S5 401 — a garbage token", async () => {
    expectError(await status("access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S6 🔴 200 — the body never carries the secret or the codes", async () => {
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    const res = await status(user.cookie);
    expectNoPii(res.json());
    // Belt and braces over the serialised text: the encrypted secret is still a
    // secret, and a schema that grew a field would leak it silently.
    expect(res.body).not.toContain("twoFactorSecret");
    expect(Object.keys(res.json()).sort()).toEqual([
      "enabled",
      "enabledAt",
      "hasSecondFactor",
      "passkeys",
      "recoveryCodesRemaining",
    ]);
  });

  it("S7 🔴 200 — one account's status is never another's", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await prisma.user.update({
      where: { id: bob.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });

    // Alice has nothing enrolled; Bob does. There is no parameter naming a
    // person, so the only thing that can go wrong is the subject being read
    // from somewhere other than the session.
    expect((await status(alice.cookie)).json().enabled).toBe(false);
    expect((await status(bob.cookie)).json().enabled).toBe(true);
  });

  // #857: `getTwoFactorStatus` read `twoFactorEnabledAt` while the login flow
  // read `userRequiresSecondFactor`, which also counts a passkey. The two
  // disagreed and this endpoint was the one that was wrong. Repaired in W4.9.
  it("S8 200 — an account behind a PASSKEY is not reported as unprotected (#857)", async () => {
    const user = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-status",
        publicKey: Buffer.from([9]).toString("base64"),
      },
    });

    const res = await status(user.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // 🔴 This scenario was written asserting `enabled: true`, and the repair
    // went the other way deliberately — so the assertion is AMENDED rather than
    // left to fail against a decision.
    //
    // `enabled` sits beside `enabledAt` and `recoveryCodesRemaining`, which are
    // TOTP facts. Widening it to mean "any second factor" would have made all
    // three incoherent together AND changed a shipped field's meaning for every
    // existing reader, which the owner's rule says to avoid where an additive
    // form exists. One does: `hasSecondFactor` answers the question the panel
    // actually has, and `enabled` keeps saying the true thing it always said.
    expect(body.enabled, "TOTP genuinely is not enrolled").toBe(false);
    expect(
      body.hasSecondFactor,
      "an account challenged at login must not report itself unprotected",
    ).toBe(true);
    expect(body.passkeys.count).toBe(1);
  });

  it("S9 the status endpoint and the LOGIN flow agree about every account shape (#857)", async () => {
    // 🔴 The clause that stops them drifting apart again, and the reason #857
    // existed at all: two functions, each correct about its own question, giving
    // one screen an answer the login flow contradicted every time somebody
    // signed in.
    //
    // Not circular. The endpoint is reached over HTTP and `userRequiresSecondFactor`
    // is called directly, so if somebody re-copies the rule into the service
    // instead of calling it, the two sides come apart here with the account
    // shape that broke them named.
    const none = await asUser(app);
    const withPasskey = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: withPasskey.id,
        credentialId: "cred-agree",
        publicKey: Buffer.from([7]).toString("base64"),
      },
    });
    const withTotp = await asUser(app);
    await prisma.user.update({
      where: { id: withTotp.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });

    for (const account of [none, withPasskey, withTotp]) {
      const row = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
      const loginWould = await userRequiresSecondFactor(row);
      const endpointSays = (await status(account.cookie)).json().hasSecondFactor;
      expect(
        endpointSays,
        `the screen and the login flow disagree for ${account.id}: login challenges ` +
          `${String(loginWould)}, the endpoint reports ${String(endpointSays)}`,
      ).toBe(loginWould);
    }

    // The positive control: the three shapes are not all the same answer, or
    // this loop would pass with both sides hard-coded to one value.
    const answers = await Promise.all(
      [none, withPasskey, withTotp].map(
        async (a) => (await status(a.cookie)).json().hasSecondFactor,
      ),
    );
    expect(new Set(answers).size, "the three account shapes must not agree").toBe(2);
  });
});
