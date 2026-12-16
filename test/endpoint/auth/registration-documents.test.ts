import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A document required at registration, at every door that makes an account
 * (#1377).
 *
 * The rule, four times: a first sign-in that would create an account is
 * refused while a document required at registration is missing from its
 * `acceptedDocuments` or named at a version that is not current, with the
 * documents owed in `details.documents`, and no account is made; with them,
 * the account and its acceptances are made together. An existing account is
 * never refused at sign-in for a document, whichever door it comes through,
 * the second factor included. The outside-identity door is held in
 * `test/integration/identity-api.test.ts`, where its fixture module lives.
 *
 * Every case reads the rows back: a 200 is not an account, and a 422 is not
 * "nothing was written".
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
const googleMock = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../../src/lib/google/verify-id-token.js", () => googleMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { expectError } = await import("../../helpers/contract.js");
const { UnauthorizedError } = await import("../../../src/utils/app-error.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret, generateTotp } = await import("../../../src/lib/security/totp.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_METHODS_KEY,
  AUTH_OTP_IDENTIFIERS_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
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

let sequence = 0;
const freshEmail = () => `reg-${process.pid}-${++sequence}@example.com`;
const freshPhone = () => `+98912${String(2_000_000 + ++sequence)}`;
/** Each call from its own address: both OTP endpoints are rate-limited per IP. */
const from = () => `10.77.${Math.floor(++sequence / 250)}.${sequence % 250}`;
const DEVICE = "device-registration-1377";

/**
 * A document with `versions` published versions, each in force before the
 * next, so the last is current. Required at registration unless told not.
 */
async function document(key: string, versions = 1, atRegistration = true) {
  const now = Date.now();
  return prisma.termsDocument.create({
    data: {
      key,
      title: key,
      requiredAtRegistration: atRegistration,
      versions: {
        create: Array.from({ length: versions }, (_, i) => ({
          version: i + 1,
          bodies: { en: `${key} v${i + 1}` },
          publishedAt: new Date(now - (versions - i) * 60_000),
          effectiveAt: new Date(now - (versions - i) * 60_000),
        })),
      },
    },
  });
}

const accepted = (userId: string) =>
  prisma.termsAcceptance.findMany({
    where: { userId },
    orderBy: { document: { key: "asc" } },
    select: {
      document: { select: { key: true } },
      version: { select: { version: true } },
      ipAddress: true,
      deviceId: true,
    },
  });

// ── The code's door ──────────────────────────────────────────────────────────

const codeSends = () =>
  notifyMock.notify.mock.calls.filter((call) => String(call[0]).startsWith("auth.otp_code"));
const sentCode = () => String((codeSends().at(-1)![1] as { code: string }).code);

async function codeFor(identifier: string): Promise<{ challengeId: string; code: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier },
    remoteAddress: from(),
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return { challengeId: res.json().challengeId as string, code: sentCode() };
}

const verify = (payload: Record<string, unknown>, address = from()) =>
  app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload,
    remoteAddress: address,
    headers: { "x-device-id": DEVICE },
  });

