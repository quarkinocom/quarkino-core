import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Step-up by a code to the account's own phone: the proof of a customer
 * account with no password and no second step, which before this had none
 * (`security.step_up_nothing_to_prove`).
 *
 * `notify` is mocked: what is asserted is what was ASKED to be sent and to
 * which number, which is the code this file reads back.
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
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { hashOtpCode } = await import("../../../src/utils/crypto.js");
const { requireEnv } = await import("../../../src/config/load-env.js");
const { applyPendingPhoneChange, recordSuccessfulPhoneLogin, updateUserProfile } =
  await import("../../../src/repositories/user/user.repository.js");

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

let sequence = 0;
const freshPhone = () => `+98912${String(1_000_000 + ++sequence)}`;

const smsGateway = () =>
  prisma.notificationChannel.create({
    data: {
      name: `sms-${Math.random().toString(36).slice(2, 10)}`,
      type: "SMS_TWILIO",
      isActive: true,
      destinationMatch: [],
      config: {},
    },
  });

/** A customer who signed up by a code to their phone: no password, verified number. */
async function phoneCustomer() {
  const user = await asUser(app);
  const phone = freshPhone();
  await prisma.user.update({
    where: { id: user.id },
    data: { phone, phoneVerifiedAt: new Date(Date.now() - 1000) },
  });
  return { ...user, phone };
}

const send = (cookie: string) =>
  app.inject({ method: "POST", url: "/me/security/step-up/phone-code", headers: { cookie } });

