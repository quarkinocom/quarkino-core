import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The sign-in descriptor (M34 T34.4a).
 *
 * Two properties, and they pull against each other on purpose.
 *
 * It must change NOTHING (AC1). A default instance has no rows for any of these
 * keys, so the descriptor reports what the server already does — a descriptor
 * that altered behaviour while claiming to report it would be worse than none.
 *
 * And it must not become decoration (AC5). The password rule it publishes is
 * the rule the server enforces, which is proved by submitting a password that
 * violates the published number and watching the server refuse it. There is one
 * definition of that number, so there is nowhere for the two to disagree.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_GOOGLE_ENABLED_KEY,
  AUTH_PASSWORD_MIN_LENGTH_KEY,
  AUTH_REGISTRATION_OPEN_KEY,
  DEFAULT_PASSWORD_MIN_LENGTH,
} = await import("../../../src/services/settings/auth-settings.js");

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

interface Descriptor {
  identifiers: { key: string; enabled: boolean }[];
  methods: { key: string; enabled: boolean; channels?: string[] }[];
  registrationOpen: boolean;
  passwordPolicy: { minLength: number };
  antiAutomation: { captchaProvider: string | null; powAfterFailures: number };
}

const describeSignIn = async () => {
  const res = await app.inject({ method: "GET", url: "/auth/config" });
  return { res, body: res.json() as Descriptor };
};

/** Write one of the auth settings, which a fresh instance has none of. */
async function setAuthSetting(key: string, type: "BOOLEAN" | "NUMBER", value: unknown) {
  await prisma.setting.create({
    data: { key, group: AUTH_SETTINGS_GROUP, label: key, type, value: value as never },
  });
}

describe("GET /auth/config — the sign-in descriptor (M34 T34.4a)", () => {
  it("reports today's behaviour on a default instance — this task changes nothing", async () => {
    const { res, body } = await describeSignIn();

    expect(res.statusCode).toBe(200);
    // Since T34.4b every identifier the server can READ is listed, flagged
    // rather than omitted — the same choice the permission matrix made for
    // developer-tier rows. Only email is on by default, so a fresh instance
    // still behaves exactly as it did.
    expect(body.identifiers).toEqual([
      { key: "email", enabled: true },
      { key: "phone", enabled: false },
      { key: "username", enabled: false },
    ]);
    const otp = body.methods.find((m) => m.key === "otp")!;
    expect(otp.enabled).toBe(true);
    // SMS is in the enum and wired to nothing. A descriptor that offered it
    // would send a client to an endpoint that cannot answer.
    expect(otp.channels).toEqual(["email"]);
    expect(body.registrationOpen).toBe(true);
    expect(body.passwordPolicy.minLength).toBe(DEFAULT_PASSWORD_MIN_LENGTH);
    // Password sign-in is OFF by default. Giving every existing instance a
    // second way into every customer account on upgrade would be a security
    // change wearing a feature's clothes.
    expect(body.methods.find((m) => m.key === "password")!.enabled).toBe(false);
  });

  it("is served to a GUEST — it is pre-authentication by nature", async () => {
    const { res } = await describeSignIn();
    expect(res.statusCode).toBe(200);
    // No cookie was sent, and none is needed: this is read before anybody has
    // authenticated, which is the whole point of it existing.
  });

  it("follows the settings once an instance has an opinion", async () => {
    await setAuthSetting(AUTH_REGISTRATION_OPEN_KEY, "BOOLEAN", false);
    await setAuthSetting(AUTH_PASSWORD_MIN_LENGTH_KEY, "NUMBER", 14);

    const { body } = await describeSignIn();
    expect(body.registrationOpen).toBe(false);
    expect(body.passwordPolicy.minLength).toBe(14);
  });

  it("reports a method as OFF when the instance turned it off", async () => {
    const before = await describeSignIn();
    const googleBefore = before.body.methods.find((m) => m.key === "google")!;

    await setAuthSetting(AUTH_GOOGLE_ENABLED_KEY, "BOOLEAN", false);

    const after = await describeSignIn();
    const google = after.body.methods.find((m) => m.key === "google")!;
    expect(google.enabled).toBe(false);
    // The method is still LISTED, flagged off rather than omitted — the same
    // choice the permission matrix made for developer-tier rows: a client that
    // cannot see why something is absent is a client that files a bug.
    expect(googleBefore).toBeDefined();
  });

  it("never claims Google when the instance has no client id", async () => {
    // Enthusiasm in a setting cannot conjure a credential.
    await setAuthSetting(AUTH_GOOGLE_ENABLED_KEY, "BOOLEAN", true);
    const { body } = await describeSignIn();
    const google = body.methods.find((m) => m.key === "google")!;
    expect(google.enabled).toBe(Boolean(app.config.GOOGLE_CLIENT_ID));
  });
});

