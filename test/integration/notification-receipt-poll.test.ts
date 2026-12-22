import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A gateway that reports delivery only when asked is asked (M80 T80.17).
 *
 * The provider's reading of its gateway's answers is its own suite
 * (`sms-ippanel.provider.test.ts`, over recorded answers). Here the provider's
 * `fetchReceipts` is a double, and what is under test is the engine: what it
 * asks about and when, what each answer does to the attempt, and what it leaves
 * alone. Nothing here reaches the network.
 */
vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  pollPendingReceipts,
  receiptPollDelayMs,
  RECEIPT_POLL_FIRST_DELAY_MS,
  RECEIPT_POLL_HORIZON_MS,
  RECEIPT_POLL_MAX_DELAY_MS,
} = await import("../../src/services/notifications/receipt-poll.service.js");
const { smsIppanelProvider } =
  await import("../../src/services/notifications/providers/sms-ippanel.provider.js");
const { deliveryHealthFor } =
  await import("../../src/services/notifications/channel-health.service.js");
import type {
  PolledReceipt,
  ReceiptPollTarget,
} from "../../src/services/notifications/providers/types.js";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let fetchReceipts: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await resetDatabase();
  fetchReceipts = vi.fn(async () => [] as PolledReceipt[]);
  vi.spyOn(smsIppanelProvider, "fetchReceipts").mockImplementation(fetchReceipts as never);
});
afterEach(() => vi.restoreAllMocks());

async function seedChannel(name = "ippanel") {
  return prisma.notificationChannel.create({
    data: { name, type: "SMS_IPPANEL", isActive: true, config: {} },
  });
}

let sequence = 0;
/** One accepted, polled attempt: due now unless told otherwise. */
async function pendingAttempt(
  channelId: string | null,
  over: {
    providerMessageId?: string | null;
    createdAt?: Date;
    nextCheckAt?: Date | null;
    checks?: number;
  } = {},
) {
  sequence++;
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "auth.otp_code_sms",
      channelType: "SMS_IPPANEL",
      channelKind: "sms",
      audience: "USER",
      recipient: "+989121234567",
      status: "SENT",
    },
  });
  return prisma.notificationAttempt.create({
    data: {
      deliveryId: delivery.id,
      routePosition: 0,
      attemptNumber: 1,
      channelId,
      channelType: "SMS_IPPANEL",
      outcome: "OK",
      units: 1,
      unitKind: "messages",
      costMinor: 2500,
      currencyCode: "IRR",
      receiptState: "pending",
      providerMessageId:
        over.providerMessageId === undefined ? `outbox-${sequence}` : over.providerMessageId,
      receiptNextCheckAt: over.nextCheckAt === undefined ? ago(1000) : over.nextCheckAt,
      receiptChecks: over.checks ?? 0,
      createdAt: over.createdAt ?? ago(60_000),
    },
  });
}

const reload = (id: string) => prisma.notificationAttempt.findUniqueOrThrow({ where: { id } });

/** Answer every target the double is asked about with one state. */
function answerAll(state: "delivered" | "undelivered", extra: Partial<PolledReceipt> = {}) {
  fetchReceipts.mockImplementation(async (_config: unknown, targets: ReceiptPollTarget[]) =>
    targets.map((target) => ({
      eventId: `${target.providerMessageId}:${state}`,
      attemptId: target.attemptId,
      state,
      ...extra,
    })),
  );
}

describe("the schedule a pending receipt is asked on", () => {
  it("starts at half a minute, doubles, and never exceeds an hour", () => {
    const delays = [0, 1, 2, 3, 7, 8, 30, 5000].map(receiptPollDelayMs);
    expect(delays).toEqual([
      30_000,
      60_000,
      120_000,
      240_000,
      RECEIPT_POLL_MAX_DELAY_MS,
      RECEIPT_POLL_MAX_DELAY_MS,
      RECEIPT_POLL_MAX_DELAY_MS,
      RECEIPT_POLL_MAX_DELAY_MS,
    ]);
    expect(delays[0]).toBe(RECEIPT_POLL_FIRST_DELAY_MS);
    // Asked about at these intervals for a day is a few dozen questions, not a tick's worth each.
    let elapsed = 0;
    let questions = 0;
    while (elapsed < RECEIPT_POLL_HORIZON_MS) elapsed += receiptPollDelayMs(questions++);
    expect(questions).toBeLessThan(40);
  });
});

