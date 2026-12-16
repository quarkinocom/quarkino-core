import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — a customer's own password (M81 T81.14).
 * Scenarios: docs/endpoints/scenarios/account-security/PUT_me_security_password.md,
 * DELETE_me_security_password.md and GET_me_security.md.
 *
 * `POST /auth/password` has read a customer's identifier since M34 and no
 * customer could hold a password. What is asserted here is the write that
 * gives one, what it asks before it writes, what it ends and tells afterwards,
 * and the removal.
 *
 * Sessions are made by the real sign-in doors wherever the SESSION is the
 * subject (which one stays, which transport carries the proof): a hand-signed
 * access token names no session, so "every other session" would be every
 * session. `notify` is a double, as in the other sign-in suites: the code is
 * read from the call that would have sent it.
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
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { TOKEN_TRANSPORT, bearer } = await import("../../helpers/token-transport.js");
const { hashPassword, verifyPassword } = await import("../../../src/utils/password.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { writeCustomerPassword } =
  await import("../../../src/repositories/user/customer-password.repository.js");
const { accountApi } = await import("../../../src/modules/kernel/public/accounts.js");
const { COMMON_PASSWORDS } = await import("../../../src/services/auth/common-passwords.js");
const { DEFAULT_MAX_FAILURES } =
  await import("../../../src/services/settings/security-settings.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_IDENTIFIERS_KEY,
  AUTH_METHODS_KEY,
  AUTH_OTP_IDENTIFIERS_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
} = await import("../../../src/services/settings/auth-settings.js");

let app: FastifyInstance;

const OLD = "the-password-it-had-before";
const NEW = "a-perfectly-good-passphrase";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // Password sign-in is OFF by default. Everything but AC6 is about an
  // instance that offers it.
  await setAuth(AUTH_METHODS_KEY, "otp,google,password");
});

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}

/** An instance that signs people in by phone: codes go to phones, accounts need one. */
async function phoneInstance() {
  await setFeature("sms_notifications", true);
  await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "email,phone");
  await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
  await setAuth(AUTH_IDENTIFIERS_KEY, "email,phone");
  await prisma.notificationChannel.create({
    data: { name: "sms-own-password", type: "SMS_TWILIO", isActive: true, config: {} },
  });
}

let sequence = 0;
/** Each call from its own address, so no case is a test of somebody's limiter by accident. */
const from = () => `10.81.${Math.floor(++sequence / 250)}.${sequence % 250}`;
const freshPhone = () => `+98912${String(1_400_000 + ++sequence)}`;

/** What a signed-in client sends, in either transport. */
interface Session {
  userId: string;
  /** The session and nothing else. */
  headers: Record<string, string>;
  /** The session and the step-up proof its sign-in opened. */
  stepped: Record<string, string>;
}

type Transport = "cookie" | "token";
const TRANSPORTS: readonly Transport[] = ["cookie", "token"];

/** Read a sign-in's answer as a session, whichever way it was delivered. */
function sessionOf(
  res: Awaited<ReturnType<FastifyInstance["inject"]>>,
  transport: Transport,
): Session {
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const userId = String(res.json().user.id);
  if (transport === "token") {
    const body = res.json<{ accessToken: string; stepUpToken: string }>();
    const headers = bearer(body.accessToken);
    return { userId, headers, stepped: { ...headers, "x-step-up-token": body.stepUpToken } };
  }
  const cookie = (name: string) => res.cookies.find((c) => c.name === name)!.value;
  const headers = { cookie: `access_token=${cookie("access_token")}` };
  return {
    userId,
    headers,
    stepped: { cookie: `${headers.cookie}; step_up=${cookie("step_up")}` },
  };
}

const transportHeaders = (transport: Transport) => (transport === "token" ? TOKEN_TRANSPORT : {});

/** Sign in by a code sent to an email address or a phone number: the door a customer has. */
async function signInByCode(identifier: string, transport: Transport = "cookie"): Promise<Session> {
  const asked = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier },
    remoteAddress: from(),
  });
  expect(asked.statusCode, asked.body.slice(0, 200)).toBe(200);
  const send = notifyMock.notify.mock.calls
    .filter((call) => String(call[0]).startsWith("auth.otp_code"))
    .at(-1);
  const res = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    headers: transportHeaders(transport),
    payload: { challengeId: asked.json().challengeId, code: (send![1] as { code: string }).code },
    remoteAddress: from(),
  });
  return sessionOf(res, transport);
}

