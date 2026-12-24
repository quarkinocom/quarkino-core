import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
// What the operators are told, kept rather than sent.
const told = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<typeof import("../../src/services/notifications/notify.js")>()),
  notify: told.notify,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { composeFirstParty } = await import("../helpers/composition.js");
const { dispatchPending } = await import("../../src/services/events/dispatch.js");
const { OutboundRefusedError, safeFetch } = await import("../../src/lib/http/safe-fetch.js");
const { newSecret, verifyWebhook } = await import("../../src/services/webhooks/signing.js");
const {
  LONGEST_WAIT_MS,
  SEND_JOB,
  sendJobIdOf,
  sendWebhookDelivery,
  SUBSCRIPTION_DISABLED_EVENT,
  SWITCH_OFF_AFTER_MS,
  sweepOverdueWebhookDeliveries,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  writeWebhookDeliveries,
} = await import("../../src/services/webhooks/deliveries.js");

/**
 * Outbound webhook deliveries (#1246 T3): made in the dispatcher's
 * transaction, sent through `safeFetch`, and what each answered written on
 * its row. No request leaves the machine: the way out is a stub, except where
 * the boundary itself is the subject, and then it refuses before connecting.
 */

// The features and the handlers are the modules': installed once, as an app would.
await composeFirstParty();

const ORDER_PLACED = "commerce.order.placed";
/** The jitter's dice at the middle: every wait exactly the schedule's. */
const NO_JITTER = () => 0.5;
const URL_OK = "https://receiver.example/hooks";

type Fetch = typeof safeFetch;
interface Sent {
  url: string;
  body: string;
  headers: Record<string, string>;
  method: string | undefined;
}

/** A way out that answers `status` and keeps what it was asked. */
function receiver(status: number) {
  const sent: Sent[] = [];
  const fetch: Fetch = async (url, options = {}) => {
    sent.push({
      url,
      body: options.body ?? "",
      headers: options.headers ?? {},
      method: options.method,
    });
    return { url, status, redirects: 0, bytesRead: 0 };
  };
  return { fetch, sent };
}

async function subscribe(
  overrides: Partial<{ url: string; events: string[]; enabled: boolean }> = {},
) {
  const secret = newSecret();
  const row = await prisma.webhookSubscription.create({
    data: {
      url: overrides.url ?? URL_OK,
      events: overrides.events ?? [ORDER_PLACED],
      enabled: overrides.enabled ?? true,
      secret: secret.sealed,
      createdById: "operator-1",
    },
  });
  return { ...row, plaintext: secret.plaintext };
}

async function stated(id: string, eventKey = ORDER_PLACED) {
  return prisma.domainEventOutbox.create({
    data: {
      id,
      eventKey,
      payload: { orderId: `order-${id}`, organizationId: "org_root" },
      occurredAt: new Date("2026-10-14T10:00:00.000Z"),
    },
  });
}

const sends = () =>
  (queues.webhookQueue.add.mock.calls as [string, { deliveryId: string }, { jobId: string }][]).map(
    ([name, data, opts]) => ({ name, deliveryId: data.deliveryId, jobId: opts.jobId }),
  );

