import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A sign-in code for an email address or a phone number, by the instance's own
 * settings (M80 T80.9).
 *
 * Six digits, ten minutes, five tries and an email address were constants. What
 * is asserted here is each of them as a setting, the challenge a request now
 * answers with, the keys a challenge's failures have, and the account a first
 * sign-in by phone makes.
 *
 * `notify` is a double, as in the phone-change suite: the code is read from the
 * call that would have sent it, which is the only place it exists outside its
 * hash. One case at the end sends through the real pipeline.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdmin } = await import("../../helpers/actors.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_DEFAULT_CALLING_CODE_KEY,
  AUTH_OTP_CODE_LENGTH_KEY,
  AUTH_OTP_CODE_TTL_SECONDS_KEY,
  AUTH_OTP_IDENTIFIERS_KEY,
  AUTH_OTP_MAX_ATTEMPTS_KEY,
  AUTH_OTP_RESEND_AFTER_SECONDS_KEY,
  AUTH_REGISTRATION_OPEN_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
  otpPolicy,
} = await import("../../../src/services/settings/auth-settings.js");
const { readOtpIdentifier } = await import("../../../src/services/auth/otp.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("sms_notifications", true);
  vi.clearAllMocks();
});

async function setAuth(key: string, value: string | boolean, type = "TEXT") {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: type as "TEXT", value },
  });
}

/** An instance that signs people in by phone: codes go to phones, accounts need one. */
async function phoneInstance(extra: Record<string, string> = {}) {
  await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "email,phone");
  await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
  for (const [key, value] of Object.entries(extra)) await setAuth(key, value);
  await smsGateway();
}

const smsGateway = (destinationMatch: string[] = []) =>
  prisma.notificationChannel.create({
    data: {
      name: `sms-${Math.random().toString(36).slice(2, 8)}`,
      type: "SMS_TWILIO",
      isActive: true,
      destinationMatch,
      config: {},
    },
  });

let sequence = 0;
const freshPhone = () => `+98912${String(1_000_000 + ++sequence)}`;
const freshEmail = () => `person-${++sequence}@example.com`;

/**
 * Each call from its own address: both endpoints are rate-limited per IP —
 * correctly — and a suite sharing one address would be testing the limiter.
 */
const from = () => `10.7.${Math.floor(++sequence / 250)}.${sequence % 250}`;

const request = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/auth/otp/request", payload, remoteAddress: from() });

const verify = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/auth/otp/verify", payload, remoteAddress: from() });

const codeSends = () =>
  notifyMock.notify.mock.calls.filter((call) => String(call[0]).startsWith("auth.otp_code"));

/** The code of the LAST send, read from the call that would have delivered it. */
const sentCode = (): string => {
  const call = codeSends().at(-1);
  expect(call, "no code was sent at all").toBeDefined();
  return String((call![1] as { code: string }).code);
};

const keyOf = (res: { body: string }) => res.body;

/** A code that is certainly not `right`, of the same length. */
const wrong = (right: string) =>
  (right === "0".repeat(right.length) ? "1" : "0").repeat(right.length);