const signInByPassword = (identifier: string, password: string, transport: Transport = "cookie") =>
  app.inject({
    method: "POST",
    url: "/auth/password",
    headers: transportHeaders(transport),
    payload: { identifier, password },
    remoteAddress: from(),
  });

const put = (
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  remoteAddress = from(),
) => app.inject({ method: "PUT", url: "/me/security/password", headers, payload, remoteAddress });

const remove = (headers: Record<string, string>) =>
  app.inject({
    method: "DELETE",
    url: "/me/security/password",
    headers,
    remoteAddress: from(),
  });

const read = (headers: Record<string, string>) =>
  app.inject({ method: "GET", url: "/me/security/", headers });

const rowOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

/** A customer with a password already, and a hand-signed session with a step-up. */
async function customerWithPassword(overrides: Record<string, unknown> = {}) {
  const user = await asUser(app, { passwordHash: await hashPassword(OLD), ...overrides });
  const stepUp = await mintStepUpToken(app, user.id);
  return { ...user, stepped: `${user.cookie}; step_up=${stepUp.token}` };
}

/** A customer with none, and a hand-signed session with a step-up. */
async function customerWithout(overrides: Record<string, unknown> = {}) {
  const user = await asUser(app, overrides);
  const stepUp = await mintStepUpToken(app, user.id);
  return { ...user, stepped: `${user.cookie}; step_up=${stepUp.token}` };
}

const sends = (eventKey: string) =>
  notifyMock.notify.mock.calls.filter((call) => call[0] === eventKey);

const audits = (userId: string) =>
  prisma.auditLog.findMany({
    where: { targetId: userId, action: { startsWith: "account.password." } },
    orderBy: { createdAt: "asc" },
  });