async function pending(overrides: Parameters<typeof subscribe>[0] = {}) {
  await setFeature("webhooks", true);
  const sub = await subscribe(overrides);
  const row = await prisma.webhookDelivery.create({
    data: {
      subscriptionId: sub.id,
      eventId: "evt-1",
      eventKey: ORDER_PLACED,
      payload: { orderId: "o1", organizationId: "org_root" },
      occurredAt: new Date("2026-10-14T10:00:00.000Z"),
    },
  });
  return { sub, row };
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  queues.webhookQueue.add.mockReset();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("an internal event is never sent (#182 C7)", () => {
  it("writes no delivery for it, even to a stored subscription that names it", async () => {
    await setFeature("webhooks", true);
    // Written past the subscription service, which refuses the key.
    await subscribe({ events: ["kernel.form.submitted", "engagement.form.submitted"] });
    const payload = { submissionId: "s1", formId: "f1", organizationId: "org_root" };
    const at = new Date("2026-10-14T10:00:00.000Z");
    await prisma.domainEventOutbox.createMany({
      data: [
        { id: "evt-kernel", eventKey: "kernel.form.submitted", payload, occurredAt: at },
        { id: "evt-public", eventKey: "engagement.form.submitted", payload, occurredAt: at },
      ],
    });

    await dispatchPending();

    const rows = await prisma.webhookDelivery.findMany();
    expect(rows.map((row) => row.eventKey)).toEqual(["engagement.form.submitted"]);
    expect(sends()).toHaveLength(1);
  });
});

describe("a delivery is made where the outbox is dispatched (W4)", () => {
  it("one row per enabled subscription to the event, with the payload copied, and its send after the commit", async () => {
    await setFeature("webhooks", true);
    const wanted = await subscribe();
    await subscribe({ events: ["content.entry.published"] });
    await subscribe({ enabled: false });
    await stated("evt-1");
    // What a worker taking the send at once would find: the row, committed.
    const seenBySend: unknown[] = [];
    queues.webhookQueue.add.mockImplementation(
      async (_name: string, data: { deliveryId: string }) => {
        seenBySend.push(
          await prisma.webhookDelivery.findUnique({ where: { id: data.deliveryId } }),
        );
      },
    );

    const report = await dispatchPending();

    expect(report.claimed).toBe(1);
    const rows = await prisma.webhookDelivery.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subscriptionId: wanted.id,
      eventId: "evt-1",
      eventKey: ORDER_PLACED,
      payload: { orderId: "order-evt-1", organizationId: "org_root" },
      occurredAt: new Date("2026-10-14T10:00:00.000Z"),
      status: "PENDING",
      attempts: 0,
    });
    expect(rows[0]!.nextAttemptAt).not.toBeNull();
    expect(sends()).toEqual([
      { name: SEND_JOB, deliveryId: rows[0]!.id, jobId: sendJobIdOf(rows[0]!.id) },
    ]);
    // Enqueued after the commit: the send found its row.
    expect(seenBySend).toEqual([expect.objectContaining({ id: rows[0]!.id })]);
    // The outbox row is stamped in the same transaction.
    const outbox = await prisma.domainEventOutbox.findUniqueOrThrow({ where: { id: "evt-1" } });
    expect(outbox.dispatchedAt).not.toBeNull();
  });

  it("makes nothing while the feature is off, which is its default", async () => {
    await subscribe();
    await stated("evt-1");
    await dispatchPending();
    expect(await prisma.webhookDelivery.count()).toBe(0);
    expect(sends()).toEqual([]);
  });

  it("a pass claimed again makes no second row for the same event and subscription", async () => {
    await setFeature("webhooks", true);
    await subscribe();
    const event = {
      id: "evt-1",
      event_key: ORDER_PLACED,
      payload: { orderId: "o1" },
      occurred_at: new Date(),
    };
    const first = await prisma.$transaction((tx) => writeWebhookDeliveries(tx, [event]));
    const again = await prisma.$transaction((tx) => writeWebhookDeliveries(tx, [event]));
    expect(first).toHaveLength(1);
    expect(again).toEqual([]);
    expect(await prisma.webhookDelivery.count()).toBe(1);
  });
});