describe("POST /auth/otp/request — which identifiers take a code (AC1–AC3)", () => {
  it("by default sends a code to an email address and refuses a phone", async () => {
    const res = await request({ email: freshEmail() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      message: "Verification code sent.",
      channel: "email",
      codeLength: 6,
      validForSeconds: 600,
      resendAfterSeconds: 0,
    });
    expect(res.json().challengeId).toMatch(/^[\w-]{24,}$/);
    expect(codeSends()[0]![0]).toBe("auth.otp_code");

    const refused = await request({ identifier: freshPhone() });
    expect(refused.statusCode).toBe(422);
    expect(keyOf(refused)).toContain("auth.otp.identifier_not_allowed");
    expect(codeSends()).toHaveLength(1);
  });

  it("sends only to phones where the instance says so", async () => {
    await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "phone");
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    await smsGateway();

    const refused = await request({ identifier: freshEmail() });
    expect(refused.statusCode).toBe(422);
    expect(keyOf(refused)).toContain("auth.otp.identifier_not_allowed");

    const phone = freshPhone();
    const res = await request({ identifier: phone });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ channel: "sms", codeLength: 6 });
    // Its own event, addressed to the number: the SMS kind carries it.
    expect(codeSends()).toHaveLength(1);
    expect(codeSends()[0]![0]).toBe("auth.otp_code_sms");
    expect(codeSends()[0]![2]).toMatchObject({ user: phone });
  });

  it("sends each kind on its own channel where both are allowed", async () => {
    await phoneInstance({ [AUTH_REQUIRED_IDENTIFIERS_KEY]: "email,phone" });
    expect((await request({ identifier: freshEmail() })).json().channel).toBe("email");
    expect((await request({ identifier: freshPhone() })).json().channel).toBe("sms");
    expect(codeSends().map((call) => call[0])).toEqual(["auth.otp_code", "auth.otp_code_sms"]);
  });

  it("refuses what is neither an address nor a number, and both at once", async () => {
    await phoneInstance();
    const neither = await request({ identifier: "not an identifier" });
    expect(neither.statusCode).toBe(422);
    expect(keyOf(neither)).toContain("auth.otp.identifier_invalid");
    expect((await request({ identifier: freshPhone(), email: freshEmail() })).statusCode).toBe(400);
    expect((await request({})).statusCode).toBe(400);
  });

  it("refuses a phone with no gateway to carry the code, and stores nothing (AC11)", async () => {
    await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "phone");
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");

    const none = await request({ identifier: freshPhone() });
    expect(none.statusCode).toBe(503);
    expect(keyOf(none)).toContain("auth.otp.channel_unavailable");

    // A gateway that does not reach this prefix is no gateway for this number.
    await smsGateway(["+39"]);
    expect((await request({ identifier: freshPhone() })).statusCode).toBe(503);

    expect(await prisma.otpToken.count()).toBe(0);
    expect(codeSends()).toHaveLength(0);
  });
});

describe("POST /auth/otp/request — the code's own settings (AC4, AC7, AC12)", () => {
  it("issues a code of the configured length, and the challenge says so", async () => {
    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "5");
    const res = await request({ email: freshEmail() });
    expect(res.json().codeLength).toBe(5);
    expect(sentCode()).toMatch(/^\d{5}$/);
  });

  it("refuses a second request inside the wait, says how long is left, and sends nothing", async () => {
    await setAuth(AUTH_OTP_RESEND_AFTER_SECONDS_KEY, "60");
    const email = freshEmail();
    expect((await request({ email })).json().resendAfterSeconds).toBe(60);

    const again = await request({ email });
    expect(again.statusCode).toBe(429);
    expect(keyOf(again)).toContain("auth.otp.too_soon");
    const left = again.json().error.details.retryAfterSeconds;
    expect(left).toBeGreaterThan(50);
    expect(left).toBeLessThanOrEqual(60);
    expect(codeSends()).toHaveLength(1);

    // Once the wait is over, the next one is sent.
    await prisma.otpToken.updateMany({ data: { createdAt: new Date(Date.now() - 61_000) } });
    expect((await request({ email })).statusCode).toBe(200);
    expect(codeSends()).toHaveLength(2);
  });

  it("reads a value outside its bounds as what the instance did before", async () => {
    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "12");
    await setAuth(AUTH_OTP_CODE_TTL_SECONDS_KEY, "5");
    await setAuth(AUTH_OTP_MAX_ATTEMPTS_KEY, "1");
    await setAuth(AUTH_OTP_RESEND_AFTER_SECONDS_KEY, "7");
    expect(await otpPolicy()).toMatchObject({
      codeLength: 6,
      codeTtlSeconds: 600,
      maxAttempts: 5,
      resendAfterSeconds: 0,
    });
  });

  it("refuses to SAVE a value outside its bounds, and names the bound", async () => {
    const admin = await asAdmin(app);
    const headers = { cookie: admin.cookie };
    const created = await app.inject({
      method: "POST",
      url: "/admin/settings/",
      headers,
      payload: {
        key: AUTH_OTP_CODE_LENGTH_KEY,
        group: AUTH_SETTINGS_GROUP,
        label: "Sign-in code length",
        type: "NUMBER",
        value: 12,
      },
    });
    expect(created.statusCode).toBe(422);
    expect(created.body).toContain("settings.value_out_of_bounds");
    expect(created.body).toContain("from 4 to 8");

    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "6");
    const edited = await app.inject({
      method: "PATCH",
      url: `/admin/settings/${AUTH_OTP_CODE_LENGTH_KEY}`,
      headers,
      payload: { value: "3" },
    });
    expect(edited.statusCode).toBe(422);
    expect(edited.body).toContain("from 4 to 8");

    const accepted = await app.inject({
      method: "PATCH",
      url: `/admin/settings/${AUTH_OTP_CODE_LENGTH_KEY}`,
      headers,
      payload: { value: "5" },
    });
    expect(accepted.statusCode).toBe(200);
  });
});