describe("PUT /me/security/password — a customer sets a password, or replaces it", () => {
  for (const transport of TRANSPORTS) {
    it(`AC1 200 round-trip (${transport}) — an account made by a phone code sets a password with the step-up its sign-in opened, and signs in at POST /auth/password with its phone`, async () => {
      await phoneInstance();
      const phone = freshPhone();
      const session = await signInByCode(phone, transport);
      const before = await rowOf(session.userId);
      expect(before).toMatchObject({ email: null, phone, passwordHash: null });

      const res = await put(session.stepped, { newPassword: NEW });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ hasPassword: true, sessionsRevoked: 0 });
      expect(res.headers["cache-control"]).toContain("no-store");
      const row = await rowOf(session.userId);
      // A hash of it, never it; and when it was set, which expiry reads.
      expect(row.passwordHash).toMatch(/^\$argon2id\$/);
      expect(row.passwordHash).not.toContain(NEW);
      expect(await verifyPassword(row.passwordHash, NEW)).toBe(true);
      expect(row.passwordChangedAt).toBeInstanceOf(Date);
      expect((await read(session.headers)).json()).toEqual({ hasPassword: true });

      const signedIn = sessionOf(await signInByPassword(phone, NEW, transport), transport);
      expect(signedIn.userId).toBe(session.userId);
      // And the wrong one is still refused: the door did not simply open.
      expect((await signInByPassword(phone, `${NEW}x`)).statusCode).toBe(401);
    });
  }

  it("AC2 403 — no step-up and no current password is refused with the step-up's own key, and nothing is written", async () => {
    const user = await asUser(app);

    const res = await put({ cookie: user.cookie }, { newPassword: NEW });

    const envelope = expectError(res, 403, "STEP_UP_REQUIRED");
    expect(envelope.key).toBe("error.step_up_required");
    expect((await rowOf(user.id)).passwordHash).toBeNull();
    expect(await audits(user.id)).toHaveLength(0);
    expect(sends("account.password_changed")).toHaveLength(0);
  });

  it("AC2 403 🔴 ownership — another account's step-up, a made-up one and a `currentPassword` for an account that has none are no proof", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const theirs = await mintStepUpToken(app, other.id);

    const proofs: Record<string, string>[] = [
      { cookie: `${user.cookie}; step_up=${theirs.token}` },
      { cookie: `${user.cookie}; step_up=not-a-token` },
      { cookie: user.cookie, "x-step-up-token": theirs.token },
    ];
    for (const headers of proofs) {
      expectError(await put(headers, { newPassword: NEW }), 403, "STEP_UP_REQUIRED");
    }
    expectError(
      await put({ cookie: user.cookie }, { newPassword: NEW, currentPassword: NEW }),
      403,
      "STEP_UP_REQUIRED",
    );
    expect((await rowOf(user.id)).passwordHash).toBeNull();
    expect((await rowOf(other.id)).passwordHash).toBeNull();
  });

  it("AC3 401 — a wrong current password changes nothing and is a failed attempt in the sign-in ledger", async () => {
    const user = await customerWithPassword();
    const before = await rowOf(user.id);

    // WITH a live step-up: it does not stand in for the password being retired.
    const res = await put(
      { cookie: user.stepped },
      { newPassword: NEW, currentPassword: "not-it" },
    );

    const envelope = expectError(res, 401);
    expect(envelope.key).toBe("auth.current_password_incorrect");
    const row = await rowOf(user.id);
    expect(row.passwordHash).toBe(before.passwordHash);
    expect(row.passwordChangedAt).toEqual(before.passwordChangedAt);
    expect(await prisma.loginAttempt.findMany({ where: { userId: user.id } })).toMatchObject([
      { success: false, failureReason: "bad_password", method: "password", context: "customer" },
    ]);
    expect(await audits(user.id)).toHaveLength(0);
    expect(sends("account.password_changed")).toHaveLength(0);
  });

  it("AC3 401 🔴 — five wrong tries are limited as the sign-in door is: the right password is then refused from that address, and accepted from another", async () => {
    expect(DEFAULT_MAX_FAILURES).toBe(5);
    const user = await customerWithPassword();
    const address = from();

    for (let attempt = 0; attempt < DEFAULT_MAX_FAILURES; attempt += 1) {
      expectError(
        await put({ cookie: user.cookie }, { newPassword: NEW, currentPassword: "guess" }, address),
        401,
      );
    }
    // The control: one try fewer would not have locked. Asserted on the ledger.
    expect(
      await prisma.loginAttempt.count({
        where: { userId: user.id, failureReason: "bad_password" },
      }),
    ).toBe(DEFAULT_MAX_FAILURES);

    const locked = await put(
      { cookie: user.cookie },
      { newPassword: NEW, currentPassword: OLD },
      address,
    );
    // The same answer a wrong one gets: "locked" would say the guesses stopped counting.
    expect(expectError(locked, 401).key).toBe("auth.current_password_incorrect");
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, OLD)).toBe(true);
    expect(
      await prisma.loginAttempt.count({ where: { userId: user.id, failureReason: "locked" } }),
    ).toBe(1);
    // The door counts the same failures: the right password is refused there too, from there.
    const door = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: user.email, password: OLD },
      remoteAddress: address,
    });
    expect(door.statusCode).toBe(401);

    const elsewhere = await put(
      { cookie: user.cookie },
      { newPassword: NEW, currentPassword: OLD },
    );
    expect(elsewhere.statusCode, elsewhere.body).toBe(200);
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, NEW)).toBe(true);
  });

  it("AC3 422 — an account that has a password and sends no current one is told which field, and no attempt is counted against it", async () => {
    const user = await customerWithPassword();

    const res = await put({ cookie: user.stepped }, { newPassword: NEW });

    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(envelope.key).toBe("auth.current_password_required");
    // Which field, by name: the value is the sentence, in the reader's language.
    expect(Object.keys(envelope.details!.fields!)).toEqual(["currentPassword"]);
    expect(await prisma.loginAttempt.count({ where: { userId: user.id } })).toBe(0);
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, OLD)).toBe(true);
  });

  it("AC4 422 — a password the policy refuses is refused with the policy's key, one key per rule, and nothing is written", async () => {
    const breached = [...COMMON_PASSWORDS].find((password) => password.length >= 8)!;
    const user = await customerWithout();
    const holder = await customerWithPassword();

    const cases: [Record<string, string>, Record<string, unknown>, string][] = [
      [{ cookie: user.stepped }, { newPassword: "short" }, "auth.password_too_short"],
      [
        { cookie: user.stepped },
        { newPassword: breached },
        "auth.password_is_known_to_be_breached",
      ],
      [
        { cookie: holder.cookie },
        { newPassword: OLD, currentPassword: OLD },
        "auth.new_password_must_differ",
      ],
    ];
    for (const [headers, payload, key] of cases) {
      const envelope = expectError(await put(headers, payload), 422, "VALIDATION_FAILED");
      expect(envelope.key).toBe(key);
      expect(Object.keys(envelope.details!.fields!)).toEqual(["password"]);
    }

    expect((await rowOf(user.id)).passwordHash).toBeNull();
    expect(await verifyPassword((await rowOf(holder.id)).passwordHash, OLD)).toBe(true);
    expect(await audits(user.id)).toHaveLength(0);
    expect(sends("account.password_changed")).toHaveLength(0);
  });

  it("review Q5 422 — with a minimum of nine an eight-character password is refused auth.password_too_short and nothing is written; nine characters are accepted; a row holding four still refuses seven", async () => {
    await prisma.setting.create({
      data: {
        key: "auth_password_min_length",
        group: AUTH_SETTINGS_GROUP,
        label: "minimum",
        type: "NUMBER",
        value: 9,
      },
    });
    const user = await customerWithout();
    const eight = "kx7-qvzw";

    const refused = expectError(
      await put({ cookie: user.stepped }, { newPassword: eight }),
      422,
      "VALIDATION_FAILED",
    );
    expect(refused.key).toBe("auth.password_too_short");
    expect((await rowOf(user.id)).passwordHash).toBeNull();

    // The other direction: one character more, the same account, the same proof.
    const accepted = await put({ cookie: user.stepped }, { newPassword: `${eight}m` });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, `${eight}m`)).toBe(true);

    // 🔒 A row that holds less than eight lowers nothing.
    await prisma.setting.update({ where: { key: "auth_password_min_length" }, data: { value: 4 } });
    const other = await customerWithout();
    const short = expectError(
      await put({ cookie: other.stepped }, { newPassword: eight.slice(0, 7) }),
      422,
      "VALIDATION_FAILED",
    );
    expect(short.key).toBe("auth.password_too_short");
    expect((await rowOf(other.id)).passwordHash).toBeNull();
    expect((await put({ cookie: other.stepped }, { newPassword: eight })).statusCode).toBe(200);
  });

  for (const transport of TRANSPORTS) {
    it(`AC5 200 (${transport}) — a change ends every other session of the account and keeps this one; the account is told and the audit entry records that it changed`, async () => {
      const user = await asUser(app, { passwordHash: await hashPassword(OLD), firstName: "Mina" });
      const acting = sessionOf(await signInByPassword(user.email, OLD, transport), transport);
      const other = sessionOf(await signInByPassword(user.email, OLD), "cookie");
      const third = sessionOf(await signInByPassword(user.email, OLD, "token"), "token");
      const stranger = await signInByCode("somebody.else@example.com");
      for (const session of [acting, other, third]) {
        expect((await read(session.headers)).statusCode).toBe(200);
      }
      vi.clearAllMocks();

      const res = await put(acting.headers, { newPassword: NEW, currentPassword: OLD });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ hasPassword: true, sessionsRevoked: 2 });
      // At once, not at the access token's expiry: the row is what a request asks.
      expect((await read(other.headers)).statusCode).toBe(401);
      expect((await read(third.headers)).statusCode).toBe(401);
      expect((await read(acting.headers)).statusCode).toBe(200);
      expect((await read(stranger.headers)).statusCode).toBe(200);
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
        1,
      );
      expect(
        await prisma.refreshToken.count({ where: { userId: stranger.userId, revokedAt: null } }),
      ).toBe(1);
      // The old password is gone from the door and the new one opens it.
      expect((await signInByPassword(user.email, OLD)).statusCode).toBe(401);
      expect((await signInByPassword(user.email, NEW)).statusCode).toBe(200);

      const told = sends("account.password_changed");
      expect(told).toHaveLength(1);
      expect(told[0]![1]).toMatchObject({ firstName: "Mina", sessionsEnded: "2" });
      expect(told[0]![2]).toMatchObject({ user: user.email });

      const entries = await audits(user.id);
      expect(entries).toMatchObject([
        { action: "account.password.change", actorId: user.id, targetType: "user" },
      ]);
      expect(entries[0]!.metadata).toMatchObject({ sessionsRevoked: 2 });
      // 🔒 Neither password, nor either hash, in what was recorded or sent.
      const row = await rowOf(user.id);
      const written = JSON.stringify([entries, notifyMock.notify.mock.calls]);
      for (const secret of [OLD, NEW, row.passwordHash!, user.user.passwordHash!]) {
        expect(written).not.toContain(secret);
      }
      // And the person finds it in their own feed.
      const feed = await app.inject({
        method: "GET",
        url: "/me/security/activity",
        headers: acting.headers,
      });
      expect(JSON.stringify(feed.json())).toContain("Password changed");
    });
  }

  it("AC5 200 — a FIRST password is its own audit entry, and ends the other sessions too", async () => {
    const first = await signInByCode("first.password@example.com");
    const second = await signInByCode("first.password@example.com");

    const res = await put(first.stepped, { newPassword: NEW });

    expect(res.json()).toEqual({ hasPassword: true, sessionsRevoked: 1 });
    expect((await read(second.headers)).statusCode).toBe(401);
    expect((await read(first.headers)).statusCode).toBe(200);
    expect(await audits(first.userId)).toMatchObject([{ action: "account.password.set" }]);
  });

  it("AC6 404 — where `password` is not in `auth_methods` the write and the removal are not there, for an account that would otherwise pass", async () => {
    const user = await customerWithPassword();
    // The control: with the method on, this same request is a 200.
    expect(
      (await put({ cookie: user.stepped }, { newPassword: NEW, currentPassword: OLD })).statusCode,
    ).toBe(200);
    await setAuth(AUTH_METHODS_KEY, "otp,google");

    const written = await put({ cookie: user.stepped }, { newPassword: OLD, currentPassword: NEW });
    const removed = await remove({ cookie: user.stepped });

    expect(expectError(written, 404, "NOT_FOUND").key).toBe("auth.password_sign_in_is_not_offered");
    expect(expectError(removed, 404, "NOT_FOUND").key).toBe("auth.password_sign_in_is_not_offered");
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, NEW)).toBe(true);
    // Nobody signed in is 401 first: the 404 is not a way to read the setting.
    expectError(await put({}, { newPassword: NEW }), 401);
    expectError(await remove({}), 401);
    // The read is on every instance.
    expect((await read({ cookie: user.cookie })).json()).toEqual({ hasPassword: true });
  });

  it("AC7 403 🔴 — an operator's password is not changed or removed here, whatever proof the request carries", async () => {
    const admin = await asAdmin(app, [], { passwordHash: await hashPassword(OLD) });
    const stepUp = await mintStepUpToken(app, admin.id);
    const headers = { cookie: `${admin.cookie}; step_up=${stepUp.token}` };
    const before = await rowOf(admin.id);

    const written = await put(headers, { newPassword: NEW, currentPassword: OLD });
    const removed = await remove(headers);

    for (const res of [written, removed]) {
      expect(expectError(res, 403, "FORBIDDEN").key).toBe(
        "auth.operator_password_is_changed_in_the_panel",
      );
    }
    const row = await rowOf(admin.id);
    expect(row.passwordHash).toBe(before.passwordHash);
    expect(row.passwordChangedAt).toEqual(before.passwordChangedAt);
    expect(await prisma.loginAttempt.count({ where: { userId: admin.id } })).toBe(0);
    expect(await audits(admin.id)).toHaveLength(0);
  });

  it("400 validation — no new password, an empty one, one past the bound and an unknown field are refused by name", async () => {
    const user = await customerWithout();
    const headers = { cookie: user.stepped };

    expectValidationError(await put(headers, {}), "newPassword");
    expectValidationError(await put(headers, { newPassword: "" }), "newPassword");
    expectValidationError(await put(headers, { newPassword: "x".repeat(513) }), "newPassword");
    expectValidationError(await put(headers, { newPassword: NEW, currentPassword: "" }));
    expectValidationError(await put(headers, { newPassword: NEW, password: NEW }));
    expect((await rowOf(user.id)).passwordHash).toBeNull();
  });

  it("401 unauth — no credentials, and a garbage token", async () => {
    expectError(await put({}, { newPassword: NEW }), 401);
    expectError(await put({ cookie: "access_token=garbage" }, { newPassword: NEW }), 401);
    expectError(await put({ authorization: "Bearer garbage" }, { newPassword: NEW }), 401);
  });

  it("429 ratelimit — the eleventh attempt from one address in the window is refused before anything is compared", async () => {
    const user = await customerWithPassword();
    const address = from();
    // Unanswerable on purpose (no current password): the ceiling is the subject, not the lockout.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await put({ cookie: user.cookie }, { newPassword: NEW }, address)).statusCode).toBe(
        422,
      );
    }
    expectError(
      await put({ cookie: user.cookie }, { newPassword: NEW, currentPassword: OLD }, address),
      429,
    );
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, OLD)).toBe(true);
  });

  it("409 conflict — the write names the hash it read: one decided on a password that has since changed writes nothing", async () => {
    const user = await customerWithPassword();
    const read = (await rowOf(user.id)).passwordHash;
    const [first, second] = [await hashPassword("the-first-of-two"), await hashPassword(NEW)];

    expect(await writeCustomerPassword(user.id, read, first)).toBe(true);
    // The second writer proved the SAME old password, and lost.
    expect(await writeCustomerPassword(user.id, read, second)).toBe(false);
    expect((await rowOf(user.id)).passwordHash).toBe(first);

    // Nor does it write an operator's row, or one that is gone.
    const admin = await asAdmin(app);
    expect(await writeCustomerPassword(admin.id, null, second)).toBe(false);
    expect((await rowOf(admin.id)).passwordHash).toBeNull();
    const gone = await asUser(app, { deletedAt: new Date() });
    expect(await writeCustomerPassword(gone.id, null, second)).toBe(false);
  });

  it("T81.11 — an account that only an outside identity names may hold a password, and the door has no identifier to find it by", async () => {
    const user = await prisma.user.create({ data: { role: "CUSTOMER" } });
    await prisma.externalIdentity.create({
      data: { userId: user.id, provider: "messenger", subject: "42", verifiedAt: new Date() },
    });
    const stepUp = await mintStepUpToken(app, user.id);
    const headers = { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };

    // Its sign-in (a hand-off) opens no step-up, so by itself it cannot set one.
    expectError(await put(headers, { newPassword: NEW }), 403, "STEP_UP_REQUIRED");

    const res = await put(
      { cookie: `${headers.cookie}; step_up=${stepUp.token}` },
      { newPassword: NEW },
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(await verifyPassword((await rowOf(user.id)).passwordHash, NEW)).toBe(true);
    // Nobody is told: there is no address or number to tell.
    expect(sends("account.password_changed")[0]![2]).toMatchObject({ user: undefined });
    expect((await signInByPassword(user.id, NEW)).statusCode).toBe(401);
  });

  it("T81.12 — a merge destroys the absorbed account's password and gives the survivor none", async () => {
    const absorbed = await asUser(app, { passwordHash: await hashPassword(OLD) });
    const survivor = await asUser(app);
    const keeper = await asUser(app, { passwordHash: await hashPassword(NEW) });
    const absorbedToo = await asUser(app, { passwordHash: await hashPassword(OLD) });
    const actor = { kind: "admin", userId: "operator-1" } as const;

    await accountApi.absorb({
      fromUserId: absorbed.id,
      intoUserId: survivor.id,
      actor,
      reason: "one person",
    });
    await accountApi.absorb({
      fromUserId: absorbedToo.id,
      intoUserId: keeper.id,
      actor,
      reason: "one person",
    });

    expect((await rowOf(absorbed.id)).passwordHash).toBeNull();
    expect((await rowOf(survivor.id)).passwordHash).toBeNull();
    // A survivor that had its own keeps exactly its own.
    expect(await verifyPassword((await rowOf(keeper.id)).passwordHash, NEW)).toBe(true);
    expect(await verifyPassword((await rowOf(keeper.id)).passwordHash, OLD)).toBe(false);
    for (const email of [absorbed.email, survivor.email]) {
      expect((await signInByPassword(email, OLD)).statusCode).toBe(401);
    }
  });
});