describe("asking a polled gateway about what it accepted", () => {
  it("AC1: a delivered message reads delivered, and is not asked about again", async () => {
    const channel = await seedChannel();
    const attempt = await pendingAttempt(channel.id);
    answerAll("delivered");

    expect(await pollPendingReceipts(NOW)).toEqual({
      asked: 1,
      resolved: 1,
      unknown: 0,
      failedChannels: 0,
    });
    expect(fetchReceipts).toHaveBeenCalledWith(channel.config, [
      { attemptId: attempt.id, providerMessageId: attempt.providerMessageId },
    ]);
    expect(await reload(attempt.id)).toMatchObject({
      receiptState: "delivered",
      receiptNextCheckAt: null,
    });
    // The answer went through the receipt door: one stored, resolved row.
    expect(
      await prisma.notificationReceipt.findMany({ select: { eventId: true, resolvedAt: true } }),
    ).toEqual([{ eventId: `${attempt.providerMessageId}:delivered`, resolvedAt: NOW }]);

    await pollPendingReceipts(new Date(NOW.getTime() + 2 * RECEIPT_POLL_MAX_DELAY_MS));
    expect(fetchReceipts).toHaveBeenCalledTimes(1);
  });

  it("AC2: not delivered carries the gateway's code, and the channel's breaker is not touched", async () => {
    const channel = await seedChannel();
    const attempt = await pendingAttempt(channel.id);
    answerAll("undelivered", { code: "3" });

    await pollPendingReceipts(NOW);
    expect(await reload(attempt.id)).toMatchObject({
      receiptState: "undelivered",
      receiptCode: "3",
      // The SEND succeeded, and still reads so.
      outcome: "OK",
    });
    // A handset that was off says nothing about whether the gateway can be reached.
    expect(await prisma.notificationChannelHealth.count()).toBe(0);
  });

  it("🔴 F-549: a receipt the gateway was to send has the same horizon: past it, unknown; inside it, left alone", async () => {
    const channel = await seedChannel();
    // Awaited from the gateway: no next check, nobody asks.
    const silent = await pendingAttempt(channel.id, {
      nextCheckAt: null,
      createdAt: ago(RECEIPT_POLL_HORIZON_MS + 1),
    });
    const recent = await pendingAttempt(channel.id, { nextCheckAt: null });

    const report = await pollPendingReceipts(NOW);

    expect(report).toMatchObject({ asked: 0, unknown: 1 });
    expect(await reload(silent.id)).toMatchObject({ receiptState: "unknown", receiptAt: NOW });
    expect(await reload(recent.id)).toMatchObject({ receiptState: "pending" });
    // Nothing was asked of the gateway for either.
    expect(fetchReceipts).not.toHaveBeenCalled();
  });

  it("AC3: no answer by the horizon is unknown, and nothing is sent again", async () => {
    const channel = await seedChannel();
    const old = await pendingAttempt(channel.id, { createdAt: ago(RECEIPT_POLL_HORIZON_MS + 1) });
    const young = await pendingAttempt(channel.id, { checks: 2 });
    const deliveries = await prisma.notificationDelivery.count();

    expect(await pollPendingReceipts(NOW)).toMatchObject({ asked: 2, resolved: 0, unknown: 1 });
    // Asked one last time before being given up on.
    expect(fetchReceipts.mock.calls[0]![1]).toHaveLength(2);
    expect(await reload(old.id)).toMatchObject({
      receiptState: "unknown",
      receiptAt: NOW,
      receiptNextCheckAt: null,
      outcome: "OK",
    });
    // Still inside the horizon: asked again later, and later each time.
    expect(await reload(young.id)).toMatchObject({
      receiptState: "pending",
      receiptChecks: 3,
      receiptNextCheckAt: new Date(NOW.getTime() + receiptPollDelayMs(3)),
    });
    expect(await prisma.notificationDelivery.count()).toBe(deliveries);
    expect(await prisma.notificationAttempt.count()).toBe(2);
  });

  it("AC4: a gateway that cannot be asked changes nothing, and the next run asks again", async () => {
    const channel = await seedChannel();
    const attempt = await pendingAttempt(channel.id, { checks: 1 });
    const before = await reload(attempt.id);
    fetchReceipts.mockRejectedValueOnce(new Error("vendor words that must not be logged"));

    expect(await pollPendingReceipts(NOW)).toEqual({
      asked: 0,
      resolved: 0,
      unknown: 0,
      failedChannels: 1,
    });
    expect(await reload(attempt.id)).toEqual(before);
    expect(await prisma.notificationChannelHealth.count()).toBe(0);

    answerAll("delivered");
    await pollPendingReceipts(NOW);
    expect(fetchReceipts).toHaveBeenCalledTimes(2);
    expect((await reload(attempt.id)).receiptState).toBe("delivered");
  });

  it("AC4: one channel's outage does not stop another channel being asked", async () => {
    const down = await seedChannel("down");
    const up = await seedChannel("up");
    const stuck = await pendingAttempt(down.id);
    const fine = await pendingAttempt(up.id);
    fetchReceipts.mockImplementation(async (_config: unknown, targets: ReceiptPollTarget[]) => {
      if (targets[0]!.attemptId === stuck.id) throw new Error("down");
      return [{ eventId: "x:delivered", attemptId: fine.id, state: "delivered" as const }];
    });

    expect(await pollPendingReceipts(NOW)).toMatchObject({ resolved: 1, failedChannels: 1 });
    expect((await reload(stuck.id)).receiptState).toBe("pending");
    expect((await reload(fine.id)).receiptState).toBe("delivered");
  });

  it("AC6: the cost and parts the gateway reports replace the estimate on the ledger row", async () => {
    const channel = await seedChannel();
    const priced = await pendingAttempt(channel.id);
    answerAll("delivered", { actual: { units: 3, unitKind: "segments", costMinor: 5664 } });
    await pollPendingReceipts(NOW);
    expect(await reload(priced.id)).toMatchObject({
      units: 3,
      unitKind: "segments",
      costMinor: 5664,
      // The currency is the channel's, and a report does not change it.
      currencyCode: "IRR",
    });

    // And where the gateway states none, the estimate stays.
    const unpriced = await pendingAttempt(channel.id);
    answerAll("delivered");
    await pollPendingReceipts(NOW);
    expect(await reload(unpriced.id)).toMatchObject({
      units: 1,
      unitKind: "messages",
      costMinor: 2500,
    });
  });

  it("asks only about what is due, and never more than the provider's rate in one run", async () => {
    const channel = await seedChannel();
    const rate = smsIppanelProvider.receiptPoll!.messagesPerRun;
    const later = await pendingAttempt(channel.id, { nextCheckAt: new Date(NOW.getTime() + 1) });
    for (let i = 0; i < rate + 3; i++) {
      await pendingAttempt(channel.id, { nextCheckAt: ago(100_000 - i) });
    }

    expect(await pollPendingReceipts(NOW)).toMatchObject({ asked: rate });
    expect(fetchReceipts).toHaveBeenCalledTimes(1);
    const first = fetchReceipts.mock.calls[0]![1] as ReceiptPollTarget[];
    expect(first).toHaveLength(rate);
    expect(first.map((target) => target.attemptId)).not.toContain(later.id);

    // The rest were not pushed back: they are still due, and the next run takes them.
    expect(await pollPendingReceipts(NOW)).toMatchObject({ asked: 3 });
    const second = fetchReceipts.mock.calls[1]![1] as ReceiptPollTarget[];
    expect(second.filter((target) => first.some((t) => t.attemptId === target.attemptId))).toEqual(
      [],
    );
  });

  it("ignores an answer about a message it did not ask about", async () => {
    const channel = await seedChannel();
    const asked = await pendingAttempt(channel.id);
    const other = await pendingAttempt(channel.id, { nextCheckAt: new Date(NOW.getTime() + 1) });
    fetchReceipts.mockResolvedValueOnce([
      { eventId: "stray:delivered", attemptId: other.id, state: "delivered" },
    ]);

    expect(await pollPendingReceipts(NOW)).toMatchObject({ asked: 1, resolved: 0 });
    expect((await reload(other.id)).receiptState).toBe("pending");
    expect((await reload(asked.id)).receiptChecks).toBe(1);
    expect(await prisma.notificationReceipt.count()).toBe(0);
  });

  it("an attempt nobody can be asked about is unknown at once, not asked about for a day", async () => {
    const channel = await seedChannel();
    const orphan = await pendingAttempt(null);
    const noId = await pendingAttempt(channel.id, { providerMessageId: null });
    const wrongProvider = await prisma.notificationChannel.create({
      data: { name: "smtp", type: "EMAIL_SMTP", isActive: true, config: {} },
    });
    const moved = await pendingAttempt(wrongProvider.id);

    expect(await pollPendingReceipts(NOW)).toEqual({
      asked: 0,
      resolved: 0,
      unknown: 3,
      failedChannels: 0,
    });
    expect(fetchReceipts).not.toHaveBeenCalled();
    for (const attempt of [orphan, noId, moved]) {
      expect((await reload(attempt.id)).receiptState, attempt.id).toBe("unknown");
    }
  });

  it("leaves an attempt waiting for a CALLBACK alone, inside the horizon (F-549 ages it past it)", async () => {
    const channel = await seedChannel();
    // What a webhook provider's attempt looks like: pending, with no time to be asked at.
    const webhook = await pendingAttempt(channel.id, {
      nextCheckAt: null,
      createdAt: ago(RECEIPT_POLL_HORIZON_MS / 2),
    });
    expect(await pollPendingReceipts(NOW)).toEqual({
      asked: 0,
      resolved: 0,
      unknown: 0,
      failedChannels: 0,
    });
    expect((await reload(webhook.id)).receiptState).toBe("pending");
  });
});

describe("delivery health of a polled channel", () => {
  it("reports, and counts an unknown as accepted and on neither side of the rate", async () => {
    const channel = await seedChannel();
    const delivered = await pendingAttempt(channel.id, { createdAt: ago(1000) });
    const lost = await pendingAttempt(channel.id, { createdAt: ago(1000) });
    await prisma.notificationAttempt.update({
      where: { id: delivered.id },
      data: { receiptState: "delivered" },
    });
    await prisma.notificationAttempt.update({
      where: { id: lost.id },
      data: { receiptState: "unknown" },
    });

    expect(await deliveryHealthFor(channel.id, "SMS_IPPANEL", NOW)).toMatchObject({
      reports: true,
      accepted: 2,
      delivered: 1,
      undelivered: 0,
      pending: 0,
      deliveryRate: 1,
      state: "healthy",
    });
  });
});
