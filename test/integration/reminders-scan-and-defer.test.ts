import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createOrder } from "../../src/repositories/order/order.repository.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import { notificationReminderQueue } from "../../src/lib/queue/queues.js";
import {
  fireReminder,
  reminderJobIdFor,
  scanDueReminders,
} from "../../src/services/notifications/reminders/index.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { syncReference } from "../helpers/reference.js";
import { reminders } from "../../src/services/notifications/reminders/reference-data.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * What the reminder scan finds, and what a deferral does to the queue
 * (F-237, F-244, F-245, F-236). `notify` and the quiet-hours reading are
 * stubbed at the module boundary: this file is about which occurrences fire and
 * which job carries a put-off one.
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

const quiet = vi.hoisted(() => ({
  value: {
    startHour: null as number | null,
    endHour: null as number | null,
    timezone: "UTC",
    capPerWindow: 3,
    capWindowHours: 24,
  },
}));
vi.mock("../../src/services/notifications/reminders/quiet-hours.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/services/notifications/reminders/quiet-hours.js")
  >()),
  getQuietHours: vi.fn(async () => quiet.value),
}));

await composeFirstParty();

const HOUR = 3_600_000;
let seq = 0;

async function reminder(over: Record<string, unknown> = {}) {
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
    where: { key: data.key as string },
    create: data,
    update: data,
  });
}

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
  return prisma.order.update({
    where: { id: order.id },
    data: { createdAt: new Date(Date.now() - placedHoursAgo * HOUR - seq), ...over },
  });
}

/** A state an owner invented: nothing in the core knows its key. */
async function cancelledState(key = "called_off") {
  await prisma.orderState.upsert({
    where: { key },
    create: { key, name: "Called off", category: "CANCELLED", isTerminal: true },
    update: { category: "CANCELLED", isTerminal: true },
  });
  return key;
}

