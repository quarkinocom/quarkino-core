import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DelayedError, type Job } from "bullmq";
import type { NotificationDeliveryJobData } from "../../src/services/notifications/notify.js";

const sendMock = vi.fn(async (): Promise<Record<string, unknown> | undefined> => undefined);
const fakeProvider = {
  type: "EMAIL_SMTP",
  kind: "email",
  renderContract: "email",
  configFields: [],
  // Two a minute: the third send inside the window meets the cap.
  limits: { maxAttempts: 3, ratePerWindow: 2, windowSeconds: 60 },
  receipts: "none" as const,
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
const { ChannelSendError, MAX_RETRY_AFTER_MS } =
  await import("../../src/services/notifications/providers/types.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { channelRateKey, takeChannelSlot } =
  await import("../../src/services/notifications/channel-rate.js");
const { createRedisConnection } = await import("../../src/lib/queue/connection.js");

/**
 * A delivery that has to WAIT (M81 T81.17): its channel is at its rate, or
 * the vendor said when to come back.
 *
 * Until this task a wait was a failure: the job was thrown back to BullMQ,
 * each time spending one of its three attempts, and a message that met a full
 * window three times was left `QUEUED` with no job to send it. A worker now
 * puts the job back as delayed, under the lock BullMQ hands its processor,
 * which spends no attempt. A caller without a lock (a job run by hand) is
 * answered as before, so every older test of this function reads the same.
 *
 * The job here is a stand-in with the two things the worker touches,
 * `moveToDelayed` and its counters; that BullMQ's own `moveToDelayed` does
 * what it says is `broadcast-pacing.test.ts`, which runs a real worker.
 */

let n = 0;
async function seed(broadcast?: { status: "QUEUED" | "SKIPPED" }) {
  const channel = await prisma.notificationChannel.create({
    data: {
      name: `SMTP ${++n}`,
      type: "EMAIL_SMTP",
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "x@y.co",
      },
    },
  });
  const owner = broadcast
    ? await prisma.broadcast.create({
        data: {
          title: "A notice",
          channelId: channel.id,
          channelKind: "email",
          audienceKey: "all_users",
          content: { en: { subject: "s", text: "t" } },
          messageClass: "service",
          status: "SENDING",
          createdById: "operator",
        },
      })
    : null;
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: owner ? "broadcasts.service" : "order.confirmation",
      channelType: "EMAIL_SMTP",
      channelId: channel.id,
      audience: "USER",
      recipient: "vip@example.com",
      status: broadcast?.status ?? "QUEUED",
      dedupeKey: `k-${channel.id}`,
      ...(owner ? { broadcastId: owner.id } : {}),
    },
  });
  return { channel, delivery, broadcast: owner };
}

function job(deliveryId: string, channelId: string, broadcastId?: string) {
  const moveToDelayed = vi.fn(async (_at: number, _token?: string) => undefined);
  const data: NotificationDeliveryJobData = {
    deliveryId,
    channelKind: "email",
    route: [{ channelId, channelType: "EMAIL_SMTP" }],
    locale: "en",
    to: "vip@example.com",
    rendered: {
      email: { shape: "email", to: "vip@example.com", subject: "s", html: "<p>h</p>", text: "h" },
    },
    ...(broadcastId ? { broadcastId } : {}),
  };
  return {
    moveToDelayed,
    job: {
      data,
      attemptsMade: 0,
      opts: { attempts: 3 },
      moveToDelayed,
    } as unknown as Job<NotificationDeliveryJobData>,
  };
}

/**
 * Two sends through the channel, just now: its window is full. Each took its
 * slot as a send does (#1451), and wrote its attempt.
 */
async function fillWindow(channelId: string, deliveryId: string) {
  for (const attemptNumber of [1, 2]) {
    expect(await takeChannelSlot(channelId, fakeProvider.limits)).toBe(true);
    await prisma.notificationAttempt.create({
      data: {
        deliveryId,
        routePosition: 9,
        attemptNumber,
        channelId,
        channelType: "EMAIL_SMTP",
        outcome: "OK",
      },
    });
  }
}

const TOKEN = "lock-token";

