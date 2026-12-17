import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

// The WebAuthn crypto is the library's job (pinned + audited); we mock it with a
// fixture authenticator to test OUR wiring: challenge handling, credential
// storage, counter/clone detection, self-scope, and the login integration.
const mockWebauthn = vi.hoisted(() => ({
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(),
  generateAuthenticationOptions: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
vi.mock("@simplewebauthn/server", () => mockWebauthn);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asCookieUser } = await import("../helpers/step-up.js");
const { hashPassword } = await import("../../src/utils/password.js");

describe("M20 T20.9 — WebAuthn / passkeys", () => {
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
          id: "cred-1",
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ["internal"],
        },
      },
    });
    mockWebauthn.generateAuthenticationOptions.mockResolvedValue({ challenge: "auth-chal" });
    mockWebauthn.verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 1 },
    });
  });

  const PASSWORD = "correct horse battery staple";
  let ipc = 0;
  const ip = () => `192.0.2.${(ipc += 1)}`;
  const cookieOf = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function makeUser(email: string, admin = false) {
    const user = await prisma.user.create({
      data: {
        email,
        ...(admin ? { role: "ADMIN", passwordHash: await hashPassword(PASSWORD) } : {}),
      },
    });
    await giveSystemRole(user.id, "super_admin");
    return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  async function seedCredential(userId: string, credentialId = "cred-1", counter = 0n) {
    return prisma.webAuthnCredential.create({
      data: { userId, credentialId, publicKey: Buffer.from([9]).toString("base64"), counter },
    });
  }

  it("registers a passkey and lists it", async () => {
    const { user, cookie } = await makeUser("pk@x.com");

    const opts = await app.inject({
      method: "POST",
      url: "/me/security/webauthn/register/options",
      headers: { cookie },
    });
    expect(opts.statusCode).toBe(200);
    expect(typeof opts.json().token).toBe("string");

    const verify = await app.inject({
      method: "POST",
      url: "/me/security/webauthn/register/verify",
      headers: { cookie },
      payload: { token: opts.json().token, response: { id: "cred-1" }, label: "My key" },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().label).toBe("My key");

    const stored = await prisma.webAuthnCredential.findFirst({ where: { userId: user.id } });
    expect(stored?.credentialId).toBe("cred-1");
    expect(stored?.counter).toBe(0n);

    const list = await app.inject({
      method: "GET",
      url: "/me/security/webauthn",
      headers: { cookie },
    });
    expect(list.json().credentials).toHaveLength(1);
  });

  it("rejects register/verify when the attestation fails", async () => {
    const { cookie } = await makeUser("bad@x.com");
    mockWebauthn.verifyRegistrationResponse.mockResolvedValueOnce({ verified: false });
    const opts = await app.inject({
      method: "POST",
      url: "/me/security/webauthn/register/options",
      headers: { cookie },
    });
    const verify = await app.inject({
      method: "POST",
      url: "/me/security/webauthn/register/verify",
      headers: { cookie },
      payload: { token: opts.json().token, response: { id: "cred-1" } },
    });
    expect(verify.statusCode).toBe(400);
  });

  it("a passkey-only admin is challenged at login and completes via /auth/2fa", async () => {
    const admin = await makeUser("passkey-admin@x.com", true);
    await seedCredential(admin.user.id);

    const first = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: { email: "passkey-admin@x.com", password: PASSWORD },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().twoFactorRequired).toBe(true);
    const challengeToken = first.json().challengeToken;

    const wopts = await app.inject({
      method: "POST",
      url: "/auth/2fa/webauthn/options",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: { challengeToken },
    });
    expect(wopts.statusCode).toBe(200);

    const done = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: {
        challengeToken,
        webauthn: { authToken: wopts.json().token, response: { id: "cred-1" } },
      },
    });
    expect(done.statusCode).toBe(200);
    expect(cookieOf(done, "access_token")).toBeTruthy();

    // counter advanced + attempt recorded as method=webauthn
    const cred = await prisma.webAuthnCredential.findUnique({ where: { credentialId: "cred-1" } });
    expect(cred?.counter).toBe(1n);
    const rows = await prisma.loginAttempt.findMany({
      where: { email: "passkey-admin@x.com", success: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.method).toBe("webauthn");
  });

  it("rejects an assertion whose counter regresses (clone detection)", async () => {
    const admin = await makeUser("clone@x.com", true);
    await seedCredential(admin.user.id, "cred-1", 5n); // stored counter high
    mockWebauthn.verifyAuthenticationResponse.mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 3 }, // regressed
    });

    const challengeToken = app.jwt.sign({ userId: admin.user.id, purpose: "2fa", ctx: "admin" });
    const wopts = await app.inject({
      method: "POST",
      url: "/auth/2fa/webauthn/options",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: { challengeToken },
    });
    const done = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: {
        challengeToken,
        webauthn: { authToken: wopts.json().token, response: { id: "cred-1" } },
      },
    });
    expect(done.statusCode).toBe(401);
  });

  it("deleting a credential is self-scoped (404 for a stranger's)", async () => {
    const owner = await makeUser("owner2@x.com");
    const cred = await seedCredential(owner.user.id, "owner-cred");
    const attacker = await makeUser("attacker2@x.com");

    const cross = await app.inject({
      method: "DELETE",
      url: `/me/security/webauthn/${cred.id}`,
      // Stepped up, so the 404 is the ownership check and not the step-up's.
      headers: await asCookieUser(app, attacker.cookie),
    });
    expect(cross.statusCode).toBe(404);

    const own = await app.inject({
      method: "DELETE",
      url: `/me/security/webauthn/${cred.id}`,
      // Removing a passkey is a change to the account's factors (F-009).
      headers: await asCookieUser(app, owner.cookie),
    });
    expect(own.statusCode).toBe(200);
    expect(await prisma.webAuthnCredential.count({ where: { userId: owner.user.id } })).toBe(0);
  });

  it("requires authentication for the self-service endpoints", async () => {
    expect((await app.inject({ method: "GET", url: "/me/security/webauthn" })).statusCode).toBe(
      401,
    );
  });
});