describe("POST /auth/otp/request — it does not say who has an account (AC8)", () => {
  it("answers alike for a phone with an account and one without, and sends only to the first", async () => {
    await phoneInstance();
    await setAuth(AUTH_REGISTRATION_OPEN_KEY, false, "BOOLEAN");
    const known = freshPhone();
    await prisma.user.create({ data: { phone: known, phoneVerifiedAt: new Date() } });

    const withAccount = await request({ identifier: known });
    const without = await request({ identifier: freshPhone() });

    expect(without.statusCode).toBe(withAccount.statusCode);
    const shape = (res: typeof without) => ({ ...res.json(), challengeId: "<id>" });
    expect(shape(without)).toEqual(shape(withAccount));

    expect(codeSends()).toHaveLength(1);
    expect(codeSends()[0]![2]).toMatchObject({ user: known });
    // And the challenge nobody was sent a code for opens nothing.
    const guessed = await verify({ challengeId: without.json().challengeId, code: "000000" });
    expect(guessed.statusCode).toBe(400);
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("POST /auth/otp/verify — a challenge and its failures (AC4–AC6)", () => {
  it("signs in with the challenge and the code, once", async () => {
    const email = freshEmail();
    const { challengeId } = (await request({ email })).json();
    const code = sentCode();

    const res = await verify({ challengeId, code });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ isNewUser: true, user: { email } });

    const replay = await verify({ challengeId, code });
    expect(replay.statusCode).toBe(400);
    expect(keyOf(replay)).toContain("auth.otp.expired");
  });

  it("tells the email path nothing about tries left: its refusal stays one body", async () => {
    const email = freshEmail();
    await request({ email });
    const bad = await verify({ email, code: wrong(sentCode()) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details).toBeUndefined();
  });

  it("still takes the email and the code, as 1.0 did", async () => {
    const email = freshEmail();
    await request({ email });
    const res = await verify({ email, code: sentCode() });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe(email);
  });

  it("says a wrong code is wrong, and a code of the wrong length is not an attempt", async () => {
    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "5");
    const { challengeId } = (await request({ email: freshEmail() })).json();
    const code = sentCode();

    const sixDigits = await verify({ challengeId, code: `${code}0` });
    expect(sixDigits.statusCode).toBe(422);
    expect(keyOf(sixDigits)).toContain("auth.otp.code_length");

    const bad = await verify({ challengeId, code: wrong(code) });
    expect(bad.statusCode).toBe(400);
    expect(keyOf(bad)).toContain("auth.otp.wrong_code");

    expect((await prisma.otpToken.findFirstOrThrow({ where: { challengeId } })).attempts).toBe(1);
    expect((await verify({ challengeId, code })).statusCode).toBe(200);
  });

  it("keeps the length a challenge was issued with when the setting changes under it", async () => {
    const { challengeId } = (await request({ email: freshEmail() })).json();
    const code = sentCode();
    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "4");
    expect(code).toHaveLength(6);
    expect((await verify({ challengeId, code })).statusCode).toBe(200);
  });

  it("accepts a code just inside its lifetime and refuses it just outside", async () => {
    await setAuth(AUTH_OTP_CODE_TTL_SECONDS_KEY, "120");
    const first = (await request({ email: freshEmail() })).json();
    expect(first.validForSeconds).toBe(120);
    const firstCode = sentCode();
    const issued = await prisma.otpToken.findFirstOrThrow({
      where: { challengeId: first.challengeId },
    });
    expect(issued.expiresAt.getTime() - issued.createdAt.getTime()).toBeGreaterThan(119_000);
    expect(issued.expiresAt.getTime() - issued.createdAt.getTime()).toBeLessThan(121_000);

    // 121 seconds on: the row's clock is moved rather than the process's.
    await prisma.otpToken.update({
      where: { id: issued.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const late = await verify({ challengeId: first.challengeId, code: firstCode });
    expect(late.statusCode).toBe(400);
    expect(keyOf(late)).toContain("auth.otp.expired");

    // 119 seconds on: a second left.
    const second = (await request({ email: freshEmail() })).json();
    await prisma.otpToken.updateMany({
      where: { challengeId: second.challengeId },
      data: { expiresAt: new Date(Date.now() + 1_000) },
    });
    expect((await verify({ challengeId: second.challengeId, code: sentCode() })).statusCode).toBe(
      200,
    );
  });

  it("burns the challenge at the last wrong code: the right one no longer works", async () => {
    await setAuth(AUTH_OTP_MAX_ATTEMPTS_KEY, "3");
    const { challengeId } = (await request({ email: freshEmail() })).json();
    const code = sentCode();

    for (const attempt of [1, 2]) {
      const res = await verify({ challengeId, code: wrong(code) });
      expect(keyOf(res), `attempt ${attempt}`).toContain("auth.otp.wrong_code");
      // The tries this code has left, counted down to the last one.
      expect(res.json().error.details, `attempt ${attempt}`).toEqual({ attemptsLeft: 3 - attempt });
    }
    const last = await verify({ challengeId, code: wrong(code) });
    expect(last.statusCode).toBe(429);
    expect(keyOf(last)).toContain("auth.otp.too_many_attempts");

    const right = await verify({ challengeId, code });
    expect(right.statusCode).toBe(429);
    expect(keyOf(right)).toContain("auth.otp.too_many_attempts");
    expect(await prisma.user.count()).toBe(0);
  });
});

describe("POST /auth/otp/verify — an account by phone (AC9, AC10, AC14)", () => {
  it("makes an account with the phone verified and no email", async () => {
    await phoneInstance();
    const phone = freshPhone();
    const { challengeId } = (await request({ identifier: phone })).json();

    const res = await verify({ challengeId, code: sentCode() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ isNewUser: true, user: { email: null } });

    const row = await prisma.user.findUniqueOrThrow({ where: { phone } });
    expect(row.email).toBeNull();
    expect(row.phoneVerifiedAt).not.toBeNull();
    expect(row.emailVerifiedAt).toBeNull();
    // The code is spent, and the row says who spent it.
    expect(await prisma.otpToken.findFirstOrThrow({ where: { challengeId } })).toMatchObject({
      userId: row.id,
      phone,
      email: null,
      channel: "SMS",
    });
  });

  it("signs an existing account in by its phone, and does not vouch for its email", async () => {
    await phoneInstance();
    const phone = freshPhone();
    const account = await prisma.user.create({
      data: { phone, email: freshEmail(), emailVerifiedAt: null },
    });

    const { challengeId } = (await request({ identifier: phone })).json();
    const res = await verify({ challengeId, code: sentCode() });
    expect(res.json()).toMatchObject({ isNewUser: false });

    const row = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(row.phoneVerifiedAt).not.toBeNull();
    // The code went to the phone. It proved nothing about the address.
    expect(row.emailVerifiedAt).toBeNull();
  });

  it("makes no account where registration is closed", async () => {
    await phoneInstance();
    await setAuth(AUTH_REGISTRATION_OPEN_KEY, false, "BOOLEAN");
    const { challengeId } = (await request({ identifier: freshPhone() })).json();
    expect(codeSends()).toHaveLength(0);
    expect((await verify({ challengeId, code: "123456" })).statusCode).toBe(400);
    expect(await prisma.user.count()).toBe(0);
  });

  it("reads three ways of writing one number as that number, on an instance with a default country", async () => {
    await phoneInstance({ [AUTH_DEFAULT_CALLING_CODE_KEY]: "98" });
    await prisma.user.create({ data: { phone: "+989121234567", phoneVerifiedAt: new Date() } });

    for (const typed of ["+98 912 123 4567", "00989121234567", "0912 123 4567"]) {
      expect((await request({ identifier: typed })).statusCode, typed).toBe(200);
    }
    expect(codeSends().map((call) => (call[2] as { user: string }).user)).toEqual([
      "+989121234567",
      "+989121234567",
      "+989121234567",
    ]);
  });

  it("reads a number typed in Persian or Arabic digits as that number", async () => {
    await phoneInstance({ [AUTH_DEFAULT_CALLING_CODE_KEY]: "98" });
    await prisma.user.create({ data: { phone: "+989121234567", phoneVerifiedAt: new Date() } });

    // Typed on a Persian and on an Arabic keyboard.
    for (const typed of ["۰۹۱۲ ۱۲۳ ۴۵۶۷", "٠٩١٢١٢٣٤٥٦٧"]) {
      expect((await request({ identifier: typed })).statusCode, typed).toBe(200);
    }
    expect(codeSends().map((call) => (call[2] as { user: string }).user)).toEqual([
      "+989121234567",
      "+989121234567",
    ]);
  });

  it("takes a national number for nothing where the instance has no default country", () => {
    expect(readOtpIdentifier("0912 123 4567", null)).toBeNull();
    expect(readOtpIdentifier("0912 123 4567", "98")).toEqual({
      kind: "phone",
      value: "+989121234567",
    });
    expect(readOtpIdentifier("+44 7700 900123", "98")).toEqual({
      kind: "phone",
      value: "+447700900123",
    });
    expect(readOtpIdentifier("Vip@Example.com", "98")).toEqual({
      kind: "email",
      value: "vip@example.com",
    });
  });

  it("is followed by the second factor an email sign-in gets", async () => {
    await phoneInstance();
    const phone = freshPhone();
    await prisma.user.create({
      data: {
        phone,
        phoneVerifiedAt: new Date(),
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: "a-stored-secret",
      },
    });
    const { challengeId } = (await request({ identifier: phone })).json();
    const res = await verify({ challengeId, code: sentCode() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ twoFactorRequired: true });
    expect(res.json().challengeToken).toEqual(expect.any(String));
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});

describe("GET /auth/config — what a sign-in screen is told about the code", () => {
  it("names the identifiers a code goes to, the channels and the length", async () => {
    const before = (await app.inject({ method: "GET", url: "/auth/config" })).json();
    expect(before.methods.find((method: { key: string }) => method.key === "otp")).toMatchObject({
      channels: ["email"],
      identifiers: ["email"],
      codeLength: 6,
    });

    await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "phone");
    await setAuth(AUTH_OTP_CODE_LENGTH_KEY, "5");
    const after = (await app.inject({ method: "GET", url: "/auth/config" })).json();
    expect(after.methods.find((method: { key: string }) => method.key === "otp")).toMatchObject({
      channels: ["sms"],
      identifiers: ["phone"],
      codeLength: 5,
    });
  });
});

describe("POST /auth/otp/request — the code is in no answer and no log (AC13)", () => {
  it("answers and logs without it", async () => {
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk, ...rest) => {
      lines.push(String(chunk));
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    });
    try {
      const res = await request({ email: freshEmail() });
      const code = sentCode();
      expect(res.body).not.toContain(code);
      expect(lines.join("")).not.toContain(code);
    } finally {
      spy.mockRestore();
    }
  });
});
