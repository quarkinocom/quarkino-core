import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #127 — step-up with a passkey.
 *   POST /me/security/step-up/options → an assertion challenge
 *   POST /me/security/step-up         → accepts `{ webauthn: { authToken, response } }`
 *
 * A passkey-only admin used to have only recovery codes to spend here (F-275).
 * The WebAuthn crypto is the library's job (as in `test/integration/webauthn.test.ts`):
 * it is mocked with a fixture authenticator, to test OUR wiring — the challenge,
 * the clone check, the spent challenge.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
const mockWebauthn = vi.hoisted(() => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
vi.mock("@simplewebauthn/server", () => mockWebauthn);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { giveSystemRole } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  mockWebauthn.generateAuthenticationOptions.mockResolvedValue({ challenge: "step-chal" });
  // A counter of 0 is an authenticator that does not count: only the spent
  // challenge can stop a replay of its assertion.
  mockWebauthn.verifyAuthenticationResponse.mockResolvedValue({
    verified: true,
    authenticationInfo: { newCounter: 0 },
  });
});

let n = 0;
const ip = () => `10.77.${Math.floor(++n / 250)}.${n % 250}`;

async function passkeyAdmin(email: string) {
  const user = await prisma.user.create({ data: { email, role: "ADMIN" } });
  await giveSystemRole(user.id, "super_admin");
  await prisma.webAuthnCredential.create({
    data: {
      userId: user.id,
      credentialId: `cred-${email}`,
      publicKey: Buffer.from([9]).toString("base64"),
    },
  });
  return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

const options = (cookie: string) =>
  app.inject({
    method: "POST",
    url: "/me/security/step-up/options",
    headers: { cookie },
    remoteAddress: ip(),
  });
const stepUp = (cookie: string, payload: unknown) =>
  app.inject({
    method: "POST",
    url: "/me/security/step-up",
    headers: { cookie },
    remoteAddress: ip(),
    payload: payload as object,
  });

describe("POST /me/security/step-up — a passkey assertion (#127)", () => {
  it("🔴 #127: a passkey assertion mints the step-up, and the same assertion is refused again", async () => {
    const { cookie } = await passkeyAdmin("p1@example.test");
    const opt = await options(cookie);
    expect(opt.statusCode).toBe(200);
    expect(opt.json().options.challenge).toBe("step-chal");

    const body = {
      webauthn: { authToken: opt.json().token, response: { id: "cred-p1@example.test" } },
    };
    const first = await stepUp(cookie, body);
    expect(first.statusCode).toBe(200);
    expect(first.json().steppedUp).toBe(true);
    expect(first.cookies.some((c) => c.name === "step_up")).toBe(true);

    const replay = await stepUp(cookie, body);
    expect(replay.statusCode).toBe(400);
    // The refusal is counted as a failed attempt, as any wrong proof is.
    expect(await prisma.loginAttempt.count({ where: { method: "webauthn", success: false } })).toBe(
      1,
    );
  });

  it("an assertion that does not verify is refused and mints nothing", async () => {
    const { cookie } = await passkeyAdmin("p2@example.test");
    const opt = await options(cookie);
    mockWebauthn.verifyAuthenticationResponse.mockRejectedValue(new Error("bad signature"));
    const res = await stepUp(cookie, {
      webauthn: { authToken: opt.json().token, response: { id: "cred-p2@example.test" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.cookies.some((c) => c.name === "step_up")).toBe(false);
  });

  it("another person's assertion challenge is refused", async () => {
    const a = await passkeyAdmin("pa@example.test");
    const b = await passkeyAdmin("pb@example.test");
    const opt = await options(a.cookie);
    const res = await stepUp(b.cookie, {
      webauthn: { authToken: opt.json().token, response: { id: "cred-pb@example.test" } },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /me/security/step-up/options — the assertion challenge (#127)", () => {
  it("an account with no passkey gets 400 from /options", async () => {
    const user = await prisma.user.create({ data: { email: "np@example.test", role: "ADMIN" } });
    const res = await options(`access_token=${app.jwt.sign({ userId: user.id })}`);
    expect(res.statusCode).toBe(400);
  });

  it("needs a session", async () => {
    const res = await app.inject({ method: "POST", url: "/me/security/step-up/options" });
    expect(res.statusCode).toBe(401);
  });
});
