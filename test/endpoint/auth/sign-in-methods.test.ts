import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Identifiers and methods as configuration (M34 T34.4b).
 *
 * The rule for this task is written in the breakdown and is the reason it is
 * safe to attempt at all: the pre-existing auth suites must pass UNMODIFIED. A
 * test edited to accommodate the change is the signal to stop. None was.
 *
 * What is asserted here is the part that is genuinely new: a method turned off
 * is refused at its ENDPOINT rather than merely absent from the descriptor, an
 * identifier is read the same way on the way in and the way out, and the
 * customer password path is the admin one — same lockout, same blunting, same
 * second factor.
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
const { asUser } = await import("../../helpers/actors.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const { normalise, findUserByIdentifier } =
  await import("../../../src/services/auth/identifiers.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_IDENTIFIERS_KEY,
  AUTH_METHODS_KEY,
  AUTH_DEFAULT_CALLING_CODE_KEY,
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

const unique = () => Math.random().toString(36).slice(2, 10);

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}

const PASSWORD = "a-perfectly-good-passphrase";

/** An account that can sign in with a password, by whichever identifier. */
async function customerWithPassword(extra: { phone?: string; username?: string } = {}) {
  const user = await asUser(app);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(PASSWORD), ...extra },
  });
  return user;
}

/**
 * One sign-in attempt, from its own address.
 *
 * The endpoint is rate-limited per IP — correctly, it is a credential endpoint —
 * so a suite that shared one address would be testing the limiter rather than
 * the thing under test. A fresh address per call keeps each assertion about
 * what it says it is about.
 */
let addressCounter = 0;
const signIn = (identifier: string, password = PASSWORD) => {
  addressCounter += 1;
  return app.inject({
    method: "POST",
    url: "/auth/password",
    payload: { identifier, password },
    remoteAddress: `10.9.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`,
  });
};

describe("a method turned off is refused AT the endpoint (M34 T34.4b AC1)", () => {
  it("refuses password sign-in until the instance enables it", async () => {
    const customer = await customerWithPassword();

    // Off by default: giving every existing instance a second way into every
    // customer account on upgrade would be a security change in disguise.
    const before = await signIn(customer.email);
    expect(before.statusCode).toBe(403);

    await setAuth(AUTH_METHODS_KEY, "otp,google,password");
    const after = await signIn(customer.email);
    expect(after.statusCode).toBe(200);
  });

  it("refuses the one-time code endpoints when OTP is turned off", async () => {
    await setAuth(AUTH_METHODS_KEY, "google");

    const requested = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: `nobody-${unique()}@example.com` },
    });
    expect(requested.statusCode).toBe(403);

    // BOTH halves: a code issued while the method was on must not still be
    // spendable after it was turned off.
    const verified = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: `nobody-${unique()}@example.com`, code: "123456" },
    });
    expect(verified.statusCode).toBe(403);
  });

  it("refuses Google when the instance turned it off", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp");
    const res = await app.inject({
      method: "POST",
      url: "/auth/google",
      payload: { idToken: "whatever" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("falls back rather than locking everybody out of a misconfigured setting", async () => {
    // A setting nobody can parse must not be able to close the door.
    await setAuth(AUTH_METHODS_KEY, "nonsense,   ,rubbish");
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: `somebody-${unique()}@example.com` },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("an identifier is read the same way in and out (M34 T34.4b AC2)", () => {
  it("normalises a phone number's punctuation away", async () => {
    // One number, however a contacts app happened to show it.
    for (const written of ["+39 333 123 4567", "+39-333-1234567", "+393331234567"]) {
      expect(normalise("phone", written)).toBe("+393331234567");
    }
    expect(normalise("phone", "12345")).toBeNull(); // too short to be a number
  });

  it("normalises an email and a username to their stored form", async () => {
    expect(normalise("email", "  Sara@Example.COM ")).toBe("sara@example.com");
    expect(normalise("username", " Sara.Ahmadi ")).toBe("sara.ahmadi");
    expect(normalise("username", "aa")).toBeNull(); // too short
    expect(normalise("email", "not-an-email")).toBeNull();
  });

  it("signs in by PHONE, typed differently from how it was stored", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    const customer = await customerWithPassword({ phone: "+393331234567" });

    // Stored one way, typed another. The write path and the lookup path call
    // the same function, which is the whole of this AC.
    const res = await signIn("+39 333 123 4567");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { user: { id: string } }).user.id).toBe(customer.id);
  });

  it("lets one account hold two identifiers, both resolving to it (AC3)", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone,username");
    const customer = await customerWithPassword({
      phone: "+393339998877",
      username: "sara.ahmadi",
    });

    for (const typed of [customer.email, "+39 333 999 8877", "Sara.Ahmadi"]) {
      const res = await signIn(typed);
      expect(res.statusCode, typed).toBe(200);
      expect((res.json() as { user: { id: string } }).user.id).toBe(customer.id);
    }
  });

  it("leaves an account reachable by its OTHER identifiers when one is disabled (AC4)", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    const customer = await customerWithPassword({ phone: "+393337776655" });
    expect((await signIn("+393337776655")).statusCode).toBe(200);

    // The instance changes its mind. The row keeps its phone number — nothing
    // is destroyed — and the account stays reachable by email.
    await setAuth(AUTH_IDENTIFIERS_KEY, "email");

    expect((await signIn("+393337776655")).statusCode).toBe(401);
    expect((await signIn(customer.email)).statusCode).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: customer.id } });
    expect(row.phone).toBe("+393337776655");
  });

  it("signs in by a NATIONAL number when the account was stored in E.164 by a code", async () => {
    // A one-time code completes `0912…` with the calling code before the
    // account is made, so the account is under `+98912…`. The password box
    // must find it under what the person actually types.
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    await setAuth(AUTH_DEFAULT_CALLING_CODE_KEY, "98");
    const customer = await customerWithPassword({ phone: "+989121234567" });

    for (const typed of ["09121234567", "0912 123 4567", "۰۹۱۲۱۲۳۴۵۶۷", "٠٩١٢١٢٣٤٥٦٧"]) {
      const res = await signIn(typed);
      expect(res.statusCode, typed).toBe(200);
      expect((res.json() as { user: { id: string } }).user.id).toBe(customer.id);
    }
  });

  it("guesses no country: with no calling code a national number finds no E.164 account", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    await customerWithPassword({ phone: "+989121234568" });
    expect((await signIn("09121234568")).statusCode).toBe(401);
  });

  it("still finds an account stored under the national form as typed", async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
    await setAuth(AUTH_DEFAULT_CALLING_CODE_KEY, "98");
    const customer = await customerWithPassword({ phone: "09121234569" });
    const res = await signIn("۰۹۱۲ ۱۲۳ ۴۵۶۹");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { user: { id: string } }).user.id).toBe(customer.id);
  });

  it("does not resolve an identifier the instance has not enabled", async () => {
    const customer = await customerWithPassword({ username: "hidden.handle" });
    // Only email is on by default.
    expect(await findUserByIdentifier("hidden.handle", ["email"])).toBeNull();
    expect((await findUserByIdentifier(customer.email, ["email"]))?.user.id).toBe(customer.id);
  });
});

