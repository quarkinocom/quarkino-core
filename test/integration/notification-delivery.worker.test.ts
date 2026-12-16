import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";

const sendMock = vi.fn(async (): Promise<Record<string, unknown> | undefined> => undefined);
// The plugin the worker drives. It declares the same four things every real one
// does since M41 T41.1b — its kind, its render contract, its limits and its
// send — so the fake exercises the contract rather than a subset of it.
const fakeProvider = {
  type: "EMAIL_SMTP",
  kind: "email",
  renderContract: "email",
  configFields: [],
  limits: { maxAttempts: 3, ratePerWindow: 600, windowSeconds: 60 },
  // M51 T51.4a: the fifth thing a plugin declares. Mutated per test rather than
  // stubbed twice, because the property under test is that the WORKER reads the
  // declaration — a second fake would let the worker ignore it and still pass.
  receipts: "none" as "none" | "webhook" | "poll",
  send: sendMock,
  verify: vi.fn(),
};
vi.mock("../../src/services/notifications/providers/registry.js", () => ({
  resolveProvider: () => fakeProvider,
  findProvider: () => fakeProvider,
  typesOfKind: () => ["EMAIL_SMTP"],
  kindForType: () => "email",
  registeredProviders: () => [fakeProvider],
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";

async function seedChannelAndDelivery(overrides: { channelActive?: boolean } = {}) {
  const channel = await prisma.notificationChannel.create({
    data: {
      name: "SMTP · default",
      type: "EMAIL_SMTP",
      isActive: overrides.channelActive ?? true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "x@y.co",
      },
    },
  });
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "EMAIL_SMTP",
      channelId: channel.id,
      audience: "USER",
      recipient: "vip@example.com",
      status: "QUEUED",
      dedupeKey: `k-${channel.id}`,
    },
  });
  return { channel, delivery };
}

function jobFor(
  data: NotificationDeliveryJobData,
  opts: { attemptsMade?: number; attempts?: number } = {},
): Job<NotificationDeliveryJobData> {
  return {
    data,
    attemptsMade: opts.attemptsMade ?? 0,
    opts: { attempts: opts.attempts ?? 3 },
  } as unknown as Job<NotificationDeliveryJobData>;
}

function jobData(deliveryId: string, channelId: string): NotificationDeliveryJobData {
  return {
    deliveryId,
    channelKind: "email",
    // The payload carries an ORDERED ROUTE since M41 T41.2a: a single-channel
    // route is a list of one and behaves exactly as the single channel did.
    route: [{ channelId, channelType: "EMAIL_SMTP" }],
    // Part of the payload since M27 T27.11 — the fixture was building a job the
    // producer never enqueues.
    locale: "en",
    to: "vip@example.com",
    rendered: {
      email: {
        shape: "email",
        to: "vip@example.com",
        subject: "s",
        html: "<p>h</p>",
        text: "h",
      },
    },
  };
}

