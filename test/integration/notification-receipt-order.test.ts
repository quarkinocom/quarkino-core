import { beforeEach, describe, expect, it, vi } from "vitest";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { recordReceipt } = await import("../../src/services/notifications/receipts.service.js");

/** F-527: a delivery receipt older than the state already stored does not replace it. */

beforeEach(async () => {
  await resetDatabase();
});

async function seedAttempt() {
  const channel = await prisma.notificationChannel.create({
    data: { name: "Twilio · order", type: "SMS_TWILIO", isActive: true, config: {} },
  });
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "SMS_TWILIO",
      channelKind: "sms",
      channelId: channel.id,
      audience: "USER",
      recipient: "+15551234567",
      status: "SENT",
    },
  });
  return prisma.notificationAttempt.create({
    data: {
      deliveryId: delivery.id,
      routePosition: 0,
      attemptNumber: 1,
      channelId: channel.id,
      channelType: "SMS_TWILIO",
      outcome: "OK",
      receiptState: "pending",
    },
  });
}

describe("POST /webhooks/notifications/{providerKey} — F-527: receipts arrive out of order", () => {
  it("🔴 an older receipt arriving later does not replace the newer state", async () => {
    const attempt = await seedAttempt();
    const newer = new Date("2027-01-01T10:05:00Z");
    const older = new Date("2027-01-01T10:00:00Z");
    expect(
      await recordReceipt("SMS_TWILIO", {
        eventId: "e-2",
        attemptId: attempt.id,
        state: "delivered",
        at: newer,
      }),
    ).toBe("applied");
    await recordReceipt("SMS_TWILIO", {
      eventId: "e-1",
      attemptId: attempt.id,
      state: "undelivered",
      code: "30003",
      at: older,
    });
    const row = await prisma.notificationAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(row.receiptState).toBe("delivered");
    expect(row.receiptAt).toEqual(newer);
    // The late receipt is still recorded as resolved, not left parked.
    expect(
      await prisma.notificationReceipt.count({
        where: { attemptId: attempt.id, resolvedAt: null },
      }),
    ).toBe(0);
  });

  it("a newer receipt still replaces an older one", async () => {
    const attempt = await seedAttempt();
    await recordReceipt("SMS_TWILIO", {
      eventId: "e-1",
      attemptId: attempt.id,
      state: "undelivered",
      at: new Date("2027-01-01T10:00:00Z"),
    });
    await recordReceipt("SMS_TWILIO", {
      eventId: "e-2",
      attemptId: attempt.id,
      state: "delivered",
      at: new Date("2027-01-01T10:05:00Z"),
    });
    const row = await prisma.notificationAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    expect(row.receiptState).toBe("delivered");
  });
});