describe("DELETE /me/security/password — back to sign-in codes only", () => {
  for (const transport of TRANSPORTS) {
    it(`200 round-trip (${transport}) — with a step-up the password and its history are removed, the door no longer opens, and a code still does`, async () => {
      const email = `remover-${transport}@example.com`;
      const user = await asUser(app, { email, passwordHash: await hashPassword(OLD) });
      await prisma.passwordHistory.create({
        data: { userId: user.id, hash: user.user.passwordHash! },
      });
      // A password sign-in opens the step-up the removal asks for.
      const session = sessionOf(await signInByPassword(email, OLD, transport), transport);
      const other = sessionOf(await signInByPassword(email, OLD), "cookie");

      const res = await remove(session.stepped);

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ hasPassword: false });
      const row = await rowOf(user.id);
      expect(row).toMatchObject({ passwordHash: null, passwordChangedAt: null });
      expect(await prisma.passwordHistory.count({ where: { userId: user.id } })).toBe(0);
      expect((await read(session.headers)).json()).toEqual({ hasPassword: false });
      expect((await signInByPassword(email, OLD)).statusCode).toBe(401);
      expect((await signInByCode(email)).userId).toBe(user.id);
      // Other sessions are not ended by a removal (the owner's answer, review Q4).
      expect((await read(other.headers)).statusCode).toBe(200);
      const entries = await audits(user.id);
      expect(entries).toMatchObject([{ action: "account.password.remove", actorId: user.id }]);
      expect(JSON.stringify(entries)).not.toContain(user.user.passwordHash!);
    });
  }

  it("review Q4 200 — the account is sent the security notice once, by account, and every session it had is still good; a refused removal and a second one send nothing", async () => {
    const email = "told.of.removal@example.com";
    const user = await asUser(app, {
      email,
      passwordHash: await hashPassword(OLD),
      firstName: "Mina",
    });
    const acting = sessionOf(await signInByPassword(email, OLD), "cookie");
    const secondSignIn = await signInByPassword(email, OLD);
    const second = sessionOf(secondSignIn, "cookie");
    const third = sessionOf(await signInByPassword(email, OLD, "token"), "token");
    const live = () => prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } });
    expect(await live()).toBe(3);
    vi.clearAllMocks();

    // Refused (no step-up): nothing is removed, so nobody is told anything.
    expectError(await remove(acting.headers), 403, "STEP_UP_REQUIRED");
    expect(sends("account.password_removed")).toHaveLength(0);

    const res = await remove(acting.stepped);

    expect(res.statusCode, res.body).toBe(200);
    expect((await rowOf(user.id)).passwordHash).toBeNull();
    const told = sends("account.password_removed");
    expect(told).toHaveLength(1);
    expect(told[0]![1]).toEqual({ firstName: "Mina", at: expect.any(String) });
    expect(told[0]![2]).toMatchObject({ accounts: user.id });
    expect(String(told[0]![2].dedupeKey)).toContain(user.id);
    // Not the notice of a change: that one says sessions were ended.
    expect(sends("account.password_changed")).toHaveLength(0);
    // 🔒 The hash is in nothing that was sent.
    expect(JSON.stringify(notifyMock.notify.mock.calls)).not.toContain(user.user.passwordHash!);

    // Every session of the account: the one that removed it and the two others.
    for (const session of [acting, second, third]) {
      expect((await read(session.headers)).statusCode).toBe(200);
    }
    expect(await live()).toBe(3);
    // And not only until its access token runs out: another session still refreshes.
    const refreshToken = secondSignIn.cookies.find((c) => c.name === "refresh_token")!.value;
    const refreshed = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${refreshToken}` },
    });
    expect(refreshed.statusCode, refreshed.body.slice(0, 200)).toBe(200);
    expect(await live()).toBe(3);

    // An account with no password: the idempotent answer, and no second notice.
    expect((await remove(acting.stepped)).json()).toEqual({ hasPassword: false });
    expect(sends("account.password_removed")).toHaveLength(1);
  });

  it("403 — without a recent re-authentication nothing is removed; another account's proof is none", async () => {
    const user = await customerWithPassword();
    const other = await customerWithPassword();

    expectError(await remove({ cookie: user.cookie }), 403, "STEP_UP_REQUIRED");
    const theirs = other.stepped.split("step_up=")[1]!;
    expectError(await remove({ cookie: `${user.cookie}; step_up=${theirs}` }), 403);

    expect(await verifyPassword((await rowOf(user.id)).passwordHash, OLD)).toBe(true);
    expect(await verifyPassword((await rowOf(other.id)).passwordHash, OLD)).toBe(true);
  });

  it("409 🔴 — refused where a code could not reach the account: no address a code goes to, a number on an instance that sends none to numbers, an instance with no codes", async () => {
    const identityOnly = await prisma.user.create({
      data: { role: "CUSTOMER", username: "only-a-name", passwordHash: await hashPassword(OLD) },
    });
    const identityStepUp = await mintStepUpToken(app, identityOnly.id);
    const phoneOnly = await customerWithPassword({ email: null, phone: freshPhone() });
    const withEmail = await customerWithPassword();

    const refusals = [
      await remove({
        cookie: `access_token=${app.jwt.sign({ userId: identityOnly.id })}; step_up=${identityStepUp.token}`,
      }),
      // Codes go to email addresses only, which is the default.
      await remove({ cookie: phoneOnly.stepped }),
    ];
    await setAuth(AUTH_METHODS_KEY, "password");
    refusals.push(await remove({ cookie: withEmail.stepped }));

    for (const res of refusals) {
      expect(expectError(res, 409, "CONFLICT").key).toBe("auth.password_is_the_only_way_in");
    }
    for (const id of [identityOnly.id, phoneOnly.id, withEmail.id]) {
      expect(await verifyPassword((await rowOf(id)).passwordHash, OLD)).toBe(true);
      expect(await audits(id)).toHaveLength(0);
    }

    // The same number where the instance does send codes to numbers: removed.
    await setAuth(AUTH_METHODS_KEY, "otp,password");
    await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "email,phone");
    expect((await remove({ cookie: phoneOnly.stepped })).statusCode).toBe(200);
    expect((await rowOf(phoneOnly.id)).passwordHash).toBeNull();
  });

  it("200 — an account with no password answers as after a removal, and nothing is recorded", async () => {
    const user = await customerWithout();

    const res = await remove({ cookie: user.stepped });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hasPassword: false });
    expect(await audits(user.id)).toHaveLength(0);
    expect((await rowOf(user.id)).passwordHash).toBeNull();
  });

  it("401 unauth — no credentials, and a garbage token", async () => {
    expectError(await remove({}), 401);
    expectError(await remove({ cookie: "access_token=garbage" }), 401);
  });
});

describe("GET /me/security/ — what the caller's account is protected by", () => {
  it("200 — `hasPassword` for an account with one and for an account with none, and nothing of the hash", async () => {
    const holder = await customerWithPassword();
    const without = await asUser(app);

    const yes = await read({ cookie: holder.cookie });
    const no = await read({ cookie: without.cookie });

    expect(yes.statusCode).toBe(200);
    expect(yes.json()).toEqual({ hasPassword: true });
    expect(no.json()).toEqual({ hasPassword: false });
    expect(yes.headers["cache-control"]).toContain("no-store");
    expectNoPii(yes.json());
    expect(yes.body).not.toContain("argon2");
  });

  it("200 — the same under token transport, and for an operator", async () => {
    const session = await signInByCode("reader@example.com", "token");
    const admin = await asAdmin(app, [], { passwordHash: await hashPassword(OLD) });

    expect((await read(session.headers)).json()).toEqual({ hasPassword: false });
    expect((await read({ cookie: admin.cookie })).json()).toEqual({ hasPassword: true });
  });

  it("401 unauth — no credentials, a garbage token, and an account that is gone", async () => {
    expectError(await read({}), 401);
    expectError(await read({ cookie: "access_token=garbage" }), 401);
    const user = await asUser(app);
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });
    expectError(await read({ cookie: user.cookie }), 401);
  });
});
