import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createOrder } from "../../src/repositories/order/order.repository.js";
import { reserveProduct } from "../../src/repositories/cart/reservation.repository.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import { Worker } from "bullmq";
import { notificationReminderQueue } from "../../src/lib/queue/queues.js";
import { reminderJobIdFor } from "../../src/services/notifications/reminders/scheduler.js";
import {
  cancelRemindersFor,
  fireReminder,
  scanDueReminders,
} from "../../src/services/notifications/reminders/index.js";
import {
  deferToWindowEnd,
  isQuiet,
} from "../../src/services/notifications/reminders/quiet-hours.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The reminder scheduler (M41 T41.5a–T41.5d).
 *
 * The QUEUE is real. AC1 and AC5 are about idempotency and resuming after a
 * failed run, and both of those live in the job id and the claim's unique key —
 * a mocked queue would prove neither.
 *
 * `notify` IS mocked, because what this file is about is which occurrences fire
 * and which do not; whether the message renders is `notify`'s own suite.
 */
const mockNotify = vi.hoisted(() => ({
  notify: vi.fn(async (..._call: unknown[]) => ({
    accepted: 1,
    duplicates: 0,
    skipped: [] as string[],
    notEnqueued: 0,
  })),
}));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

// The scanners are commerce's (M76 D76.4): this file scans with no app.
await composeFirstParty();

const HOUR = 3_600_000;

async function reminder(over: Record<string, unknown> = {}) {
  // Upsert, not create: the seed ships all four reminders (switched off), so a
  // fixture that inserted would collide with the row the product already has —
  // and switching the seeded one ON is what the test is really doing.
  const data = {
    key: "order.unpaid",
    label: "Unpaid order",
    trigger: "order_unpaid",
    eventKey: "order.unpaid_reminder",
    offsetsMinutes: [60],
    isEnabled: true,
    batchLimit: 200,
    ...over,
  };
  return prisma.notificationReminder.upsert({
    where: { key: (data.key ?? "order.unpaid") as string },
    create: data,
    update: data,
  });
}

let seq = 0;

async function unpaidOrder(placedHoursAgo: number, over: Record<string, unknown> = {}) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 12_000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 12_000,
    netCents: 9_836,
    vatCents: 2_164,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [],
  });
  seq += 1;
  // Backdated after the fact: `createOrder` owns the numbering and the
  // defaults, and a fixture that reimplemented either would drift from it.
  return prisma.order.update({
    where: { id: order.id },
    data: { createdAt: new Date(Date.now() - placedHoursAgo * HOUR - seq), ...over },
  });
}