describe("a delivery is sent, signed, and what it answered is kept (W1, W5)", () => {
  it("posts the envelope with the three headers, a receiver verifies it with the secret, and a 2xx is delivered", async () => {
    const { sub, row } = await pending();
    const { fetch, sent } = receiver(204);
    const now = new Date("2026-10-14T10:00:05.000Z");

    const result = await sendWebhookDelivery(row.id, { fetch, now });

    expect(result).toEqual({ outcome: "delivered", statusCode: 204 });
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request!.url).toBe(URL_OK);
    expect(request!.method).toBe("POST");
    expect(JSON.parse(request!.body)).toEqual({
      type: ORDER_PLACED,
      timestamp: "2026-10-14T10:00:00.000Z",
      data: { orderId: "o1", organizationId: "org_root" },
    });
    expect(request!.headers).toMatchObject({
      "content-type": "application/json",
      "webhook-id": "evt-1",
      "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
    });
    const verified = verifyWebhook(
      {
        id: request!.headers["webhook-id"]!,
        timestamp: request!.headers["webhook-timestamp"]!,
        signature: request!.headers["webhook-signature"]!,
      },
      request!.body,
      [sub.plaintext],
      Math.floor(now.getTime() / 1000),
    );
    expect(verified).toBe(true);

    expect(await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(
      {
        status: "DELIVERED",
        attempts: 1,
        lastStatusCode: 204,
        lastError: null,
        lastAttemptAt: now,
        deliveredAt: now,
        nextAttemptAt: null,
      },
    );
    expect(
      await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
    ).toMatchObject({ lastSuccessAt: now, failingSince: null });

    // Delivered once: a second send of the same row does nothing.
    expect(await sendWebhookDelivery(row.id, { fetch, now })).toMatchObject({
      outcome: "skipped",
    });
    expect(sent).toHaveLength(1);
  });

  it("a 500 or a 3xx is a failure with its status kept, tried again after the schedule's first wait, and the subscription is failing from then", async () => {
    for (const status of [500, 302]) {
      await resetDatabase();
      const { sub, row } = await pending();
      const now = new Date("2026-10-14T10:00:05.000Z");
      const result = await sendWebhookDelivery(row.id, {
        fetch: receiver(status).fetch,
        now,
        random: NO_JITTER,
      });
      expect(result).toEqual({
        outcome: "retry",
        statusCode: status,
        error: `answered ${status}`,
        delayMs: 5_000,
      });
      expect(
        await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } }),
      ).toMatchObject({
        status: "PENDING",
        attempts: 1,
        lastStatusCode: status,
        lastError: `answered ${status}`,
        nextAttemptAt: new Date(now.getTime() + 5_000),
        deliveredAt: null,
      });
      expect(
        await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
      ).toMatchObject({ failingSince: now, lastSuccessAt: null, enabled: true });
    }
  });

  it("a timeout is a failure with no status, to be tried again", async () => {
    const { row } = await pending();
    const fetch: Fetch = async (url) => {
      throw new OutboundRefusedError("outbound.timeout", url);
    };
    const result = await sendWebhookDelivery(row.id, { fetch });
    expect(result).toMatchObject({ outcome: "retry", statusCode: null, error: "outbound.timeout" });
  });

  it("🔒 the boundary refuses a private or metadata address before connecting, and that is not retried (W7)", async () => {
    for (const url of ["https://127.0.0.1/hooks", "https://169.254.169.254/latest/meta-data/"]) {
      await resetDatabase();
      const { row } = await pending({ url });
      // The real way out: it judges the literal before any socket is opened.
      const result = await sendWebhookDelivery(row.id, { fetch: safeFetch });
      expect(result, url).toMatchObject({ outcome: "failed", statusCode: null, retryable: false });
      expect((result as { error: string }).error).toMatch(/^refused: outbound\.address_/);
    }
  });

  it("an attempt whose row another attempt answered first writes nothing over it", async () => {
    const { sub, row } = await pending();
    // While this attempt waits on the receiver, another one answers the row.
    const fetch: Fetch = async (url) => {
      await prisma.webhookDelivery.update({
        where: { id: row.id },
        data: { status: "DELIVERED", attempts: 1, lastStatusCode: 200 },
      });
      return { url, status: 500, redirects: 0, bytesRead: 0 };
    };
    expect(await sendWebhookDelivery(row.id, { fetch })).toEqual({
      outcome: "skipped",
      reason: "another attempt wrote it first",
    });
    expect(await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(
      { status: "DELIVERED", attempts: 1, lastStatusCode: 200, lastError: null },
    );
    expect(
      await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
    ).toMatchObject({ failingSince: null });
  });

  it("a row whose URL is not https is not sent at all", async () => {
    const { row } = await pending({ url: "http://receiver.example/hooks" });
    const { fetch, sent } = receiver(200);
    const result = await sendWebhookDelivery(row.id, { fetch });
    expect(result).toMatchObject({ outcome: "failed", error: "the URL is not https" });
    expect(sent).toEqual([]);
  });

  it("is not sent while its subscription or the feature is off, and the row says why", async () => {
    const { sub, row } = await pending();
    const { fetch, sent } = receiver(200);
    await prisma.webhookSubscription.update({ where: { id: sub.id }, data: { enabled: false } });
    expect(await sendWebhookDelivery(row.id, { fetch })).toMatchObject({
      outcome: "failed",
      error: "the subscription is switched off",
    });
    await prisma.webhookSubscription.update({ where: { id: sub.id }, data: { enabled: true } });
    // Closed by that; opened again, as a re-send does, for the feature's turn.
    await prisma.webhookDelivery.update({ where: { id: row.id }, data: { status: "PENDING" } });
    await setFeature("webhooks", false);
    expect(await sendWebhookDelivery(row.id, { fetch })).toMatchObject({
      outcome: "failed",
      error: "webhooks are switched off",
    });
    expect(sent).toEqual([]);
    expect(await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(
      { status: "FAILED", attempts: 0, lastError: "webhooks are switched off" },
    );
  });
});

