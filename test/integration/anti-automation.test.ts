import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
const mockCaptcha = vi.hoisted(() => ({ verifyCaptcha: vi.fn() }));
vi.mock("../../src/services/security/captcha.js", () => mockCaptcha);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { solvePow, unsolvingNonce } = await import("../../src/lib/security/pow.js");

// T20.12 — anti-automation: PoW demanded after N failures, then a valid solution
// lets the login proceed; an optional CAPTCHA provider substitutes for PoW.

const PASSWORD = "correct horse battery staple";
const DIFFICULTY = 8; // low, so solving is instant in tests

describe("M20 T20.12 — anti-automation", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.setting.create({
      data: {
        key: "security_pow_difficulty",
        group: "security",
        label: "d",
        type: "NUMBER",
        value: DIFFICULTY,
      },
    });
  });

  let ipc = 0;
  const ip = () => `198.51.101.${(ipc += 1)}`;

  async function makeAdmin(email: string) {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  async function seedFailures(email: string, address: string, n: number) {
    for (let i = 0; i < n; i += 1) {
      await prisma.loginAttempt.create({
        data: {
          email,
          success: false,
          failureReason: "bad_password",
          method: "password",
          context: "admin",
          ipAddress: address,
        },
      });
    }
  }

  const login = (email: string, address: string, extra: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": address },
      remoteAddress: address,
      payload: { email, password: PASSWORD, ...extra },
    });

  it("below the threshold, login is unaffected", async () => {
    await makeAdmin("clean@x.com");
    const address = ip();
    await seedFailures("clean@x.com", address, 2); // below default (3)
    const res = await login("clean@x.com", address);
    expect(res.statusCode).toBe(200);
    expect(res.json().admin.email).toBe("clean@x.com");
  });

  it("at/above the threshold, demands PoW; a valid solution proceeds", async () => {
    await makeAdmin("bot@x.com");
    const address = ip();
    await seedFailures("bot@x.com", address, 3); // == default threshold

    const challenged = await login("bot@x.com", address);
    expect(challenged.statusCode).toBe(200);
    expect(challenged.json().challengeRequired).toBe(true);
    const { prefix, difficulty } = challenged.json().powChallenge;
    expect(difficulty).toBe(DIFFICULTY);

    // solve + retry → proceeds to password check → logs in
    const nonce = solvePow(prefix, difficulty);
    const ok = await login("bot@x.com", address, { powPrefix: prefix, powSolution: nonce });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().admin.email).toBe("bot@x.com");
  });

  it("re-issues a challenge for a missing or bad solution (no password leak)", async () => {
    await makeAdmin("retry@x.com");
    const address = ip();
    await seedFailures("retry@x.com", address, 3);

    const challenged = await login("retry@x.com", address);
    const { prefix } = challenged.json().powChallenge;

    // The seeded rows are what the gate counts, so their absence is asserted
    // HERE — a state problem then fails saying "0 failures" rather than as a
    // missing field three lines later.
    expect(
      await prisma.loginAttempt.count({ where: { email: "retry@x.com", success: false } }),
    ).toBe(3);

    // A nonce PROVED not to solve, not a hardcoded "nope": a challenge prefix
    // carries an expiry so it differs every run, and any fixed wrong answer is
    // accidentally right about 1 in 2^difficulty runs (#546).
    const wrong = unsolvingNonce(prefix, DIFFICULTY);

    // wrong solution → still challenged, never a password check (so a challenged
    // account is never confirmed to exist — the gate is keyed on failures, not
    // on whether the email is real).
    const bad = await login("retry@x.com", address, { powPrefix: prefix, powSolution: wrong });
    expect(bad.json().challengeRequired).toBe(true);
  });

  it("uses the configured CAPTCHA provider instead of PoW when set", async () => {
    await prisma.setting.createMany({
      data: [
        {
          key: "security_captcha_provider",
          group: "security",
          label: "p",
          type: "TEXT",
          value: "turnstile",
        },
        {
          key: "security_captcha_secret",
          group: "security",
          label: "s",
          type: "TEXT",
          value: "sekret",
        },
      ],
    });
    await makeAdmin("cap@x.com");
    const address = ip();
    await seedFailures("cap@x.com", address, 3);

    // no token → CAPTCHA demanded
    mockCaptcha.verifyCaptcha.mockResolvedValue(false);
    const demanded = await login("cap@x.com", address);
    expect(demanded.json().challengeRequired).toBe(true);
    expect(demanded.json().captcha.provider).toBe("turnstile");

    // valid token → proceeds
    mockCaptcha.verifyCaptcha.mockResolvedValue(true);
    const ok = await login("cap@x.com", address, { captchaToken: "tok" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().admin.email).toBe("cap@x.com");
    expect(mockCaptcha.verifyCaptcha).toHaveBeenCalledWith("turnstile", "sekret", "tok");
  });

  describe("#1108 — the CAPTCHA secret is encrypted at rest and opened for the provider", () => {
    const SECRET_KEY = "security_captcha_secret";
    async function configure(secret: string) {
      await prisma.setting.createMany({
        data: [
          {
            key: "security_captcha_provider",
            group: "security",
            label: "p",
            type: "TEXT",
            value: "turnstile",
          },
          { key: SECRET_KEY, group: "security", label: "s", type: "TEXT", value: secret },
        ],
      });
    }
    async function operatorCookie() {
      const admin = await makeAdmin(`ops-${ip()}@x.com`);
      return `access_token=${app.jwt.sign({ userId: admin.id })}`;
    }
    const writeSecret = (cookie: string, value: string) =>
      app.inject({
        method: "PATCH",
        url: `/admin/settings/${SECRET_KEY}`,
        headers: { cookie },
        payload: { value },
      });
    const stored = async () =>
      (await prisma.setting.findUniqueOrThrow({ where: { key: SECRET_KEY } })).value;
    async function challengedLogin(email: string, extra: Record<string, unknown> = {}) {
      await makeAdmin(email);
      const address = ip();
      await seedFailures(email, address, 3);
      return login(email, address, extra);
    }

    it("🔴 written through the settings API: an envelope in the column, the plaintext at the provider", async () => {
      await configure("");
      const cookie = await operatorCookie();

      const written = await writeSecret(cookie, "provider-key");
      expect(written.statusCode, written.body.slice(0, 200)).toBe(200);
      // 🔒 Not in the response either — an admin reads the envelope, as for
      // every other secret, never the key the provider issued.
      expect(written.body).not.toContain("provider-key");
      const column = String(await stored());
      expect(column).toMatch(/^v1:/);
      expect(column).not.toContain("provider-key");

      mockCaptcha.verifyCaptcha.mockResolvedValue(true);
      const ok = await challengedLogin("enc@x.com", { captchaToken: "tok" });
      expect(ok.statusCode).toBe(200);
      expect(mockCaptcha.verifyCaptcha).toHaveBeenCalledWith("turnstile", "provider-key", "tok");
    });

    it("a settings form saved without touching the field keeps the key working", async () => {
      // The envelope an admin reads, sent straight back. Encrypted again, it
      // would open to the envelope — handed to the provider as a key.
      await configure("");
      const cookie = await operatorCookie();
      await writeSecret(cookie, "provider-key");
      const envelope = String(await stored());

      expect((await writeSecret(cookie, envelope)).statusCode).toBe(200);
      expect(await stored()).toBe(envelope);
      mockCaptcha.verifyCaptcha.mockResolvedValue(true);
      await challengedLogin("resave@x.com", { captchaToken: "tok" });
      expect(mockCaptcha.verifyCaptcha).toHaveBeenCalledWith("turnstile", "provider-key", "tok");
    });

    it("an operator may clear it, and a cleared or empty secret leaves CAPTCHA off", async () => {
      await configure("");
      const cookie = await operatorCookie();
      await writeSecret(cookie, "provider-key");
      expect((await writeSecret(cookie, "")).statusCode).toBe(200);
      expect(await stored()).toBeNull();

      const demanded = await challengedLogin("cleared@x.com");
      expect(demanded.json().challengeRequired).toBe(true);
      expect(demanded.json().captcha).toBeUndefined();
      expect(mockCaptcha.verifyCaptcha).not.toHaveBeenCalled();
    });

    it("🔒 an envelope this instance cannot open is never handed to the provider as a key", async () => {
      // Well-formed and undecryptable: a row copied from another instance, or a
      // key that changed. Proof-of-work still stands in front of the door.
      await configure("v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC");
      const demanded = await challengedLogin("foreign@x.com");
      expect(demanded.json().challengeRequired).toBe(true);
      expect(demanded.json().captcha).toBeUndefined();
      expect(mockCaptcha.verifyCaptcha).not.toHaveBeenCalled();
    });
  });
});