describe("GET /auth/config — the descriptor carries no secret (M34 T34.4a AC3)", () => {
  it("names a CAPTCHA provider and never its secret", async () => {
    await prisma.setting.create({
      data: {
        key: "security_captcha_provider",
        group: "security",
        label: "Provider",
        type: "TEXT",
        value: "turnstile",
      },
    });
    await prisma.setting.create({
      data: {
        key: "security_captcha_secret",
        group: "security",
        label: "Secret",
        type: "TEXT",
        value: "sk_do_not_publish_me",
      },
    });

    const { res, body } = await describeSignIn();

    expect(body.antiAutomation.captchaProvider).toBe("turnstile");
    // The config object this is built from carries BOTH the name and the
    // secret. TWO things stop the secret: the service picks fields rather than
    // spreading, and the response schema is closed so anything unpicked is
    // stripped on the way out. A probe had to break both before this failed,
    // which is the right number of layers for a secret.
    expect(res.body).not.toContain("sk_do_not_publish_me");
    expect(res.body).not.toContain("captchaSecret");
  });

  it("carries nothing else the server holds — the shape is closed", async () => {
    const { res, body } = await describeSignIn();

    expect(Object.keys(body).sort()).toEqual([
      "antiAutomation",
      // #1377: what a new account must accept. A document's key, title and
      // current version, each already public through `GET /documents/{key}`.
      "documentsAtRegistration",
      "identifiers",
      "methods",
      "passwordPolicy",
      "registrationOpen",
      "requiredIdentifiers",
    ]);
    for (const forbidden of ["secret", "pepper", "JWT", "clientSecret", "hash"]) {
      expect(res.body.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });
});

describe("the published password rule is the enforced one (M34 T34.4a AC5)", () => {
  it("refuses a password one character short of what it publishes", async () => {
    const { body } = await describeSignIn();
    const min = body.passwordPolicy.minLength;
    const admin = await asAdmin(app, []);

    const tooShort = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: "whatever-it-is", newPassword: "a".repeat(min - 1) },
    });

    // Refused for LENGTH by the request schema, before anything about the
    // current password is considered. The CODE is what distinguishes it: the
    // status alone cannot, because a wrong current password is also a 400.
    expect(tooShort.statusCode).toBe(400);
    expect((tooShort.json() as { error: { code: string } }).error.code).toBe("REQUEST_VALIDATION");
  });

  it("does not refuse a password AT the published length for being short", async () => {
    const { body } = await describeSignIn();
    const min = body.passwordPolicy.minLength;
    const admin = await asAdmin(app, []);

    const longEnough = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: "definitely-not-their-password", newPassword: "a".repeat(min) },
    });

    // It fails — the current password is deliberately wrong — but NOT as a
    // validation error. Without this half, a server that refused every password
    // for any reason would satisfy the test above and publish a rule it does
    // not have.
    expect((longEnough.json() as { error: { code: string } }).error.code).not.toBe(
      "REQUEST_VALIDATION",
    );
  });
});
