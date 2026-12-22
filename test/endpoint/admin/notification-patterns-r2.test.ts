import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { encryptSecret } from "../../../src/lib/crypto/secret-box.js";

/**
 * Round 2: F-537 (the last pattern of a pattern event), F-538 (a test send
 * carries the pattern and the form) and F-651 (a skipped test names the
 * transport of its kind). The gateway is never reached.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");

const EVENT = "auth.otp_code_sms";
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

const gateway = () =>
  prisma.notificationChannel.create({
    data: {
      name: `ippanel-${Math.random().toString(36).slice(2, 8)}`,
      type: "SMS_IPPANEL",
      isActive: true,
      destinationMatch: [],
      config: { apiKey: encryptSecret("a-key"), fromNumber: "+983000505" },
    },
  });
const bindRow = (channelId: string, locale = "en") =>
  prisma.notificationChannelPattern.create({
    data: {
      channelId,
      eventKey: EVENT,
      audience: "USER",
      locale,
      patternRef: "apv2ulg289",
      params: [{ param: "verification-code", variable: "code" }],
    },
  });

describe("DELETE /admin/notifications/channels/{id}/patterns/{patternId} — F-537", () => {
  it("🔴 F-537: the last binding of an event sent as a pattern is refused with 409", async () => {
    const admin = await asAdminWithCapability(app, ["notifications:manage"] as never);
    const channel = await gateway();
    const row = await bindRow(channel.id);
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/notifications/channels/${channel.id}/patterns/${row.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("notification.pattern_last_of_pattern_event");
    expect(await prisma.notificationChannelPattern.count()).toBe(1);
  });

  it("F-537: an event sent as text loses its last binding without a refusal", async () => {
    const admin = await asAdminWithCapability(app, ["notifications:manage"] as never);
    const channel = await gateway();
    const row = await bindRow(channel.id);
    await prisma.notificationEvent.update({ where: { key: EVENT }, data: { smsForm: "text" } });
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/notifications/channels/${channel.id}/patterns/${row.id}`,
      headers: { cookie: admin.cookie! },
    });
    expect(res.statusCode).toBe(204);
  });
});

describe("POST /admin/notifications/events/{key}/templates/{channelKind}/test-send — F-538, F-651", () => {
  const send = (cookie: string) =>
    app.inject({
      method: "POST",
      url: `/admin/notifications/events/${EVENT}/templates/sms/test-send`,
      headers: { cookie },
      payload: { audience: "USER", locale: "en" },
    });

  it("🔴 F-538: the test job carries the event's form and the bound pattern", async () => {
    const admin = await asAdminWithCapability(app, ["notifications:manage"] as never, {
      phone: "+989121234567",
      phoneVerifiedAt: new Date(),
    });
    const channel = await gateway();
    await bindRow(channel.id);
    const res = await send(admin.cookie!);
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("QUEUED");
    const job = queues.notificationDeliveryQueue.add.mock.calls[0]![1] as {
      patterns?: { form: string; byChannel: Record<string, { patternRef: string }> };
    };
    expect(job.patterns?.form).toBe("pattern");
    expect(job.patterns?.byChannel[channel.id]?.patternRef).toBe("apv2ulg289");
  });

  it("🔴 F-651: a skipped sms test records the sms transport, not EMAIL_SMTP", async () => {
    const admin = await asAdminWithCapability(app, ["notifications:manage"] as never, {
      phone: "+989121234567",
      phoneVerifiedAt: new Date(),
    });
    // No channel at all: the test is skipped.
    const res = await send(admin.cookie!);
    expect(res.json().status).toBe("SKIPPED");
    const row = await prisma.notificationDelivery.findFirstOrThrow({ where: { isTest: true } });
    expect(row.channelKind).toBe("sms");
    expect(row.channelType.startsWith("SMS_")).toBe(true);
  });
});