describe("POST /auth/otp/verify — a first sign-in owes what registration requires (#1377)", () => {
  it("AC1/AC2: refuses a new account and names what is owed, then makes both with the same code", async () => {
    await document("terms");
    await document("privacy", 2);
    const email = freshEmail();
    const { challengeId, code } = await codeFor(email);

    const refused = await verify({ challengeId, code });
    const envelope = expectError(refused, 422, "VALIDATION_FAILED");
    expect(envelope.key).toBe("documents.acceptance_required_at_registration");
    expect(envelope.details).toMatchObject({
      documents: [
        { key: "privacy", version: 2 },
        { key: "terms", version: 1 },
      ],
      fieldKeys: { acceptedDocuments: "documents.acceptance_required_at_registration" },
    });
    expect(await prisma.user.count({ where: { email } })).toBe(0);

    // The refusal spent nothing: the code that was refused signs the person in.
    const address = from();
    const made = await verify(
      {
        challengeId,
        code,
        acceptedDocuments: [
          { key: "terms", version: 1 },
          { key: "privacy", version: 2 },
        ],
      },
      address,
    );
    expect(made.statusCode, made.body.slice(0, 240)).toBe(200);
    expect(made.json().isNewUser).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(await accepted(user.id)).toEqual([
      {
        document: { key: "privacy" },
        version: { version: 2 },
        ipAddress: address,
        deviceId: DEVICE,
      },
      { document: { key: "terms" }, version: { version: 1 }, ipAddress: address, deviceId: DEVICE },
    ]);
  });

  it("refuses a version that is no longer current, naming the current one", async () => {
    await document("terms", 2);
    const email = freshEmail();
    const { challengeId, code } = await codeFor(email);
    const res = await verify({
      challengeId,
      code,
      acceptedDocuments: [{ key: "terms", version: 1 }],
    });
    expect(expectError(res, 422, "VALIDATION_FAILED").details).toMatchObject({
      documents: [{ key: "terms", version: 2 }],
    });
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    expect(await prisma.termsAcceptance.count()).toBe(0);
  });

  it("writes an optional document named at its current version, and nothing for a name that matches nothing", async () => {
    await document("terms");
    await document("newsletter-terms", 1, false);
    const email = freshEmail();
    const { challengeId, code } = await codeFor(email);
    const res = await verify({
      challengeId,
      code,
      acceptedDocuments: [
        { key: "terms", version: 1 },
        { key: "newsletter-terms", version: 1 },
        { key: "no-such-document", version: 1 },
      ],
    });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect((await accepted(user.id)).map((row) => row.document.key)).toEqual([
      "newsletter-terms",
      "terms",
    ]);
  });

  it("asks nothing where no document is required at registration", async () => {
    await document("terms", 1, false);
    const email = freshEmail();
    const { challengeId, code } = await codeFor(email);
    const res = await verify({ challengeId, code });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(res.json().isNewUser).toBe(true);
  });

  it("AC3: never refuses an existing account, and writes nothing for it", async () => {
    const email = freshEmail();
    const user = await prisma.user.create({ data: { email, emailVerifiedAt: new Date() } });
    await document("terms");
    const { challengeId, code } = await codeFor(email);
    const res = await verify({ challengeId, code });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(res.json().isNewUser).toBe(false);
    // Named or not, an existing account is not given an acceptance at sign-in.
    expect(await accepted(user.id)).toEqual([]);
  });

  it("AC4: holds a first sign-in by phone to the same rule", async () => {
    await setFeature("sms_notifications", true);
    for (const [key, value] of [
      [AUTH_OTP_IDENTIFIERS_KEY, "email,phone"],
      [AUTH_REQUIRED_IDENTIFIERS_KEY, "phone"],
    ] as const) {
      await prisma.setting.upsert({
        where: { key },
        update: { value },
        create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
      });
    }
    await prisma.notificationChannel.create({
      data: { name: "sms-1377", type: "SMS_TWILIO", isActive: true, config: {} },
    });
    await document("terms");
    const phone = freshPhone();
    const { challengeId, code } = await codeFor(phone);

    const refused = await verify({ challengeId, code });
    expect(expectError(refused, 422, "VALIDATION_FAILED").details).toMatchObject({
      documents: [{ key: "terms", version: 1 }],
    });
    expect(await prisma.user.count({ where: { phone } })).toBe(0);

    const made = await verify({
      challengeId,
      code,
      acceptedDocuments: [{ key: "terms", version: 1 }],
    });
    expect(made.statusCode, made.body.slice(0, 240)).toBe(200);
    const user = await prisma.user.findFirstOrThrow({ where: { phone } });
    expect((await accepted(user.id)).map((row) => row.document.key)).toEqual(["terms"]);
  });

  it("AC4: never refuses an existing account at its second factor", async () => {
    const email = freshEmail();
    const secret = generateTotpSecret();
    await prisma.user.create({
      data: {
        email,
        emailVerifiedAt: new Date(),
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(secret),
      },
    });
    await document("terms");
    const { challengeId, code } = await codeFor(email);
    const first = await verify({ challengeId, code });
    expect(first.statusCode, first.body.slice(0, 240)).toBe(200);
    const { challengeToken } = first.json() as { challengeToken: string };
    expect(challengeToken).toBeTruthy();

    const second = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      payload: { challengeToken, code: generateTotp(secret) },
      remoteAddress: from(),
    });
    expect(second.statusCode, second.body.slice(0, 240)).toBe(200);
  });
});