const stepUp = (cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/me/security/step-up", headers: { cookie }, payload });

/** The code the last send asked `notify` to text, and where to. */
function lastSent(): { code: string; to: string; event: string } {
  const call = notifyMock.notify.mock.calls.at(-1);
  if (!call) throw new Error("nothing was sent");
  return {
    event: call[0] as string,
    code: (call[1] as { code: string }).code,
    to: (call[2] as { user: string }).user,
  };
}

describe("POST /me/security/step-up/phone-code — a code to the account's own phone", () => {
  it("sends a code to the verified login number, through the sign-in code's text", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    const res = await send(me.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ codeLength: 6, expiresInSeconds: 600 });
    expect(lastSent()).toMatchObject({ event: "auth.otp_code_sms", to: me.phone });
  });

  it("refuses an account with a password: it proves that instead", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await prisma.user.update({
      where: { id: me.id },
      data: { passwordHash: await hashPassword("a-perfectly-good-passphrase") },
    });
    expect(expectError(await send(me.cookie), 400).key).toBe("security.step_up_phone_not_offered");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("refuses an account with a second step", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await prisma.user.update({
      where: { id: me.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    expect(expectError(await send(me.cookie), 400).key).toBe("security.step_up_phone_not_offered");
  });

  it("refuses an account whose number is not verified, or that has none", async () => {
    await smsGateway();
    const none = await asUser(app);
    expect(expectError(await send(none.cookie), 400).key).toBe("security.step_up_nothing_to_prove");
    const unverified = await phoneCustomer();
    await prisma.user.update({ where: { id: unverified.id }, data: { phoneVerifiedAt: null } });
    expect(expectError(await send(unverified.cookie), 400).key).toBe(
      "security.step_up_nothing_to_prove",
    );
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("refuses an operator: a step-up also opens the back office's write wall", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await prisma.user.update({ where: { id: me.id }, data: { role: "ADMIN" } });
    expect(expectError(await send(me.cookie), 400).key).toBe("security.step_up_nothing_to_prove");
  });

  it("🔴 refuses a number that changed within the cooling-off window", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    // A real, tracked change of number, as a confirmed phone change writes it.
    const moved = freshPhone();
    await applyPendingPhoneChange(me.id, moved);
    expect(expectError(await send(me.cookie), 400).key).toBe(
      "security.step_up_phone_changed_recently",
    );
    expect(notifyMock.notify).not.toHaveBeenCalled();

    // Outside the window, counted from when the number was proved, it counts again.
    const dayAndAnHourAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await prisma.changeRecord.updateMany({
      where: { targetType: "user", targetId: me.id },
      data: { occurredAt: dayAndAnHourAgo },
    });
    await prisma.user.update({ where: { id: me.id }, data: { phoneVerifiedAt: dayAndAnHourAgo } });
    expect((await send(me.cookie)).statusCode).toBe(200);
    expect(lastSent().to).toBe(moved);
  });

  it("🔴 counts the window from when the number was proved, not from when it was changed", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    // Support sets a number two days ago; it stays unproved until a code to it
    // is typed back, which happens only now.
    const moved = freshPhone();
    await updateUserProfile(me.id, { phone: moved });
    await prisma.changeRecord.updateMany({
      where: { targetType: "user", targetId: me.id },
      data: { occurredAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });
    expect(expectError(await send(me.cookie), 400).key).toBe("security.step_up_nothing_to_prove");
    await recordSuccessfulPhoneLogin(me.id, false);

    expect(expectError(await send(me.cookie), 400).key).toBe(
      "security.step_up_phone_changed_recently",
    );
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("🔴 refuses a number that arrived recently with an older proof, as a merge moves one", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    // A tracked change of the number now, carrying a proof two days old: what
    // an account merge writes on the survivor.
    await applyPendingPhoneChange(me.id, freshPhone());
    await prisma.user.update({
      where: { id: me.id },
      data: { phoneVerifiedAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });
    expect(expectError(await send(me.cookie), 400).key).toBe(
      "security.step_up_phone_changed_recently",
    );
  });

  it("gives no cooldown to the number the account was made with", async () => {
    await smsGateway();
    // As a first sign-in by phone makes it: the number and its proof in the
    // one write that makes the account, and no email.
    const phone = freshPhone();
    const me = await asUser(app, { email: null, phone, phoneVerifiedAt: new Date() });
    expect((await send(me.cookie)).statusCode).toBe(200);
    expect(lastSent().to).toBe(phone);
  });

  it("refuses with 503 where text messages are switched off, and sends nothing", async () => {
    await smsGateway();
    await setFeature("sms_notifications", false);
    const me = await phoneCustomer();
    expect(expectError(await send(me.cookie), 503).key).toBe("security.step_up_phone_unavailable");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("refuses with 503 where no gateway reaches the number", async () => {
    const me = await phoneCustomer();
    expect(expectError(await send(me.cookie), 503).key).toBe("security.step_up_phone_unavailable");
  });

  it("sends at most three codes in fifteen minutes, then 429 with Retry-After", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    for (let i = 0; i < 3; i += 1) expect((await send(me.cookie)).statusCode).toBe(200);
    const fourth = await send(me.cookie);
    expect(expectError(fourth, 429).key).toBe("security.step_up_phone_code_too_often");
    expect(Number(fourth.headers["retry-after"])).toBeGreaterThan(0);
    expect(notifyMock.notify).toHaveBeenCalledTimes(3);
  });

  it("is 401 to nobody signed in", async () => {
    const res = await app.inject({ method: "POST", url: "/me/security/step-up/phone-code" });
    expect(res.statusCode).toBe(401);
  });
});

describe("POST /me/security/step-up — the phone code as the proof", () => {
  it("mints the step-up for the right code, once", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await send(me.cookie);
    const { code } = lastSent();

    const res = await stepUp(me.cookie, { phoneCode: code });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ steppedUp: true });
    expect(String(res.headers["set-cookie"])).toMatch(/step/i);

    // Spent: the same code does not prove anything twice.
    expect(expectError(await stepUp(me.cookie, { phoneCode: code }), 400).key).toBe(
      "security.step_up_phone_code_expired",
    );
  });

  it("asks for the code when none is sent, instead of saying there is nothing to prove", async () => {
    const me = await phoneCustomer();
    expect(expectError(await stepUp(me.cookie, {}), 400).key).toBe(
      "security.step_up_phone_code_required",
    );
  });

  it("🔴 counts wrong codes on the code itself, says what is left, and burns it at the last", async () => {
    // Three tries a code, below the lockout's five, so the burn is the code's own.
    await prisma.setting.upsert({
      where: { key: "auth_otp_max_attempts" },
      update: { value: 3 },
      create: { key: "auth_otp_max_attempts", group: "auth", label: "x", type: "NUMBER", value: 3 },
    });
    await smsGateway();
    const me = await phoneCustomer();
    await send(me.cookie);
    const { code } = lastSent();
    const wrong = code === "000000" ? "111111" : "000000";

    for (const left of [2, 1]) {
      const res = await stepUp(me.cookie, { phoneCode: wrong });
      expect(expectError(res, 400).key).toBe("security.step_up_phone_code_invalid");
      expect(res.json().error.details).toEqual({ attemptsLeft: left });
    }
    // The third wrong try burns it, and the right code no longer works.
    expect(expectError(await stepUp(me.cookie, { phoneCode: wrong }), 400).key).toBe(
      "security.step_up_phone_code_expired",
    );
    expect(expectError(await stepUp(me.cookie, { phoneCode: code }), 400).key).toBe(
      "security.step_up_phone_code_expired",
    );
    // Every wrong answer is in the login ledger, and none was the lockout's.
    const failures = await prisma.loginAttempt.findMany({
      where: { userId: me.id, success: false },
      select: { method: true, failureReason: true },
    });
    expect(failures.filter((row) => row.method === "otp")).toHaveLength(4);
    expect(failures.filter((row) => row.failureReason === "locked")).toHaveLength(0);
    // A new code is a new set of tries.
    await send(me.cookie);
    expect((await stepUp(me.cookie, { phoneCode: lastSent().code })).statusCode).toBe(200);
  });

  it("🔴 sends no code while the step-up is locked out, and says how long to wait", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await send(me.cookie);
    const wrong = lastSent().code === "000000" ? "111111" : "000000";
    // Five failures from this address: the lockout's threshold.
    for (let i = 0; i < 5; i += 1) await stepUp(me.cookie, { phoneCode: wrong });
    notifyMock.notify.mockClear();
    const res = await send(me.cookie);
    expect(expectError(res, 429).key).toBe("security.step_up_phone_code_too_often");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("🔴 a code sent before the number moved does not prove the new number", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await send(me.cookie);
    const { code } = lastSent();
    await applyPendingPhoneChange(me.id, freshPhone());
    expect(expectError(await stepUp(me.cookie, { phoneCode: code }), 400).key).toBe(
      "security.step_up_phone_changed_recently",
    );
  });

  it("🔴 a sign-in code is not a step-up code", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await send(me.cookie);
    const { code } = lastSent();
    // A code for the same number from the sign-in door, which is a separate store.
    const other = code === "123456" ? "654321" : "123456";
    await prisma.otpToken.create({
      data: {
        phone: me.phone,
        challengeId: `c-${sequence}`,
        codeHash: hashOtpCode(other, requireEnv("OTP_PEPPER")),
        codeLength: 6,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(expectError(await stepUp(me.cookie, { phoneCode: other }), 400).key).toBe(
      "security.step_up_phone_code_invalid",
    );
  });

  it("leaves an account with a password proving its password, whatever phoneCode says", async () => {
    await smsGateway();
    const me = await phoneCustomer();
    await prisma.user.update({
      where: { id: me.id },
      data: { passwordHash: await hashPassword("a-perfectly-good-passphrase") },
    });
    expect(expectError(await stepUp(me.cookie, { phoneCode: "123456" }), 400).key).toBe(
      "security.password_incorrect",
    );
  });
});