describe("a delivery that has to wait", () => {
  beforeEach(async () => {
    await resetDatabase();
    sendMock.mockReset();
    sendMock.mockResolvedValue(undefined);
    fakeProvider.limits.ratePerWindow = 2;
  });
  afterAll(async () => resetDatabase());

  it("a channel at its rate puts the job back as delayed, for about a window, and spends nothing: no send, no attempt, still waiting", async () => {
    const { channel, delivery } = await seed();
    await fillWindow(channel.id, delivery.id);
    const held = job(delivery.id, channel.id);
    const before = Date.now();

    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toBeInstanceOf(DelayedError);

    expect(held.moveToDelayed).toHaveBeenCalledTimes(1);
    const [at, token] = held.moveToDelayed.mock.calls[0]!;
    expect(token).toBe(TOKEN);
    // Between half a window and a window and a half from now.
    expect(at).toBeGreaterThanOrEqual(before + 30_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 90_000);
    expect(sendMock).not.toHaveBeenCalled();
    expect(
      await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } }),
    ).toMatchObject({ status: "QUEUED", attempts: 0 });
    // The two that filled the window, and nothing for the one that waited.
    expect(await prisma.notificationAttempt.count({ where: { deliveryId: delivery.id } })).toBe(2);
  });

  it("with no lock to put it back under, a channel at its rate throws the job back as it always did", async () => {
    const { channel, delivery } = await seed();
    await fillWindow(channel.id, delivery.id);
    const held = job(delivery.id, channel.id);

    await expect(processNotificationDelivery(held.job)).rejects.toThrow(/at its window rate/);
    expect(held.moveToDelayed).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("a vendor that says when to come back is obeyed: the failed attempt is recorded, and the job is delayed that long without spending an attempt of its own", async () => {
    const { channel, delivery } = await seed();
    sendMock.mockRejectedValueOnce(
      new ChannelSendError("retry_here", "the gateway asked us to slow down", undefined, {
        retryAfterMs: 7_000,
      }),
    );
    const held = job(delivery.id, channel.id);
    const before = Date.now();

    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toBeInstanceOf(DelayedError);

    const [at, token] = held.moveToDelayed.mock.calls[0]!;
    expect(token).toBe(TOKEN);
    expect(at).toBeGreaterThanOrEqual(before + 7_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 7_000);
    expect(
      await prisma.notificationAttempt.findMany({
        where: { deliveryId: delivery.id },
        select: { outcome: true, failureClass: true, error: true },
      }),
    ).toEqual([
      { outcome: "FAILED", failureClass: "retry_here", error: "the gateway asked us to slow down" },
    ]);
    expect(
      await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } }),
    ).toMatchObject({ status: "QUEUED" });
  });

  it("a vendor that says wait for ever is ended by the channel's attempt cap, not obeyed again", async () => {
    const { channel, delivery } = await seed();
    // Room in the window: a failed send counts against the rate, and this is
    // about the attempt cap, not that one.
    fakeProvider.limits.ratePerWindow = 600;
    const slow = () =>
      new ChannelSendError("retry_here", "slow down", undefined, { retryAfterMs: 1_000 });
    sendMock.mockRejectedValue(slow());
    const held = job(delivery.id, channel.id);

    // The provider's cap is three attempts: two waits, and the third ends it.
    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toBeInstanceOf(DelayedError);
    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toBeInstanceOf(DelayedError);
    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toThrow("slow down");

    expect(held.moveToDelayed).toHaveBeenCalledTimes(2);
    expect(
      await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } }),
    ).toMatchObject({ status: "FAILED", failureClass: "retry_here" });
  });

  it("a channel that has had its attempts is moved past before a slot is taken: it spends none of its rate (#1451)", async () => {
    const { channel, delivery } = await seed();
    for (const attemptNumber of [1, 2, 3]) {
      await prisma.notificationAttempt.create({
        data: {
          deliveryId: delivery.id,
          routePosition: 0,
          attemptNumber,
          channelId: channel.id,
          channelType: "EMAIL_SMTP",
          outcome: "FAILED",
          failureClass: "retry_here",
        },
      });
    }
    const held = job(delivery.id, channel.id);
    await processNotificationDelivery(held.job, TOKEN).catch(() => undefined);

    expect(sendMock).not.toHaveBeenCalled();
    const redis = createRedisConnection();
    try {
      expect(await redis.zcard(channelRateKey(channel.id))).toBe(0);
    } finally {
      await redis.quit();
    }
  });

  it("a retry without a stated wait is thrown back, as before; and a stated wait is held to an hour and ignored unless positive", async () => {
    const { channel, delivery } = await seed();
    sendMock.mockRejectedValueOnce(new ChannelSendError("retry_here", "timeout"));
    const held = job(delivery.id, channel.id);
    await expect(processNotificationDelivery(held.job, TOKEN)).rejects.toThrow("timeout");
    expect(held.moveToDelayed).not.toHaveBeenCalled();

    const of = (retryAfterMs: number) =>
      new ChannelSendError("retry_here", "x", undefined, { retryAfterMs }).retryAfterMs;
    expect(of(1_500.2)).toBe(1_501);
    expect(of(24 * 3_600_000)).toBe(MAX_RETRY_AFTER_MS);
    expect(of(0)).toBeUndefined();
    expect(of(-5)).toBeUndefined();
    expect(of(Number.NaN)).toBeUndefined();
    expect(new ChannelSendError("terminal", "x").retryAfterMs).toBeUndefined();
  });

  it("a broadcast's delivery that a cancel closed is not sent by the job that was already on the queue", async () => {
    const { channel, delivery, broadcast } = await seed({ status: "SKIPPED" });
    const held = job(delivery.id, channel.id, broadcast!.id);

    await processNotificationDelivery(held.job, TOKEN);

    expect(sendMock).not.toHaveBeenCalled();
    expect(await prisma.notificationAttempt.count({ where: { deliveryId: delivery.id } })).toBe(0);
    expect(
      await prisma.notificationDelivery.findUnique({ where: { id: delivery.id } }),
    ).toMatchObject({ status: "SKIPPED" });
  });

  it("a broadcast's delivery that is waiting is sent, and the last of them to end finishes the broadcast", async () => {
    const { channel, delivery, broadcast } = await seed({ status: "QUEUED" });
    await prisma.broadcast.update({
      where: { id: broadcast!.id },
      data: { fannedOutAt: new Date() },
    });

    await processNotificationDelivery(job(delivery.id, channel.id, broadcast!.id).job, TOKEN);

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(await prisma.broadcast.findUnique({ where: { id: broadcast!.id } })).toMatchObject({
      status: "SENT",
    });
  });

  it("a broadcast whose pages are not all written is not finished by a delivery that ends", async () => {
    const { channel, delivery, broadcast } = await seed({ status: "QUEUED" });

    await processNotificationDelivery(job(delivery.id, channel.id, broadcast!.id).job, TOKEN);

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(await prisma.broadcast.findUnique({ where: { id: broadcast!.id } })).toMatchObject({
      status: "SENDING",
      finishedAt: null,
    });
  });
});