describe("the reminder scheduler", () => {
  beforeEach(async () => {
    await resetDatabase();
    await notificationReminderQueue.obliterate({ force: true });
    await syncNotificationEvents(prisma);
    mockNotify.notify.mockClear();
  });

  afterAll(async () => {
    await notificationReminderQueue.obliterate({ force: true });
    await resetDatabase();
  });

  it("claims a due occurrence ONCE, however many times the scan runs (AC1)", async () => {
    await reminder();
    await unpaidOrder(3);

    const first = await scanDueReminders();
    expect(first.claimed).toBe(1);
    expect(first.enqueued).toBe(1);

    // The failure this whole design is shaped around: a re-scan after a
    // deployment must claim nothing, because the claim is an INSERT against a
    // unique key on (reminder, subject, offset) rather than a check-then-write.
    const second = await scanDueReminders();
    expect(second.claimed).toBe(0);
    expect(second.enqueued).toBe(0);

    expect(await prisma.notificationReminderOccurrence.count()).toBe(1);
    expect(await notificationReminderQueue.getJobCountByTypes("waiting", "delayed")).toBe(1);
  });

  describe("a claimed occurrence that lost its job (#1336)", () => {
    const LATER = 20 * 60_000;
    const waiting = () => notificationReminderQueue.getJobCountByTypes("waiting", "delayed");

    /** One occurrence, claimed by a scan whose job is then lost. */
    async function stranded() {
      await reminder();
      await unpaidOrder(3);
      const claimedAt = new Date();
      expect(await scanDueReminders(claimedAt)).toMatchObject({ claimed: 1, redriven: 0 });
      await notificationReminderQueue.obliterate({ force: true });
      return claimedAt;
    }

    it("is given a job again once it has been due a while, and not before", async () => {
      const claimedAt = await stranded();
      expect(await scanDueReminders(new Date(claimedAt.getTime() + 60_000))).toMatchObject({
        claimed: 0,
        redriven: 0,
      });
      expect(await waiting()).toBe(0);

      expect(await scanDueReminders(new Date(claimedAt.getTime() + LATER))).toMatchObject({
        claimed: 0,
        redriven: 1,
      });
      expect(await waiting()).toBe(1);
    });

    it("is left alone while its job is still waiting", async () => {
      await reminder();
      await unpaidOrder(3);
      const claimedAt = new Date();
      await scanDueReminders(claimedAt);
      expect(await scanDueReminders(new Date(claimedAt.getTime() + LATER))).toMatchObject({
        redriven: 0,
      });
      expect(await waiting()).toBe(1);
    });

    it("has a job that used up its attempts replaced", async () => {
      const claimedAt = await stranded();
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      const jobId = reminderJobIdFor(occurrence!.id, occurrence!.dueAt);
      await notificationReminderQueue.add(
        "remind",
        { occurrenceId: occurrence!.id },
        { jobId, attempts: 1 },
      );
      // Taken and failed by hand, the way a worker whose handler threw leaves it.
      const worker = new Worker(notificationReminderQueue.name, undefined, {
        // The queue's own, which a worker duplicates for itself.
        connection: notificationReminderQueue.opts.connection,
      });
      try {
        const taken = await worker.getNextJob("token");
        await taken!.moveToFailed(new Error("its delivery could not be enqueued"), "token", false);
      } finally {
        await worker.close();
      }
      expect(await (await notificationReminderQueue.getJob(jobId))!.isFailed()).toBe(true);

      expect(await scanDueReminders(new Date(claimedAt.getTime() + LATER))).toMatchObject({
        redriven: 1,
      });
      expect(await (await notificationReminderQueue.getJob(jobId))!.isFailed()).toBe(false);
      expect(await waiting()).toBe(1);
    });

    it("is not asked about once it was sent", async () => {
      const claimedAt = await stranded();
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      await fireReminder(occurrence!.id);
      expect(await scanDueReminders(new Date(claimedAt.getTime() + LATER))).toMatchObject({
        redriven: 0,
      });
    });
  });

  it("is bounded per run, so a backlog cannot storm (AC2)", async () => {
    await reminder({ batchLimit: 3 });
    for (let i = 0; i < 10; i++) await unpaidOrder(3 + i);

    const report = await scanDueReminders();
    // Counted by ENQUEUES, not by inspecting the limit: the bound is only real
    // if it reaches the queue.
    expect(report.enqueued).toBe(3);
    expect(await notificationReminderQueue.getJobCountByTypes("waiting", "delayed")).toBe(3);
  });

  it("enqueues nothing for a reminder that is switched off (AC3)", async () => {
    await reminder({ isEnabled: false });
    await unpaidOrder(3);
    expect((await scanDueReminders()).claimed).toBe(0);
  });

  it("makes an ALREADY-QUEUED job a no-op when the reminder is switched off (AC3)", async () => {
    const rem = await reminder();
    await unpaidOrder(3);
    await scanDueReminders();
    const occurrence = await prisma.notificationReminderOccurrence.findFirstOrThrow();

    await prisma.notificationReminder.update({
      where: { key: rem.key },
      data: { isEnabled: false },
    });
    await fireReminder(occurrence.id);

    expect(mockNotify.notify).not.toHaveBeenCalled();
    const after = await prisma.notificationReminderOccurrence.findUniqueOrThrow({
      where: { id: occurrence.id },
    });
    expect(after.status).toBe("CANCELLED");
    expect(after.reason).toContain("switched off");
  });

  it("a changed offset does not retroactively fire for past occurrences (AC4)", async () => {
    const rem = await reminder({ offsetsMinutes: [60] });
    await unpaidOrder(3);
    await scanDueReminders();
    expect(await prisma.notificationReminderOccurrence.count()).toBe(1);

    // Adding an offset must not re-fire the one already claimed…
    await prisma.notificationReminder.update({
      where: { key: rem.key },
      data: { offsetsMinutes: [60, 120] },
    });
    const report = await scanDueReminders();
    // …but the NEW offset is a new occurrence, which is the point of keying on
    // (reminder, subject, offset) rather than on (reminder, subject).
    expect(report.claimed).toBe(1);
    const offsets = (
      await prisma.notificationReminderOccurrence.findMany({ orderBy: { offsetMinutes: "asc" } })
    ).map((o) => o.offsetMinutes);
    expect(offsets).toEqual([60, 120]);
  });

  it("fires each of several offsets once, independently (AC6)", async () => {
    await reminder({ offsetsMinutes: [60, 120] });
    await unpaidOrder(5);

    await scanDueReminders();
    expect(await prisma.notificationReminderOccurrence.count()).toBe(2);
    await scanDueReminders();
    expect(await prisma.notificationReminderOccurrence.count()).toBe(2);
  });

  it("runs a scanner that sends by itself, and claims nothing for it (the hold sweep)", async () => {
    // M39 T39.4d's sweep, which the hold reminder adopts. The scheduler asks
    // the composed scanner for it (M76 T76.2) rather than knowing the trigger
    // by name, so this is the one test that the hold notice still fires.
    await reminder({
      key: "reservation.expiring",
      label: "A held piece is about to be released",
      trigger: "hold_expiring",
      eventKey: "reservation.expiring",
      offsetsMinutes: [],
    });
    const holder = await prisma.user.create({ data: { email: "holder@example.test" } });
    const cart = await prisma.cart.create({ data: { userId: holder.id, token: "held" } });
    const type = await prisma.contentType.create({
      data: { key: "held-piece", name: "Held piece", kind: "COLLECTION" },
    });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A held bag",
        slug: "a-held-bag",
        status: "PUBLISHED",
        data: { price_cents: 12_000, availability: "in_stock" },
      },
    });
    // Inside the shop's default six-hour notice.
    expect(await reserveProduct(piece.id, cart.id, new Date(Date.now() + 3 * HOUR))).not.toBeNull();

    expect(await scanDueReminders()).toEqual({ claimed: 0, enqueued: 0, swept: 1, redriven: 0 });
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "reservation.expiring",
      expect.objectContaining({ hoursLeft: "3" }),
      expect.objectContaining({ user: ["holder@example.test"] }),
    );
    expect(await prisma.notificationReminderOccurrence.count()).toBe(0);
  });

  describe("the reason resolving (T41.5b)", () => {
    it("does not send when the order was paid AFTER the job was queued (AC1, AC4)", async () => {
      await reminder();
      const order = await unpaidOrder(3);
      await scanDueReminders();
      const occurrence = await prisma.notificationReminderOccurrence.findFirstOrThrow();

      // The race the send-time re-check exists for: the payment lands while the
      // job is in flight, and nothing cancelled it.
      await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: "PAID" } });
      await fireReminder(occurrence.id);

      expect(mockNotify.notify).not.toHaveBeenCalled();
      const after = await prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: occurrence.id },
      });
      // Recorded as cancelled WITH the reason, not deleted (AC5): "why did this
      // customer not get the reminder" is a question somebody asks a week later.
      expect(after.status).toBe("CANCELLED");
      expect(after.reason).toContain("PAID");
    });

    it("cancels pending occurrences when a resolving path says so", async () => {
      await reminder();
      const order = await unpaidOrder(3);
      await scanDueReminders();

      await cancelRemindersFor("order", order.id, "the order was paid");

      const after = await prisma.notificationReminderOccurrence.findFirstOrThrow();
      expect(after.status).toBe("CANCELLED");
      expect(after.reason).toBe("the order was paid");
    });

    it("sends when the reason still holds", async () => {
      await reminder();
      await unpaidOrder(3);
      await scanDueReminders();
      const occurrence = await prisma.notificationReminderOccurrence.findFirstOrThrow();

      await fireReminder(occurrence.id);

      expect(mockNotify.notify).toHaveBeenCalledWith(
        "order.unpaid_reminder",
        expect.objectContaining({ orderNumber: expect.any(String) }),
        // Deduped per (reminder, occurrence, offset), so a redelivered job
        // cannot send a second copy even if the status write lost a race.
        expect.objectContaining({ dedupeKey: expect.stringContaining("reminder:order.unpaid:") }),
      );
      // And where a marketing reminder's unsubscribe link points (#1321): this
      // API's own address, which `notify()` refuses a consent-gated send without.
      const [, , options] = mockNotify.notify.mock.calls[0] as unknown as [
        string,
        unknown,
        { unsubscribeBaseUrl?: string },
      ];
      expect(options.unsubscribeBaseUrl).toMatch(/^https?:\/\/[^/]+(\/.*[^/])?$/);
      expect((await prisma.notificationReminderOccurrence.findFirstOrThrow()).status).toBe("SENT");
    });
  });

  describe("quiet hours (T41.5c)", () => {
    it("reads a window that WRAPS midnight, which is the normal shape", () => {
      // 22:00 → 08:00. A naive `start <= h && h < end` reads this as empty and
      // quiet hours then silently do nothing.
      expect(isQuiet(23, 22, 8)).toBe(true);
      expect(isQuiet(3, 22, 8)).toBe(true);
      expect(isQuiet(12, 22, 8)).toBe(false);
      expect(isQuiet(8, 22, 8)).toBe(false);
      // A zero-length window is no window rather than a whole day.
      expect(isQuiet(5, 9, 9)).toBe(false);
    });

    it("defers to the window's END and never drops", () => {
      const quiet = {
        startHour: 22,
        endHour: 8,
        timezone: "UTC",
        capPerWindow: 3,
        capWindowHours: 24,
      };
      const at3am = new Date(Date.UTC(2026, 0, 5, 3, 30));
      const moved = deferToWindowEnd(at3am, quiet);
      expect(moved.getTime()).toBeGreaterThan(at3am.getTime());
      expect(moved.getUTCHours()).toBe(8);

      // Outside the window, nothing moves.
      const atNoon = new Date(Date.UTC(2026, 0, 5, 12, 0));
      expect(deferToWindowEnd(atNoon, quiet).getTime()).toBe(atNoon.getTime());
    });

    it("is a no-op when quiet hours are unset (AC5)", () => {
      const at = new Date(Date.UTC(2026, 0, 5, 3, 0));
      const quiet = {
        startHour: null,
        endHour: null,
        timezone: "UTC",
        capPerWindow: 3,
        capWindowHours: 24,
      };
      expect(deferToWindowEnd(at, quiet).getTime()).toBe(at.getTime());
    });
  });

  describe("what the occurrence records (#1330)", () => {
    const fired = async () => {
      await scanDueReminders();
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      await fireReminder(occurrence!.id);
      return prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: occurrence!.id },
      });
    };

    it("addresses the message to the address on the record, read at the send", async () => {
      await reminder();
      const order = await unpaidOrder(3);
      await scanDueReminders();
      // Changed between the scan and the send: the send writes to the new one.
      await prisma.order.update({ where: { id: order.id }, data: { email: "moved@example.test" } });
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      await fireReminder(occurrence!.id);

      expect(mockNotify.notify).toHaveBeenCalledTimes(1);
      expect(mockNotify.notify.mock.calls[0]![2]).toMatchObject({
        // An order with no account: an anonymous recipient, its address read
        // from the order the occurrence is about.
        anonymous: { address: "moved@example.test", originType: "order", originId: order.id },
      });
    });

    it("says SENT when a delivery was accepted, and when it had been already", async () => {
      await reminder();
      await unpaidOrder(3);
      mockNotify.notify.mockResolvedValueOnce({
        accepted: 0,
        duplicates: 1,
        skipped: [],
        notEnqueued: 0,
      });
      expect(await fired()).toMatchObject({ status: "SENT", reason: null });
    });

    it("says SKIPPED, with every reason once, when the message reached nobody", async () => {
      await reminder();
      await unpaidOrder(3);
      mockNotify.notify.mockResolvedValueOnce({
        accepted: 0,
        duplicates: 0,
        skipped: ["recipient switched off orders on email", "no template", "no template"],
        notEnqueued: 0,
      });
      expect(await fired()).toMatchObject({
        status: "SKIPPED",
        reason: "recipient switched off orders on email; no template",
      });
    });

    it("stays as it is, and fails its job, when the queue refused the delivery (#1336)", async () => {
      await reminder();
      await unpaidOrder(3);
      mockNotify.notify.mockResolvedValueOnce({
        accepted: 0,
        duplicates: 0,
        skipped: [],
        notEnqueued: 1,
      });
      await expect(fired()).rejects.toThrow(/could not be enqueued/);
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      expect(occurrence).toMatchObject({ status: "PENDING", reason: null });
      // The retry asks again, and this time the queue takes it.
      expect(await fired()).toMatchObject({ status: "SENT", reason: null });
    });

    it("says SKIPPED when no route did anything at all", async () => {
      await reminder();
      await unpaidOrder(3);
      mockNotify.notify.mockResolvedValueOnce({
        accepted: 0,
        duplicates: 0,
        skipped: [],
        notEnqueued: 0,
      });
      expect(await fired()).toMatchObject({
        status: "SKIPPED",
        reason: "no route delivered it: the event is switched off, or has no channel",
      });
    });

    it("says SKIPPED, and calls nothing, when there is nobody to write to", async () => {
      await reminder({
        key: "cart.abandoned",
        trigger: "cart_abandoned",
        eventKey: "cart.abandoned_reminder",
      });
      // A guest's cart: a cookie, and no address.
      const cart = await prisma.cart.create({ data: { token: "guest-cookie" } });
      const product = await prisma.entry.create({
        data: {
          contentTypeId: (
            await prisma.contentType.create({
              data: { key: "thing", name: "Thing", kind: "COLLECTION" },
            })
          ).id,
          title: "Thing",
          slug: "thing",
          data: {},
        },
      });
      await prisma.cartLine.create({
        data: { cartId: cart.id, productEntryId: product.id, unitPriceCents: 1000 },
      });
      await prisma.cart.update({
        where: { id: cart.id },
        data: { updatedAt: new Date(Date.now() - 3 * HOUR) },
      });

      expect(await fired()).toMatchObject({
        status: "SKIPPED",
        reason: "there is nobody to write to",
      });
      expect(mockNotify.notify).not.toHaveBeenCalled();
    });

    it("vouches for a previous customer, and for nobody else", async () => {
      await reminder();
      const order = await unpaidOrder(3);
      await scanDueReminders();
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();
      await fireReminder(occurrence!.id);
      expect(mockNotify.notify.mock.calls[0]![2]).not.toHaveProperty("existingCustomers");

      // The same address with a paid order on record.
      mockNotify.notify.mockClear();
      await prisma.order.create({
        data: {
          orderNumber: "PAID-1",
          email: order.email,
          paymentStatus: "PAID",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });
      await prisma.notificationReminderOccurrence.updateMany({ data: { status: "PENDING" } });
      await fireReminder(occurrence!.id);
      expect(mockNotify.notify.mock.calls[0]![2]).toMatchObject({
        existingCustomers: order.email,
      });
    });
  });
});
