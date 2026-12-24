import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Test phone numbers with a fixed sign-in code (`SMS_TEST_NUMBERS`), for a
 * staging instance: no text, the fixed code signs in, both steps audited, and
 * every other number is untouched. The production refusal is in
 * `src/config/sms-test-numbers.test.ts`.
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
const { expectError } = await import("../../helpers/contract.js");
const { AUTH_SETTINGS_GROUP, AUTH_OTP_IDENTIFIERS_KEY, AUTH_REQUIRED_IDENTIFIERS_KEY } =
  await import("../../../src/services/settings/auth-settings.js");

const TEST_NUMBER = "+15550100001";
const FIXED = "246810";
let app: FastifyInstance;
let sequence = 0;
const from = () => `10.31.${Math.floor(++sequence / 250)}.${sequence % 250}`;

beforeAll(async () => {
  process.env.SMS_TEST_NUMBERS = `${TEST_NUMBER}=${FIXED}`;
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  delete process.env.SMS_TEST_NUMBERS;
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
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
  vi.clearAllMocks();
});

const request = (identifier: string) =>
  app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier },
    remoteAddress: from(),
  });
const verify = (challengeId: string, code: string) =>
  app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { challengeId, code },
    remoteAddress: from(),
  });
const audits = () =>
  prisma.auditLog.findMany({
    where: { action: "auth.otp.test_number" },
    orderBy: { createdAt: "asc" },
  });

describe("POST /auth/otp/request — test phone numbers (SMS_TEST_NUMBERS)", () => {
  it("🔴 signs a listed number in by its fixed code, sends no text, and audits both steps", async () => {
    // No gateway at all: a test number needs none.
    const asked = await request(TEST_NUMBER);
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json()).toMatchObject({ channel: "sms", codeLength: FIXED.length });
    expect(notifyMock.notify).not.toHaveBeenCalled();

    const res = await verify(asked.json().challengeId, FIXED);
    expect(res.statusCode, res.body).toBe(200);
    const user = await prisma.user.findFirstOrThrow({ where: { phone: TEST_NUMBER } });

    const rows = await audits();
    expect(rows.map((r) => r.metadata)).toEqual([{ stage: "issued" }, { stage: "verified" }]);
    expect(rows[1]!.actorId).toBe(user.id);
    expect(JSON.stringify(rows)).not.toContain(FIXED);
  });

  it("keeps the real tries: a wrong code is refused like any other", async () => {
    const asked = await request(TEST_NUMBER);
    const wrong = "000000" === (FIXED as string) ? "111111" : "000000";
    expectError(await verify(asked.json().challengeId, wrong), 400);
  });

  it("🔴 leaves every other number alone: with no gateway, it is refused, and nothing is audited", async () => {
    const res = await request("+15550100002");
    expect(expectError(res, 503).key).toBe("auth.otp.channel_unavailable");
    expect(await audits()).toHaveLength(0);
  });

  it("🔴 a listed number's account steps up with the same fixed code, audited, and no text", async () => {
    const asked = await request(TEST_NUMBER);
    const signedIn = await verify(asked.json().challengeId, FIXED);
    const cookie = signedIn.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    notifyMock.notify.mockClear();

    const sent = await app.inject({
      method: "POST",
      url: "/me/security/step-up/phone-code",
      headers: { cookie },
      remoteAddress: from(),
    });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().codeLength).toBe(FIXED.length);
    expect(notifyMock.notify).not.toHaveBeenCalled();

    const stepped = await app.inject({
      method: "POST",
      url: "/me/security/step-up",
      headers: { cookie },
      payload: { phoneCode: FIXED },
      remoteAddress: from(),
    });
    expect(stepped.statusCode, stepped.body).toBe(200);
    expect((await audits()).map((row) => row.metadata)).toContainEqual({ stage: "step_up_issued" });
  });
});