describe("a failure is tried again on the schedule, and a subscription that keeps failing is switched off (W5, W6)", () => {
  const at = (ms: number) => new Date(Date.UTC(2026, 9, 14, 10) + ms);

  it("ten attempts, the waits of Standard Webhooks between them, about three days; the tenth failure closes the row", async () => {
    const { row } = await pending();
    const { fetch, sent } = receiver(500);
    let now = at(0);
    for (let attempt = 1; attempt < WEBHOOK_MAX_ATTEMPTS; attempt += 1) {
      const result = await sendWebhookDelivery(row.id, { fetch, now, random: NO_JITTER });
      expect(result, `attempt ${attempt}`).toMatchObject({
        outcome: "retry",
        delayMs: WEBHOOK_RETRY_DELAYS_MS[attempt - 1],
      });
      const stored = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored).toMatchObject({ status: "PENDING", attempts: attempt });
      now = stored.nextAttemptAt!;
    }
    // 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h.
    expect(now.getTime() - at(0).getTime()).toBe(75 * 3_600_000 + 35 * 60_000 + 5_000);
    const last = await sendWebhookDelivery(row.id, { fetch, now, random: NO_JITTER });
    expect(last).toMatchObject({ outcome: "failed", statusCode: 500, retryable: true });
    expect(await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(
      { status: "FAILED", attempts: WEBHOOK_MAX_ATTEMPTS, nextAttemptAt: null },
    );
    expect(sent).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
    // Closed: nothing more is sent for it.
    expect(await sendWebhookDelivery(row.id, { fetch, now })).toMatchObject({
      outcome: "skipped",
    });
    expect(sent).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
  });

  it("each wait moves by up to a tenth either way", async () => {
    for (const [dice, wait] of [
      [() => 0, 4_500],
      [() => 0.999_999, 5_500],
    ] as const) {
      await resetDatabase();
      const { row } = await pending();
      const result = await sendWebhookDelivery(row.id, {
        fetch: receiver(500).fetch,
        random: dice,
      });
      expect((result as { delayMs: number }).delayMs).toBeCloseTo(wait, -1);
    }
  });

  it("a Retry-After on a 429 or a 503 is waited at least, and at most a day; on a 500 it is not read", async () => {
    const answering =
      (status: number, retryAfter: string): Fetch =>
      async (url) => ({ url, status, redirects: 0, bytesRead: 0, retryAfter });
    const now = at(0);
    const cases: Array<[number, string, number]> = [
      [429, "120", 120_000],
      [503, "2", 5_000],
      [429, new Date(now.getTime() + 600_000).toUTCString(), 600_000],
      [503, "999999", LONGEST_WAIT_MS],
      [500, "120", 5_000],
    ];
    for (const [status, retryAfter, wait] of cases) {
      await resetDatabase();
      const { row } = await pending();
      const result = await sendWebhookDelivery(row.id, {
        fetch: answering(status, retryAfter),
        now,
        random: NO_JITTER,
      });
      expect(result, `${status} ${retryAfter}`).toMatchObject({ outcome: "retry", delayMs: wait });
    }
  });

  it("a 410 closes the row, switches the subscription off as gone, and tells the operators by its host alone", async () => {
    const { sub, row } = await pending({ url: "https://receiver.example/hooks?token=abc" });
    const now = at(0);
    const result = await sendWebhookDelivery(row.id, { fetch: receiver(410).fetch, now });
    expect(result).toMatchObject({ outcome: "failed", statusCode: 410, retryable: false });
    expect(await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject(
      { status: "FAILED", nextAttemptAt: null },
    );
    expect(
      await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
    ).toMatchObject({ enabled: false, disabledReason: "gone", disabledAt: now });
    expect(told.notify).toHaveBeenCalledTimes(1);
    const [event, context] = told.notify.mock.calls[0] as [string, Record<string, string>];
    expect(event).toBe(SUBSCRIPTION_DISABLED_EVENT);
    expect(context).toMatchObject({ subscriptionId: sub.id, host: "receiver.example" });
    expect(JSON.stringify(context)).not.toContain("token=abc");
  });

  it("three days of nothing but failures switch the subscription off, once; two days do not", async () => {
    const { sub, row } = await pending();
    const now = at(0);
    await prisma.webhookSubscription.update({
      where: { id: sub.id },
      data: { failingSince: new Date(now.getTime() - SWITCH_OFF_AFTER_MS + 3_600_000) },
    });
    await sendWebhookDelivery(row.id, { fetch: receiver(500).fetch, now });
    expect(
      await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
    ).toMatchObject({ enabled: true });
    expect(told.notify).not.toHaveBeenCalled();

    const later = new Date(now.getTime() + 3_600_000);
    await sendWebhookDelivery(row.id, { fetch: receiver(500).fetch, now: later });
    expect(
      await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: sub.id } }),
    ).toMatchObject({ enabled: false, disabledReason: "failing", disabledAt: later });
    expect(told.notify).toHaveBeenCalledTimes(1);
    expect(told.notify.mock.calls[0]![1]).toMatchObject({ host: "receiver.example" });

    // Off: the next attempt sends nothing, and no second notice.
    const { fetch, sent } = receiver(500);
    expect(await sendWebhookDelivery(row.id, { fetch, now: later })).toMatchObject({
      outcome: "failed",
      error: "the subscription is switched off",
    });
    expect(sent).toEqual([]);
    expect(told.notify).toHaveBeenCalledTimes(1);
  });

  it("the sweep puts back the send of a delivery due and not tried, and of nothing else", async () => {
    const { sub } = await pending();
    const now = at(0);
    const base = {
      subscriptionId: sub.id,
      eventKey: ORDER_PLACED,
      payload: {},
      occurredAt: now,
    };
    const lost = await prisma.webhookDelivery.create({
      data: { ...base, eventId: "lost", nextAttemptAt: new Date(now.getTime() - 3 * 60_000) },
    });
    const resent = await prisma.webhookDelivery.create({
      data: {
        ...base,
        eventId: "resent",
        resends: 2,
        nextAttemptAt: new Date(now.getTime() - 3 * 60_000),
      },
    });
    await prisma.webhookDelivery.createMany({
      data: [
        { ...base, eventId: "just-due", nextAttemptAt: new Date(now.getTime() - 60_000) },
        { ...base, eventId: "waiting", nextAttemptAt: new Date(now.getTime() + 60_000) },
        {
          ...base,
          eventId: "done",
          status: "DELIVERED",
          nextAttemptAt: new Date(now.getTime() - 3_600_000),
        },
      ],
    });
    // The first two rows of the helper's own: `evt-1`, due when it was made.
    await prisma.webhookDelivery.updateMany({
      where: { eventId: "evt-1" },
      data: { nextAttemptAt: new Date(now.getTime() + 3_600_000) },
    });

    expect(await sweepOverdueWebhookDeliveries(now)).toBe(2);
    expect(
      sends()
        .map((send) => send.jobId)
        .sort(),
    ).toEqual([sendJobIdOf(lost.id), sendJobIdOf(resent.id, 2)].sort());

    queues.webhookQueue.add.mockClear();
    await setFeature("webhooks", false);
    expect(await sweepOverdueWebhookDeliveries(now)).toBe(0);
    expect(sends()).toEqual([]);
  });
});
