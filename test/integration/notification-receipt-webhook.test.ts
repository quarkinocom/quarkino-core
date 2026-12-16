import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";

/**
 * The delivery-receipt callback (M51 T51.4b, #342 AC2–AC5).
 *
 * Three properties carry this file and none of them is "the state is written":
 *
 *  1. **It is not an oracle.** A verified callback answers the same thing for a
 *     known attempt and an unknown one — asserted as a COMPARISON between two
 *     responses, not as two separate expectations that happen to agree. A later
 *     change adding a reason to one of them reopens the oracle and fails here.
 *  2. **A retry is not a second delivery.** The guard is a unique constraint and
 *     a caught violation, so the test races two inserts rather than calling
 *     twice in sequence — sequential calls pass on check-then-insert, which is
 *     the implementation this is meant to forbid.
 *  3. **A callback that arrives too early is parked, not lost.** Providers call
 *     back before the send transaction commits. The receipt lands with no
 *     attempt to apply it to, and the sweep places it later.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { recordReceipt, sweepUnresolvedReceipts, RECEIPT_PARK_WINDOW_MS } =
  await import("../../src/services/notifications/receipts.service.js");

const SECRET = "a-shared-secret-for-the-gateway";
const URL = "/webhooks/notifications/SMS_TWILIO";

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

/** An armed SMS channel — the secret lives on the channel, not in an env var. */
async function armedChannel() {
  return prisma.notificationChannel.create({
    data: {
      name: "Twilio · test",
      type: "SMS_TWILIO",
      isActive: true,
      config: {
        accountSid: `AC${"0".repeat(32)}`,
        authToken: encryptSecret("t"),
        fromNumber: "+15550000000",
        webhookSecret: encryptSecret(SECRET),
      },
    },
  });
}

/** An attempt a callback can name. */
async function seedAttempt(channelId: string) {
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "SMS_TWILIO",
      channelKind: "sms",
      channelId,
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
      channelId,
      channelType: "SMS_TWILIO",
      outcome: "OK",
      receiptState: "pending",
    },
  });
}

function twilioBody(over: Record<string, string> = {}) {
  return JSON.stringify({
    MessageSid: "SM00000000000000000000000000000001",
    MessageStatus: "delivered",
    attemptId: "missing",
    ...over,
  });
}

function sign(raw: string, secret = SECRET) {
  return createHmac("sha256", secret).update(raw).digest("hex");
}

function post(raw: string, signature = sign(raw), url = URL) {
  return app.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json", "x-signature": signature },
    payload: raw,
  });
}

describe("the receipt webhook verifies before it parses (#342 AC2)", () => {
  it("🔒 refuses a bad signature with no state change", async () => {
    const channel = await armedChannel();
    const attempt = await seedAttempt(channel.id);
    const raw = twilioBody({ attemptId: attempt.id });

    const res = await post(raw, sign(raw, "the-wrong-secret"));

    expect(res.statusCode).toBe(401);
    expect(await prisma.notificationReceipt.findMany()).toEqual([]);
    const after = await prisma.notificationAttempt.findUnique({ where: { id: attempt.id } });
    // Untouched: verification happens before anything reads or writes.
    expect(after?.receiptState).toBe("pending");
  });

  it("🔒 refuses a valid signature over MODIFIED content", async () => {
    await armedChannel();
    const raw = twilioBody();

    // The signature is over the raw bytes that were sent. A body that has been
    // through a parser and back out is a different body.
    const res = await post(`${raw} `, sign(raw));

    expect(res.statusCode).toBe(401);
    expect(await prisma.notificationReceipt.findMany()).toEqual([]);
  });

  it("distinguishes an unknown provider (404) from an unarmed one (503)", async () => {
    const unknown = await post(twilioBody(), sign(twilioBody()), "/webhooks/notifications/NOPE");
    expect(unknown.statusCode).toBe(404);

    // A provider that reports, with no channel carrying a secret: the surface
    // exists and is not armed, which an operator must be able to tell from a
    // signature that simply did not match.
    const unarmed = await post(twilioBody());
    expect(unarmed.statusCode).toBe(503);
  });
});

describe("the receipt webhook is not an oracle (#342 AC3)", () => {
  it("🔒 answers BYTE-IDENTICALLY for a known and an unknown attempt", async () => {
    const channel = await armedChannel();
    const attempt = await seedAttempt(channel.id);

    const known = twilioBody({
      attemptId: attempt.id,
      MessageSid: "SM00000000000000000000000000000010",
    });
    const unknown = twilioBody({
      attemptId: "an-attempt-that-does-not-exist",
      MessageSid: "SM00000000000000000000000000000011",
    });

    const a = await post(known);
    const b = await post(unknown);

    // A comparison, deliberately, not two expectations that happen to agree:
    // the way this decays is somebody adding a reason to one of the two, and
    // only a comparison notices that.
    expect({ status: b.statusCode, body: b.body, type: b.headers["content-type"] }).toEqual({
      status: a.statusCode,
      body: a.body,
      type: a.headers["content-type"],
    });
    expect(a.statusCode).toBe(202);

    // And both were stored — the parked one is the whole of AC5.
    const stored = await prisma.notificationReceipt.findMany({ orderBy: { eventId: "asc" } });
    expect(
      stored.map((r) => ({ attemptId: r.attemptId, resolved: r.resolvedAt !== null })),
    ).toEqual([
      { attemptId: attempt.id, resolved: true },
      { attemptId: "an-attempt-that-does-not-exist", resolved: false },
    ]);
  });

  it("🔒 answers the same for a payload it cannot read", async () => {
    await armedChannel();
    const readable = twilioBody({ attemptId: "x" });
    const nonsense = JSON.stringify({ something: "else" });

    const a = await post(readable);
    const b = await post(nonsense);

    expect({ status: b.statusCode, body: b.body }).toEqual({ status: a.statusCode, body: a.body });
  });
});