describe("the reminder scan and its deferrals", () => {
  beforeEach(async () => {
    await resetDatabase();
    await notificationReminderQueue.obliterate({ force: true });
    await syncNotificationEvents(prisma);
    mockNotify.notify.mockClear();
    quiet.value = {
      startHour: null,
      endHour: null,
      timezone: "UTC",
      capPerWindow: 3,
      capWindowHours: 24,
    };
  });

  afterAll(async () => {
    await notificationReminderQueue.obliterate({ force: true });
    await resetDatabase();
  });

  describe("an order cancelled before it was paid (F-244)", () => {
    it("🔴 F-244: is not claimed by the scan", async () => {
      await reminder();
      const key = await cancelledState();
      await unpaidOrder(3, { stateKey: key });
      const live = await unpaidOrder(3);

      expect(await scanDueReminders()).toMatchObject({ claimed: 1 });
      const [claimed] = await prisma.notificationReminderOccurrence.findMany();
      expect(claimed!.subjectId).toBe(live.id);
    });

    it("🔴 F-244: is cancelled by the re-check when it was cancelled after the claim", async () => {
      await reminder();
      const key = await cancelledState();
      const order = await unpaidOrder(3);
      await scanDueReminders();
      await prisma.order.update({ where: { id: order.id }, data: { stateKey: key } });
      const [occurrence] = await prisma.notificationReminderOccurrence.findMany();

      await fireReminder(occurrence!.id);

      expect(mockNotify.notify).not.toHaveBeenCalled();
      expect(
        await prisma.notificationReminderOccurrence.findUniqueOrThrow({
          where: { id: occurrence!.id },
        }),
      ).toMatchObject({ status: "CANCELLED", reason: expect.stringContaining("cancel") });
    });
  });

  it("🔴 a desk draft is not an order yet, so nobody is reminded to pay it", async () => {
    await reminder();
    await prisma.orderState.create({
      data: { key: "being_built", name: "Being built", category: "PENDING", isEntry: true },
    });
    const draft = await unpaidOrder(3, { stateKey: "being_built" });

    expect(await scanDueReminders()).toMatchObject({ claimed: 0 });
    // The desk hands it over: from here it is an order, and it is unpaid.
    await prisma.order.update({ where: { id: draft.id }, data: { stateKey: "pending_payment" } });
    expect(await scanDueReminders()).toMatchObject({ claimed: 1 });
  });

  describe("more old subjects than the batch (F-237)", () => {
    it("🔴 F-237: still finds the new order once the oldest are claimed", async () => {
      await reminder({ batchLimit: 2 });
      for (let i = 0; i < 2; i++) await unpaidOrder(30 + i);

      expect(await scanDueReminders()).toMatchObject({ claimed: 2 });
      // The two oldest are claimed, and stay PENDING (their jobs are queued). A
      // new order must not wait behind them for ever.
      const fresh = await unpaidOrder(2);
      expect(await scanDueReminders()).toMatchObject({ claimed: 1 });
      expect(
        await prisma.notificationReminderOccurrence.count({ where: { subjectId: fresh.id } }),
      ).toBe(1);
    });

    it("🔴 F-237: does the same for a basket nobody came back to", async () => {
      await reminder({
        key: "cart.abandoned",
        trigger: "cart_abandoned",
        eventKey: "cart.abandoned_reminder",
        batchLimit: 1,
      });
      const type = await prisma.contentType.create({
        data: { key: "thing", name: "Thing", kind: "COLLECTION" },
      });
      const piece = await prisma.entry.create({
        data: { contentTypeId: type.id, title: "Thing", slug: "thing", data: {} },
      });
      const cartIdle = async (token: string, hoursIdle: number) => {
        const cart = await prisma.cart.create({ data: { token } });
        await prisma.cartLine.create({
          data: { cartId: cart.id, productEntryId: piece.id, unitPriceCents: 1000 },
        });
        await prisma.cart.update({
          where: { id: cart.id },
          data: { updatedAt: new Date(Date.now() - hoursIdle * HOUR) },
        });
        return cart;
      };
      await cartIdle("old", 50);
      expect(await scanDueReminders()).toMatchObject({ claimed: 1 });
      const newer = await cartIdle("newer", 10);
      expect(await scanDueReminders()).toMatchObject({ claimed: 1 });
      expect(
        await prisma.notificationReminderOccurrence.count({ where: { subjectId: newer.id } }),
      ).toBe(1);
    });
  });

  describe("a deferral (F-236)", () => {
    const AT_3AM = new Date(Date.UTC(2026, 0, 5, 3, 30));
    const delayed = () => notificationReminderQueue.getJobs(["delayed"]);

    async function claimedOccurrence() {
      await reminder();
      await unpaidOrder(3);
      await scanDueReminders();
      return prisma.notificationReminderOccurrence.findFirstOrThrow();
    }

    it("🔴 F-236: keeps a job of its own although the first job's id is still remembered", async () => {
      quiet.value = { ...quiet.value, startHour: 22, endHour: 8 };
      const occurrence = await claimedOccurrence();

      await fireReminder(occurrence.id, AT_3AM);

      const jobs = await delayed();
      expect(jobs).toHaveLength(1);
      const deferred = await prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: occurrence.id },
      });
      expect(deferred.dueAt.getUTCHours()).toBe(8);
      expect(jobs[0]!.id).toBe(reminderJobIdFor(occurrence.id, deferred.dueAt));
      expect(jobs[0]!.delay).toBe(deferred.dueAt.getTime() - AT_3AM.getTime());
    });

    it("a retried deferral collapses onto the same job", async () => {
      quiet.value = { ...quiet.value, startHour: 22, endHour: 8 };
      const occurrence = await claimedOccurrence();

      await fireReminder(occurrence.id, AT_3AM);
      await fireReminder(occurrence.id, AT_3AM);

      expect(await delayed()).toHaveLength(1);
    });
  });

  describe("a reminder that would be useless late (F-650)", () => {
    const AT_3AM = new Date(Date.UTC(2026, 0, 5, 3, 30));

    it("🔴 F-650: quiet hours DROP a membership warning that would land after the membership ended", async () => {
      const { createPlan, createPlanCategory } =
        await import("../../src/services/membership/plan.service.js");
      const { activate } = await import("../../src/services/membership/subscription.service.js");
      const actor = {
        id: "admin_1",
        organizationId: ROOT_ORGANIZATION_ID,
        orgScope: "own_org" as const,
      };
      const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category
        .id;
      const planId = (
        await createPlan(actor, {
          key: "gold",
          name: "Gold",
          categoryId,
          volumeType: "TIME",
          termUnit: "DAY",
          termCount: 30,
          graceDays: 10,
          entitlements: ["content.read"],
        })
      ).plan.id;
      const userId = (await prisma.user.create({ data: { email: "m@example.com" } })).id;
      const { subscription } = await activate({
        userId,
        planId,
        source: "PURCHASED",
        startsAt: new Date(AT_3AM.getTime() - 30 * 24 * HOUR + 2 * HOUR),
      });
      // It ends at 05:30 today, and the quiet window lasts until 08:00.
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: { endsAt: new Date(AT_3AM.getTime() + 2 * HOUR) },
      });
      await reminder({
        key: "membership.expiring",
        trigger: "membership_expiring",
        eventKey: "membership.expiring",
        offsetsMinutes: [24 * 60],
      });
      quiet.value = { ...quiet.value, startHour: 22, endHour: 8 };
      await scanDueReminders(AT_3AM);
      const occurrence = await prisma.notificationReminderOccurrence.findFirstOrThrow();

      await fireReminder(occurrence.id, AT_3AM);

      const after = await prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: occurrence.id },
      });
      expect(after.status).toBe("SKIPPED");
      expect(after.reason).toContain("past its usefulness");
      expect(mockNotify.notify).not.toHaveBeenCalled();
    });
  });

  describe("the frequency cap (F-245)", () => {
    it("🔴 F-245: counts the person's reminders across orders", async () => {
      quiet.value = { ...quiet.value, capPerWindow: 1, capWindowHours: 24 };
      await reminder();
      const first = await unpaidOrder(5);
      const second = await unpaidOrder(4);
      await scanDueReminders();
      const occurrences = await prisma.notificationReminderOccurrence.findMany();
      const of = (id: string) => occurrences.find((o) => o.subjectId === id)!;

      await fireReminder(of(first.id).id);
      expect(mockNotify.notify).toHaveBeenCalledTimes(1);
      expect(
        (
          await prisma.notificationReminderOccurrence.findUniqueOrThrow({
            where: { id: of(first.id).id },
          })
        ).status,
      ).toBe("SENT");

      // The same address, another order: over the allowance, so put off.
      await fireReminder(of(second.id).id);
      expect(mockNotify.notify).toHaveBeenCalledTimes(1);
      const after = await prisma.notificationReminderOccurrence.findUniqueOrThrow({
        where: { id: of(second.id).id },
      });
      expect(after.status).toBe("PENDING");
      expect(after.dueAt.getTime()).toBeGreaterThan(Date.now() + 20 * HOUR);
    });

    it("does not count somebody else's", async () => {
      quiet.value = { ...quiet.value, capPerWindow: 1, capWindowHours: 24 };
      await reminder();
      const first = await unpaidOrder(5);
      const other = await unpaidOrder(4, { email: "someone-else@example.test" });
      await scanDueReminders();
      const occurrences = await prisma.notificationReminderOccurrence.findMany();
      for (const order of [first, other]) {
        await fireReminder(occurrences.find((o) => o.subjectId === order.id)!.id);
      }
      expect(mockNotify.notify).toHaveBeenCalledTimes(2);
    });
  });

  describe("the membership reminder (F-235)", () => {
    it("🔴 F-235: ships as a row, switched off, naming a scanner and an event that exist", async () => {
      await syncReference(reminders);
      const row = await prisma.notificationReminder.findUnique({
        where: { key: "membership.expiring" },
      });
      expect(row).toMatchObject({
        isEnabled: false,
        trigger: "membership_expiring",
        eventKey: "membership.expiring",
      });
      expect(row!.offsetsMinutes.length).toBeGreaterThan(0);
      expect(
        await prisma.notificationEvent.findUnique({ where: { key: row!.eventKey } }),
      ).not.toBeNull();
    });
  });
});
