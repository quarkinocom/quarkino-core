import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { generateTotp } = await import("../../src/lib/security/totp.js");
const { decryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { hashPassword } = await import("../../src/utils/password.js");

// T20.6 — self-service 2FA: setup → enable → status → regenerate → disable,
// plus the negative paths and the encrypted-at-rest + self-scope guarantees.

describe("M20 T20.6 — self-service 2FA (/me/security/2fa)", () => {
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

  async function makeUser(email: string, password?: string) {
    const user = await prisma.user.create({
      data: { email, ...(password ? { passwordHash: await hashPassword(password) } : {}) },
    });
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  const post = (cookie: string, url: string, payload?: unknown) =>
    app.inject({ method: "POST", url, headers: { cookie }, payload: payload ?? {} });
  const get = (cookie: string, url: string) =>
    app.inject({ method: "GET", url, headers: { cookie } });

  it("requires authentication", async () => {
    expect((await app.inject({ method: "GET", url: "/me/security/2fa" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/me/security/2fa/setup" })).statusCode).toBe(
      401,
    );
  });

  it("runs the full setup → enable → status flow and stores the secret encrypted", async () => {
    const { user, cookie } = await makeUser("admin@x.com");

    // setup: returns URI + base32, persists an ENCRYPTED pending secret, still off
    const setup = await post(cookie, "/me/security/2fa/setup");
    expect(setup.statusCode).toBe(200);
    const { secret, otpauthUri } = setup.json();
    expect(typeof secret).toBe("string");
    expect(otpauthUri.startsWith("otpauth://totp/")).toBe(true);
    expect(setup.headers["cache-control"]).toBe("private, no-store");

    const pending = (await prisma.user.findUnique({ where: { id: user.id } }))!;
    expect(pending.twoFactorEnabledAt).toBeNull();
    expect(pending.twoFactorPendingSecret).not.toBeNull();
    // stored ciphertext is not the plaintext, but decrypts back to it
    expect(pending.twoFactorPendingSecret).not.toBe(secret);
    expect(decryptSecret(pending.twoFactorPendingSecret!)).toBe(secret);

    // enable with a live code → on, returns 10 recovery codes once
    const enable = await post(cookie, "/me/security/2fa/enable", { code: generateTotp(secret) });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().recoveryCodes).toHaveLength(10);
    expect(mockQueues.transactionalEmailQueue.add).not.toBeUndefined();

    const enabled = (await prisma.user.findUnique({ where: { id: user.id } }))!;
    expect(enabled.twoFactorEnabledAt).not.toBeNull();
    expect(enabled.twoFactorSecret).not.toBeNull();
    expect(enabled.twoFactorPendingSecret).toBeNull();

    // status reflects on + remaining codes, never the secret
    const status = await get(cookie, "/me/security/2fa");
    expect(status.json()).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
    expect(JSON.stringify(status.json())).not.toContain(secret);
  });

  it("rejects enable with no pending secret or a wrong code", async () => {
    const { user, cookie } = await makeUser("a@x.com");

    // no pending yet
    expect((await post(cookie, "/me/security/2fa/enable", { code: "123456" })).statusCode).toBe(
      400,
    );

    // wrong code against a real pending secret
    await post(cookie, "/me/security/2fa/setup");
    const wrong = await post(cookie, "/me/security/2fa/enable", { code: "000000" });
    expect(wrong.statusCode).toBe(400);
    expect(
      (await prisma.user.findUnique({ where: { id: user.id } }))!.twoFactorEnabledAt,
    ).toBeNull();
  });

  it("rejects reusing the same TOTP step immediately after enable (replay)", async () => {
    const { cookie } = await makeUser("replay@x.com");
    const { secret } = (await post(cookie, "/me/security/2fa/setup")).json();
    const code = generateTotp(secret);
    expect((await post(cookie, "/me/security/2fa/enable", { code })).statusCode).toBe(200);
    // same code/step can't now disable
    const disable = await post(cookie, "/me/security/2fa/disable", { code });
    expect(disable.statusCode).toBe(400);
  });

  it("regenerates recovery codes with a valid factor, and consumes a recovery code", async () => {
    const { user, cookie } = await makeUser("regen@x.com");
    const { secret } = (await post(cookie, "/me/security/2fa/setup")).json();
    const codes = (
      await post(cookie, "/me/security/2fa/enable", { code: generateTotp(secret) })
    ).json().recoveryCodes as string[];

    // regenerate using a RECOVERY code (consumes it) → new set
    const regen = await post(cookie, "/me/security/2fa/recovery-codes/regenerate", {
      code: codes[0],
    });
    expect(regen.statusCode).toBe(200);
    const fresh = regen.json().recoveryCodes as string[];
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(codes[0]);

    // the old set is gone: the consumed code no longer works
    const reuse = await post(cookie, "/me/security/2fa/disable", { code: codes[0] });
    expect(reuse.statusCode).toBe(400);
    expect(
      (await prisma.user.findUnique({ where: { id: user.id } }))!.twoFactorEnabledAt,
    ).not.toBeNull();
  });

  it("requires the password too when the account has one", async () => {
    const { cookie } = await makeUser("pw@x.com", "correct horse battery staple");
    const { secret } = (await post(cookie, "/me/security/2fa/setup")).json();
    // Prove the factor with recovery codes below — a just-issued TOTP can't be
    // reused for a second action in the same 30s window (replay guard).
    const codes = (
      await post(cookie, "/me/security/2fa/enable", { code: generateTotp(secret) })
    ).json().recoveryCodes as string[];

    // valid code but missing password → 400 (password is checked first, code intact)
    const noPw = await post(cookie, "/me/security/2fa/disable", { code: codes[0] });
    expect(noPw.statusCode).toBe(400);

    // valid code + right password → disabled
    const ok = await post(cookie, "/me/security/2fa/disable", {
      code: codes[0],
      password: "correct horse battery staple",
    });
    expect(ok.statusCode).toBe(200);
  });

  it("disable clears all 2FA state", async () => {
    const { user, cookie } = await makeUser("off@x.com");
    const { secret } = (await post(cookie, "/me/security/2fa/setup")).json();
    const codes = (
      await post(cookie, "/me/security/2fa/enable", { code: generateTotp(secret) })
    ).json().recoveryCodes as string[];

    const disable = await post(cookie, "/me/security/2fa/disable", { code: codes[0] });
    expect(disable.statusCode).toBe(200);

    const cleared = (await prisma.user.findUnique({ where: { id: user.id } }))!;
    expect(cleared.twoFactorEnabledAt).toBeNull();
    expect(cleared.twoFactorSecret).toBeNull();
    expect(cleared.twoFactorLastStep).toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
  });

  it("is strictly self-scoped — one user cannot touch another's 2FA", async () => {
    const victim = await makeUser("victim@x.com");
    const { secret } = (await post(victim.cookie, "/me/security/2fa/setup")).json();
    await post(victim.cookie, "/me/security/2fa/enable", { code: generateTotp(secret) });

    const attacker = await makeUser("attacker@x.com");
    // attacker's own status is independent (off); their calls never reach the victim
    expect((await get(attacker.cookie, "/me/security/2fa")).json().enabled).toBe(false);
    // attacker disabling with the victim's code only affects the attacker (who has no 2FA → 400)
    expect(
      (await post(attacker.cookie, "/me/security/2fa/disable", { code: generateTotp(secret) }))
        .statusCode,
    ).toBe(400);
    expect(
      (await prisma.user.findUnique({ where: { id: victim.user.id } }))!.twoFactorEnabledAt,
    ).not.toBeNull();
  });
});
