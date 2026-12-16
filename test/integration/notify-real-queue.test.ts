import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import { deliveryJobIdFor, notify } from "../../src/services/notifications/notify.js";
import { notificationDeliveryQueue } from "../../src/lib/queue/queues.js";
import { encryptSecret } from "../../src/lib/crypto/secret-box.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The companion to `notify.test.ts` — and the reason this file exists at all.
 *
 * `notify.test.ts` mocks `src/lib/queue/queues.js`, so it asserts *what* we
 * enqueue (recipient, rendered subject, body) but never whether BullMQ would
 * accept the enqueue: a `vi.fn()` takes any options object, including an
 * invalid `jobId`. That gap let a real bug through on the client's deployment —
 * the dedupe key was passed straight through as the job id, BullMQ rejects any
 * custom id containing `:`, and because `notify()` is fire-and-forget the
 * request still returned 200 while the delivery row sat at QUEUED behind an
 * empty queue. Nothing in 2538 tests put BullMQ's own validation in the loop.
 *
 * So this file mocks NOTHING and runs `notify()` against a real queue on a real
 * Redis. `test/setup/per-worker-env.ts` guarantees the target is a test logical
 * DB and never the app's index 0, so a `npm run worker` running alongside the
 * suite cannot claim a job enqueued here and email a real person.
 */
describe("notify() against a real BullMQ queue", () => {
  async function seedDefaultChannel() {
    return prisma.notificationChannel.create({
      data: {
        name: "SMTP · default",
        type: "EMAIL_SMTP",
        isDefault: true,
        isActive: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "no-reply@test",
        },
      },
    });
  }

  beforeEach(async () => {
    await resetDatabase();
    await notificationDeliveryQueue.obliterate({ force: true });
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
  });

  afterAll(async () => {
    await notificationDeliveryQueue.obliterate({ force: true });
    await resetDatabase();
  });

  it("actually enqueues — BullMQ accepts the job id we generate", async () => {
    await notify(
      "order.confirmation",
      { orderNumber: "Q-1", formattedTotal: "€100" },
      { user: "vip@example.com", dedupeKey: "order-1" },
    );

    // The assertion the mocked suite cannot make: a job really landed in Redis.
    expect(await notificationDeliveryQueue.getJobCountByTypes("wait", "delayed")).toBe(1);
  });

  it("derives the job id rather than using the dedupe key raw", async () => {
    await notify(
      "order.confirmation",
      { orderNumber: "Q-2", formattedTotal: "€100" },
      { user: "vip@example.com", dedupeKey: "order-2" },
    );

    const [job] = await notificationDeliveryQueue.getJobs(["wait", "delayed"]);
    expect(job).toBeDefined();
    // BullMQ namespaces its own Redis keys with ":", so a custom id may not carry one.
    expect(job!.id).not.toContain(":");
    expect(job!.id).toMatch(/^[0-9a-f]{64}$/);

    // And it is the digest OF the row's readable key, not some unrelated value.
    const delivery = await prisma.notificationDelivery.findFirst({
      where: { recipient: "vip@example.com" },
    });
    expect(delivery?.dedupeKey).toBeTruthy();
    expect(job!.id).toBe(deliveryJobIdFor(delivery!.dedupeKey!));
  });

  it("keeps the readable dedupe key on the delivery row", async () => {
    await notify(
      "order.confirmation",
      { orderNumber: "Q-3", formattedTotal: "€100" },
      { user: "vip@example.com", dedupeKey: "order-3" },
    );

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { recipient: "vip@example.com" },
    });
    // Hashing is for the queue only — the human-readable tuple must survive.
    expect(delivery?.dedupeKey).toContain("order.confirmation");
    expect(delivery?.dedupeKey).toContain("vip@example.com");
    expect(delivery?.dedupeKey).toContain("order-3");
    expect(delivery?.status).toBe("QUEUED");
  });

  it("collapses a replayed producer onto a single job", async () => {
    for (let i = 0; i < 2; i++) {
      await notify(
        "order.confirmation",
        { orderNumber: "Q-4", formattedTotal: "€100" },
        { user: "vip@example.com", dedupeKey: "order-4" },
      );
    }

    expect(await notificationDeliveryQueue.getJobCountByTypes("wait", "delayed")).toBe(1);
    expect(await prisma.notificationDelivery.count({ where: { status: "QUEUED" } })).toBe(1);
  });

  it("keeps distinct producers distinct", async () => {
    for (const n of ["order-5", "order-6"]) {
      await notify(
        "order.confirmation",
        { orderNumber: n, formattedTotal: "€100" },
        { user: "vip@example.com", dedupeKey: n },
      );
    }

    expect(await notificationDeliveryQueue.getJobCountByTypes("wait", "delayed")).toBe(2);
  });
});
