import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Sent" is not "arrived" (M51 T51.4a, #342 AC3, AC6, AC7).
 *
 * The claim under test is not that a rate is computed. It is that **three
 * different situations stay three different answers**: a transport that cannot
 * report, one that reports and has not yet, and one that reported failure.
 * Before this milestone all three were the same row, which is how a number
 * disconnected six months ago looked exactly like one that received the
 * message.
 */
vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { deliveryHealthFor, DELIVERY_HEALTH_FLOOR } =
  await import("../../src/services/notifications/channel-health.service.js");

beforeEach(async () => {
  await resetDatabase();
});

/** A channel of the given type, and a delivery to hang attempts off. */
async function seedChannel(type: "SMS_TWILIO" | "EMAIL_SMTP") {
  const channel = await prisma.notificationChannel.create({
    data: { name: `${type} · test`, type, isActive: true, config: {} },
  });
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: type,
      channelKind: type === "SMS_TWILIO" ? "sms" : "email",
      audience: "USER",
      recipient: "someone@x.com",
      status: "SENT",
    },
  });
  return { channel, delivery };
}

/** `count` accepted attempts on this channel, all in one receipt state. */
async function acceptedAttempts(
  deliveryId: string,
  channelId: string,
  channelType: string,
  receiptState: string,
  count: number,
  from = 0,
) {
  for (let i = 0; i < count; i++) {
    await prisma.notificationAttempt.create({
      data: {
        deliveryId,
        routePosition: 0,
        attemptNumber: from + i + 1,
        channelId,
        channelType,
        outcome: "OK",
        receiptState,
      },
    });
  }
}

describe("delivery health reads receipts, not acceptance (#342 AC7)", () => {
  it("a channel with 100 accepted and 0 delivered is visibly DEGRADED", async () => {
    const { channel, delivery } = await seedChannel("SMS_TWILIO");
    await acceptedAttempts(delivery.id, channel.id, "SMS_TWILIO", "undelivered", 100);

    const health = await deliveryHealthFor(channel.id, "SMS_TWILIO");

    // The whole figure, not just the verdict: a failure here should say what
    // the provider actually reported, not that a boolean was false.
    expect(health).toMatchObject({
      reports: true,
      accepted: 100,
      delivered: 0,
      undelivered: 100,
      deliveryRate: 0,
      state: "degraded",
    });
  });

  it("the same channel delivering normally is HEALTHY", async () => {
    const { channel, delivery } = await seedChannel("SMS_TWILIO");
    await acceptedAttempts(delivery.id, channel.id, "SMS_TWILIO", "delivered", 95);
    await acceptedAttempts(delivery.id, channel.id, "SMS_TWILIO", "undelivered", 5, 95);

    const health = await deliveryHealthFor(channel.id, "SMS_TWILIO");

    // A handful of dead numbers in a hundred is normal traffic. An indicator
    // that goes red on normal traffic is one operators stop reading.
    expect(health.deliveryRate).toBeGreaterThan(DELIVERY_HEALTH_FLOOR);
    expect(health.state).toBe("healthy");
  });

  it("🔒 a provider that reports NOTHING never reads as sick (#342 AC5)", async () => {
    const { channel, delivery } = await seedChannel("EMAIL_SMTP");
    await acceptedAttempts(delivery.id, channel.id, "EMAIL_SMTP", "not_supported", 100);

    const health = await deliveryHealthFor(channel.id, "EMAIL_SMTP");

    // `deliveryRate: null` is the answer, and it is a different answer from 0.
    // This is the distinction #342 AC3 asks for, in the one place it can be
    // got wrong without anybody noticing: a channel doing its job perfectly.
    expect(health).toMatchObject({
      reports: false,
      accepted: 100,
      deliveryRate: null,
      state: "unreported",
    });
  });

  it("a reporting channel with nothing resolved yet is UNKNOWN, not degraded", async () => {
    const { channel, delivery } = await seedChannel("SMS_TWILIO");
    await acceptedAttempts(delivery.id, channel.id, "SMS_TWILIO", "pending", 10);

    const health = await deliveryHealthFor(channel.id, "SMS_TWILIO");

    // Waiting is not failing. Reporting `degraded` here would raise an alarm
    // every time a batch goes out, minutes before the callbacks arrive.
    expect(health).toMatchObject({ pending: 10, deliveryRate: null, state: "unknown" });
  });

  it("ignores attempts the provider REFUSED", async () => {
    const { channel, delivery } = await seedChannel("SMS_TWILIO");
    await acceptedAttempts(delivery.id, channel.id, "SMS_TWILIO", "delivered", 5);
    await prisma.notificationAttempt.create({
      data: {
        deliveryId: delivery.id,
        routePosition: 1,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: "SMS_TWILIO",
        outcome: "FAILED",
        failureClass: "terminal",
        receiptState: "not_supported",
      },
    });

    const health = await deliveryHealthFor(channel.id, "SMS_TWILIO");

    // A send the gateway refused has no receipt to wait for. Counting it as
    // "not delivered" is how a batch of bad addresses makes a working gateway
    // look like it never delivers — the mistake OUTAGE_FAILURE_CLASSES avoids
    // one level up.
    expect(health).toMatchObject({ accepted: 5, delivered: 5, state: "healthy" });
  });
});