describe("notification delivery worker (M10 T10.7)", () => {
  beforeEach(async () => {
    await resetDatabase();
    sendMock.mockClear();
    sendMock.mockResolvedValue(undefined);
    fakeProvider.receipts = "none";
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("sends via the provider and marks the delivery SENT", async () => {
    const { channel, delivery } = await seedChannelAndDelivery();
    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    expect(sendMock).toHaveBeenCalledOnce();
    const after = await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } });
    expect(after?.status).toBe("SENT");
    expect(after?.sentAt).not.toBeNull();
    expect(after?.attempts).toBe(1);
  });

  /**
   * M51 T51.4a (#342 AC1, AC6) — acceptance is not delivery, and the worker
   * records which of the two it just observed.
   *
   * A pair, and the pair is the point: one of these alone passes on a worker
   * that hardcodes either value.
   */
  it("leaves a REPORTING provider's attempt pending a receipt (#342 AC1)", async () => {
    fakeProvider.receipts = "webhook";
    const { channel, delivery } = await seedChannelAndDelivery();

    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    const attempts = await prisma.notificationAttempt.findMany({
      where: { deliveryId: delivery.id },
      select: { outcome: true, receiptState: true },
    });
    // OK and pending together: the provider took it, and nobody has said yet
    // whether it arrived.
    expect(attempts).toEqual([{ outcome: "OK", receiptState: "pending" }]);
  });

  it("a POLLED provider's attempt is pending, with the gateway's id and a first question (T80.17)", async () => {
    fakeProvider.receipts = "poll";
    sendMock.mockResolvedValue({
      units: 1,
      unitKind: "messages",
      costMinor: 2500,
      currencyCode: "IRR",
      providerMessageId: "1511240795",
    });
    const { channel, delivery } = await seedChannelAndDelivery();
    const before = Date.now();
    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    const [attempt] = await prisma.notificationAttempt.findMany({
      where: { deliveryId: delivery.id },
    });
    expect(attempt).toMatchObject({
      outcome: "OK",
      receiptState: "pending",
      providerMessageId: "1511240795",
      receiptChecks: 0,
    });
    // Not at once: the gateway has nothing final to say in the first seconds.
    expect(attempt!.receiptNextCheckAt!.getTime()).toBeGreaterThanOrEqual(before + 30_000);
  });

  it("a polled provider that gave no id has nothing to be asked about (T80.17)", async () => {
    fakeProvider.receipts = "poll";
    sendMock.mockResolvedValue({
      units: 1,
      unitKind: "messages",
      costMinor: 0,
      currencyCode: "IRR",
    });
    const { channel, delivery } = await seedChannelAndDelivery();
    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    const attempts = await prisma.notificationAttempt.findMany({
      where: { deliveryId: delivery.id },
      select: { receiptState: true, providerMessageId: true, receiptNextCheckAt: true },
    });
    // Pending here would be asked about for a day and then called unknown.
    expect(attempts).toEqual([
      { receiptState: "not_supported", providerMessageId: null, receiptNextCheckAt: null },
    ]);
  });

  it("marks a NON-reporting provider's attempt not_supported, not pending (#342 AC6)", async () => {
    const { channel, delivery } = await seedChannelAndDelivery();

    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    const attempts = await prisma.notificationAttempt.findMany({
      where: { deliveryId: delivery.id },
      select: { outcome: true, receiptState: true },
    });
    // `pending` here would leave every message this transport ever sends
    // waiting for a callback nobody is going to make — which reads as an
    // outage rather than as a transport that simply does not report.
    expect(attempts).toEqual([{ outcome: "OK", receiptState: "not_supported" }]);
  });

  it("rethrows on a non-final attempt (BullMQ retries) and only bumps attempts", async () => {
    const { channel, delivery } = await seedChannelAndDelivery();
    sendMock.mockRejectedValueOnce(new Error("smtp timeout"));

    await expect(
      processNotificationDelivery(
        jobFor(jobData(delivery.id, channel.id), { attemptsMade: 0, attempts: 3 }),
      ),
    ).rejects.toThrow(/smtp timeout/);

    const after = await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } });
    expect(after?.status).toBe("QUEUED"); // not terminal yet
    expect(after?.attempts).toBe(1);
  });

  it("marks FAILED (dead-letter) on the final exhausted attempt", async () => {
    const { channel, delivery } = await seedChannelAndDelivery();
    sendMock.mockRejectedValueOnce(new Error("host unreachable"));

    await expect(
      processNotificationDelivery(
        jobFor(jobData(delivery.id, channel.id), { attemptsMade: 2, attempts: 3 }),
      ),
    ).rejects.toThrow(/host unreachable/);

    const after = await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } });
    expect(after?.status).toBe("FAILED");
    expect(after?.error).toContain("host unreachable");
  });

  it("SKIPS (no send, no retry) when the channel is inactive at delivery time", async () => {
    const { channel, delivery } = await seedChannelAndDelivery({ channelActive: false });
    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));

    expect(sendMock).not.toHaveBeenCalled();
    const after = await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } });
    expect(after?.status).toBe("SKIPPED");
  });

  it("is a no-op when the delivery is already SENT (no double-send)", async () => {
    const { channel, delivery } = await seedChannelAndDelivery();
    await prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: { status: "SENT" },
    });
    await processNotificationDelivery(jobFor(jobData(delivery.id, channel.id)));
    expect(sendMock).not.toHaveBeenCalled();
  });
});