describe("a retried callback is not a second delivery (#342 AC4)", () => {
  /**
   * 🔒 The interleaving check-then-insert actually loses to — and the first
   * version of this test could not see it.
   *
   * `Promise.all([post(raw), post(raw)])` LOOKS like concurrency and is not:
   * two `app.inject` calls serialise, and a deliberate check-then-insert passed
   * that test three runs out of three. So this stages the interleaving by hand,
   * which is the only way to reach it deterministically:
   *
   *   1. an open transaction inserts the receipt and does NOT commit;
   *   2. `recordReceipt` runs for the same provider event id — its own INSERT
   *      blocks on the unique index rather than seeing a row;
   *   3. the transaction commits, the blocked insert fails P2002, and the
   *      caught violation is what makes it a duplicate.
   *
   * A check-then-insert reaches step 2 having seen NOTHING — the first row is
   * uncommitted and invisible to it — and then throws rather than answering
   * "duplicate". That is the whole difference, and it only exists here.
   */
  it("🔒 answers duplicate when its insert loses the race, not when a SELECT saw the row", async () => {
    const channel = await armedChannel();
    const attempt = await seedAttempt(channel.id);
    const eventId = "SM00000000000000000000000000000099";
    const receipt = { eventId, attemptId: attempt.id, state: "delivered" as const };

    let commit: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.notificationReceipt.create({
          data: {
            providerKey: "SMS_TWILIO",
            eventId,
            attemptId: attempt.id,
            state: "delivered",
            reportedAt: new Date(),
            expiresAt: new Date(Date.now() + RECEIPT_PARK_WINDOW_MS),
          },
        });
        await held;
      },
      { timeout: 15_000 },
    );

    // Let the holder's INSERT land before the contender starts, so the
    // contender is genuinely blocked rather than merely second.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const contender = recordReceipt("SMS_TWILIO", receipt);
    await new Promise((resolve) => setTimeout(resolve, 100));
    commit();
    await holder;

    await expect(contender).resolves.toBe("duplicate");
    expect(await prisma.notificationReceipt.count()).toBe(1);
  });

  it("answers duplicate for a plainly repeated callback too", async () => {
    const channel = await armedChannel();
    const attempt = await seedAttempt(channel.id);
    const raw = twilioBody({ attemptId: attempt.id });

    const a = await post(raw);
    const b = await post(raw);

    // The ordinary case, and the response is the same either way — a provider
    // must not be able to learn from a 202 whether we had seen this before.
    expect({ status: b.statusCode, body: b.body }).toEqual({ status: a.statusCode, body: a.body });
    expect(await prisma.notificationReceipt.count()).toBe(1);
  });
});

describe("a callback that arrived too early is parked, not lost (#342 AC5, D51.9)", () => {
  it("reaches the same state the in-order case reaches", async () => {
    const channel = await armedChannel();
    // The race, in the order providers actually produce it: the callback lands
    // while the send transaction that writes the attempt has not committed.
    const early = twilioBody({
      attemptId: "not-yet",
      MessageStatus: "undelivered",
      ErrorCode: "30003",
    });
    await post(early);
    expect(await prisma.notificationAttempt.count()).toBe(0);

    // Now the transaction commits, with the id the provider was told.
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
    await prisma.notificationAttempt.create({
      data: {
        id: "not-yet",
        deliveryId: delivery.id,
        routePosition: 0,
        attemptNumber: 1,
        channelId: channel.id,
        channelType: "SMS_TWILIO",
        outcome: "OK",
        receiptState: "pending",
      },
    });

    const swept = await sweepUnresolvedReceipts();

    expect(swept.applied).toBe(1);
    const after = await prisma.notificationAttempt.findUnique({ where: { id: "not-yet" } });
    // The same row the in-order path would have written: state, the provider's
    // own code, and the time the provider reported.
    expect({ state: after?.receiptState, code: after?.receiptCode }).toEqual({
      state: "undelivered",
      code: "30003",
    });
    expect(await prisma.notificationReceipt.count({ where: { resolvedAt: null } })).toBe(0);
  });

  it("leaves a receipt older than the park window alone, visible and terminal", async () => {
    await armedChannel();
    await post(twilioBody({ attemptId: "never-arrives" }));
    await prisma.notificationReceipt.updateMany({
      data: { expiresAt: new Date(Date.now() - RECEIPT_PARK_WINDOW_MS) },
    });

    const swept = await sweepUnresolvedReceipts();

    // Expired, not deleted. A receipt nobody could place after a day is a fact
    // about an integration, and deleting it takes that fact away from the
    // person trying to work out what is wrong.
    expect(swept).toMatchObject({ applied: 0, expired: 1 });
    expect(await prisma.notificationReceipt.count()).toBe(1);
    // And it is not retried forever — a later sweep does not pick it up either.
    expect((await sweepUnresolvedReceipts()).applied).toBe(0);
  });
});