describe("POST /auth/otp/verify — the question comes after the code, never before (#1377)", () => {
  /** A code of the same length that is certainly not `right`. */
  const wrong = (right: string) =>
    (right === "0".repeat(right.length) ? "1" : "0").repeat(right.length);

  it("🔒 a wrong code answers alike for a new identifier and an existing one, and counts the attempt", async () => {
    // Were the documents asked before the code, a wrong code would answer 422
    // naming them for an address with no account and 400 for one with an
    // account: whether an address has an account, told to anybody, no code needed.
    await document("terms");
    const existing = freshEmail();
    await prisma.user.create({ data: { email: existing, emailVerifiedAt: new Date() } });
    const answers = [];
    for (const email of [freshEmail(), existing]) {
      const { challengeId, code } = await codeFor(email);
      const res = await verify({ challengeId, code: wrong(code) });
      const token = await prisma.otpToken.findUniqueOrThrow({ where: { challengeId } });
      answers.push({ status: res.statusCode, key: res.json().error.key, attempts: token.attempts });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ status: 400, key: "auth.otp.wrong_code", attempts: 1 });
  });
});

// ── The password's door ──────────────────────────────────────────────────────

describe("POST /auth/password — an existing account's door (#1377)", () => {
  it("AC3/AC4: never refuses an account for a document required at registration", async () => {
    const email = freshEmail();
    await prisma.user.create({
      data: {
        email,
        emailVerifiedAt: new Date(),
        passwordHash: await hashPassword("a long enough password 1377"),
      },
    });
    await document("terms");
    await prisma.setting.upsert({
      where: { key: AUTH_METHODS_KEY },
      update: { value: "otp,password" },
      create: {
        key: AUTH_METHODS_KEY,
        group: AUTH_SETTINGS_GROUP,
        label: AUTH_METHODS_KEY,
        type: "TEXT",
        value: "otp,password",
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: email, password: "a long enough password 1377" },
      remoteAddress: from(),
    });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
  });
});

// ── Google's door ────────────────────────────────────────────────────────────

describe("POST /auth/google — a first sign-in owes what registration requires (#1377)", () => {
  const google = (payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/auth/google",
      payload: { idToken: "a-google-id-token", ...payload },
      remoteAddress: from(),
      headers: { "x-device-id": DEVICE },
    });
  const asGoogle = (email: string) =>
    googleMock.verifyGoogleIdToken.mockResolvedValue({
      sub: `google-${email}`,
      email,
      givenName: "Ada",
      familyName: "Lovelace",
    });

  it("AC1/AC2: refuses a new account and names what is owed, then makes both", async () => {
    await document("terms");
    const email = freshEmail();
    asGoogle(email);

    const refused = await google({});
    expect(expectError(refused, 422, "VALIDATION_FAILED").details).toMatchObject({
      documents: [{ key: "terms", version: 1 }],
    });
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    expect(await prisma.externalIdentity.count()).toBe(0);

    const made = await google({ acceptedDocuments: [{ key: "terms", version: 1 }] });
    expect(made.statusCode, made.body.slice(0, 240)).toBe(200);
    expect(made.json().isNewUser).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect((await accepted(user.id)).map((row) => [row.document.key, row.deviceId])).toEqual([
      ["terms", DEVICE],
    ]);
  });

  it("🔒 a token Google refuses is the one 401, before any question about documents", async () => {
    await document("terms");
    googleMock.verifyGoogleIdToken.mockRejectedValue(
      new UnauthorizedError({ messageKey: "auth.invalid_or_expired_google_credential" }),
    );
    const res = await google({});
    expect(expectError(res, 401, "UNAUTHORIZED").key).toBe(
      "auth.invalid_or_expired_google_credential",
    );
    expect(await prisma.user.count()).toBe(0);
  });

  it("AC3: never refuses the account an address already names, and writes nothing for it", async () => {
    const email = freshEmail();
    const user = await prisma.user.create({ data: { email, emailVerifiedAt: new Date() } });
    await document("terms");
    asGoogle(email);
    const res = await google({});
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(res.json().isNewUser).toBe(false);
    expect(await accepted(user.id)).toEqual([]);
  });
});

// ── What a sign-in screen reads first ────────────────────────────────────────

describe("GET /auth/config — what a new account is asked to accept (#1377)", () => {
  it("lists each document required at registration that has a version in force, with it", async () => {
    await document("terms", 2);
    await document("privacy", 1, false);
    // Required, and nothing published: it asks nothing yet, so it is not listed.
    await prisma.termsDocument.create({
      data: { key: "draft-only", title: "Draft", requiredAtRegistration: true },
    });
    const res = await app.inject({ method: "GET", url: "/auth/config", remoteAddress: from() });
    expect(res.statusCode).toBe(200);
    expect(res.json().documentsAtRegistration).toEqual([
      { key: "terms", title: "terms", version: 2 },
    ]);
  });
});