describe("the customer password path IS the admin one (M34 T34.4b AC5, AC6)", () => {
  beforeEach(async () => {
    await setAuth(AUTH_METHODS_KEY, "otp,google,password");
  });

  it("answers a wrong password and an unknown identifier identically", async () => {
    const customer = await customerWithPassword();

    const wrong = await signIn(customer.email, "not-the-password");
    const unknown = await signIn(`ghost-${unique()}@example.com`, "not-the-password");

    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    // Byte-identical: an account's existence must not be readable from the
    // refusal.
    expect(wrong.body).toBe(unknown.body);
  });

  it("records the attempt, so the LOG is precise where the answer is not", async () => {
    const customer = await customerWithPassword();
    await signIn(customer.email, "not-the-password");

    const attempt = await prisma.loginAttempt.findFirstOrThrow({
      where: { userId: customer.id },
    });
    expect(attempt.success).toBe(false);
    expect(attempt.failureReason).toBe("bad_password");
    expect(attempt.method).toBe("password");
    expect(attempt.context).toBe("customer");
  });

  it("composes the second factor on top, exactly as the code path does (AC6)", async () => {
    const customer = await customerWithPassword();
    await prisma.user.update({
      where: { id: customer.id },
      data: { twoFactorEnabledAt: new Date(), twoFactorSecret: "encrypted-secret" },
    });

    const res = await signIn(customer.email);
    const body = res.json() as { twoFactorRequired?: boolean; challengeToken?: string };

    // A method that skipped it would be a way around a policy the account
    // holder switched on.
    expect(body.twoFactorRequired).toBe(true);
    expect(body.challengeToken).toBeTruthy();
    // And no session was issued: step one is not a sign-in.
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("refuses a DEACTIVATED account with the same answer as a wrong password", async () => {
    const customer = await customerWithPassword();
    await prisma.user.update({ where: { id: customer.id }, data: { status: "DISABLED" } });

    const disabled = await signIn(customer.email);
    const wrong = await signIn(`ghost-${unique()}@example.com`, "nope");
    expect(disabled.statusCode).toBe(401);
    expect(disabled.body).toBe(wrong.body);
  });

  it("signs a live customer in and issues a real session", async () => {
    const customer = await customerWithPassword();
    const res = await signIn(customer.email);

    expect(res.statusCode).toBe(200);
    const cookies = res.headers["set-cookie"];
    expect(String(cookies)).toContain("access_token=");
    expect(String(cookies)).toContain("refresh_token=");
  });
});
