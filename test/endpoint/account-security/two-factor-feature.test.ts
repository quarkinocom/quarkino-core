import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What switching `two_factor` off does, and what it deliberately does not
 * (M72 T72.9).
 *
 * The feature was declared, shown on the panel and read by nothing: switched
 * off, every 2FA route still answered. It now stops new enrolment, a TOTP
 * secret or a passkey, with the 404 a feature that is off gives. It stops
 * nothing else. A factor somebody already has goes on protecting them at
 * sign-in, and stays theirs to use, replace and remove: a switch that stripped
 * every account's second factor at once is the first one an attacker holding
 * the panel would throw.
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
const { setFeature } = await import("../../helpers/features.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { generateTotp } = await import("../../../src/lib/security/totp.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { AUTH_SETTINGS_GROUP, AUTH_METHODS_KEY } =
  await import("../../../src/services/settings/auth-settings.js");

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

const post = (url: string, cookie?: string, payload?: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload ? { payload } : {}),
  });

/** Setup and enable, while the feature is on: an account with a TOTP factor. */
async function enrolled() {
  const user = await asUser(app);
  const { secret } = (await post("/me/security/2fa/setup", user.cookie)).json() as {
    secret: string;
  };
  const enable = await post("/me/security/2fa/enable", user.cookie, {
    code: generateTotp(secret),
  });
  expect(enable.statusCode).toBe(200);
  return { ...user, recoveryCodes: (enable.json() as { recoveryCodes: string[] }).recoveryCodes };
}

const ENROLMENT = [
  { url: "/me/security/2fa/setup" },
  { url: "/me/security/2fa/enable", payload: { code: "123456" } },
  { url: "/me/security/webauthn/register/options" },
  {
    url: "/me/security/webauthn/register/verify",
    payload: { token: "t", response: { id: "x", rawId: "x", type: "public-key", response: {} } },
  },
];

describe("with two_factor off, a new factor cannot be enrolled", () => {
  it.each(ENROLMENT)("$url answers 404, and writes nothing", async ({ url, payload }) => {
    const user = await asUser(app);
    await setFeature("two_factor", false);

    expectError(await post(url, user.cookie, payload), 404, "NOT_FOUND");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorPendingSecret).toBeNull();
    expect(row.twoFactorEnabledAt).toBeNull();
    expect(await prisma.webAuthnCredential.count()).toBe(0);
    // Authentication answers first: the switch tells an anonymous caller nothing.
    expect((await post(url, undefined, payload)).statusCode).toBe(401);
  });

  it("enrols again the moment it is back on", async () => {
    const user = await asUser(app);
    await setFeature("two_factor", false);
    expect((await post("/me/security/2fa/setup", user.cookie)).statusCode).toBe(404);
    await setFeature("two_factor", true);
    expect((await post("/me/security/2fa/setup", user.cookie)).statusCode).toBe(200);
  });
});

describe("with two_factor off, a factor already enrolled keeps working", () => {
  it("is still asked for at sign-in", async () => {
    const user = await enrolled();
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword("a-perfectly-good-passphrase") },
    });
    await prisma.setting.upsert({
      where: { key: AUTH_METHODS_KEY },
      update: { value: "otp,google,password" },
      create: {
        key: AUTH_METHODS_KEY,
        group: AUTH_SETTINGS_GROUP,
        label: AUTH_METHODS_KEY,
        type: "TEXT",
        value: "otp,google,password",
      },
    });
    await setFeature("two_factor", false);

    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: user.email, password: "a-perfectly-good-passphrase" },
      remoteAddress: "10.72.9.1",
    });
    const body = res.json() as { twoFactorRequired?: boolean; challengeToken?: string };
    expect(body.twoFactorRequired).toBe(true);
    expect(body.challengeToken).toBeTruthy();
    // Step one is not a sign-in, whatever the switch says.
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("reports itself, and can be replaced and removed by its owner", async () => {
    const user = await enrolled();
    await setFeature("two_factor", false);

    const status = await app.inject({
      method: "GET",
      url: "/me/security/2fa",
      headers: { cookie: user.cookie },
    });
    expect(status.json()).toMatchObject({ enabled: true });

    const regen = await post("/me/security/2fa/recovery-codes/regenerate", user.cookie, {
      code: user.recoveryCodes[0],
    });
    expect(regen.statusCode).toBe(200);
    const fresh = (regen.json() as { recoveryCodes: string[] }).recoveryCodes;

    const disable = await post("/me/security/2fa/disable", user.cookie, { code: fresh[0] });
    expect(disable.statusCode).toBe(200);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt,
    ).toBeNull();
  });
});

describe("the policy an account is shown is one it can meet", () => {
  const policyOf = async (cookie: string) =>
    (
      (await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } })).json() as {
        profile: { twoFactor: { enabled: boolean; policy: string } };
      }
    ).profile.twoFactor;

  it("shows `required` as `off` to an account with no factor while enrolment is off", async () => {
    await prisma.setting.create({
      data: {
        key: "two_factor_policy",
        group: "security",
        label: "2FA policy",
        type: "TEXT",
        value: JSON.stringify({ CUSTOMER: "required" }),
      },
    });
    const without = await asUser(app);
    const withFactor = await enrolled();
    expect(await policyOf(without.cookie)).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "required",
    });

    // The toggle refuses this while an ADMIN role requires 2FA; a customer's
    // policy does not stop it, and a policy set afterwards reaches here too.
    await setFeature("two_factor", false);
    // It could not enrol if it tried: the prompt would be a dead end.
    expect(await policyOf(without.cookie)).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "off",
    });
    // An account that has a factor keeps its answer.
    expect(await policyOf(withFactor.cookie)).toEqual({
      enabled: true,
      hasPasskey: false,
      policy: "required",
    });
  });
});
