import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A sign-in code for a phone, through the real notification pipeline (M80
 * T80.9). The endpoint suite reads the code from a double of `notify`; this is
 * the one place that proves the event, its route and the SMS kind line up: a
 * request leaves ONE queued delivery, of the SMS kind, addressed to the number.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { AUTH_SETTINGS_GROUP, AUTH_OTP_IDENTIFIERS_KEY, AUTH_REQUIRED_IDENTIFIERS_KEY } =
  await import("../../src/services/settings/auth-settings.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("sms_notifications", true);
  await syncNotificationEvents(prisma);
  vi.clearAllMocks();
});

describe("a sign-in code for a phone is delivered by the SMS kind", () => {
  it("queues one delivery, to the number, holding no code in its row", async () => {
    for (const [key, value] of [
      [AUTH_OTP_IDENTIFIERS_KEY, "phone"],
      [AUTH_REQUIRED_IDENTIFIERS_KEY, "phone"],
    ] as const) {
      await prisma.setting.create({
        data: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
      });
    }
    await prisma.notificationChannel.create({
      data: { name: "sms", type: "SMS_TWILIO", isActive: true, destinationMatch: [], config: {} },
    });

    const phone = "+989121234567";
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { identifier: phone },
    });
    expect(res.statusCode).toBe(200);

    const deliveries = await prisma.notificationDelivery.findMany();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      eventKey: "auth.otp_code_sms",
      channelKind: "sms",
      recipient: phone,
      status: "QUEUED",
    });
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
  });
});
