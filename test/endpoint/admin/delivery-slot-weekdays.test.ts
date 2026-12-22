import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { isoWeekdayOf, slotRunsOn } = await import("../../../src/utils/weekday.js");
const { getShippingAvailability } =
  await import("../../../src/services/shipping/shipping-admin.service.js");
const { resolveMethodWindow, resolveDeliverySelection } =
  await import("../../../src/services/shipping/delivery-window.service.js");
const { bookSlotAtomic } = await import("../../../src/repositories/shipping/slot.repository.js");

// Monday 21 December 2026, in the courier's own day. Seven bookable dates: Mon 21 ... Sun 27.
const NOW = new Date("2026-12-21T08:00:00Z");
const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";

let seq = 0;
const method = (over: Record<string, unknown> = {}) =>
  prisma.shippingMethod.create({
    data: {
      key: `weekday-method-${++seq}`,
      title: "Standard",
      deliveryType: "HOME_DELIVERY",
      rules: [],
      ...over,
    },
  });
const openWindow = (methodId: string) =>
  prisma.shippingWindowConfig.create({
    data: {
      methodId,
      leadDays: 0,
      maxAdvanceDays: 6,
      closedWeekdays: [],
      holidays: [],
      cutoffTime: null,
      timezone: "UTC",
    },
  });
const slot = (methodId: string, over: Record<string, unknown> = {}) =>
  prisma.shippingSlot.create({
    data: { methodId, startTime: "09:00", endTime: "13:00", capacity: 2, ...over },
  });

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

describe("GET /admin/shipping/methods/{methodId}/window — #145: the ISO weekday of a date", () => {
  it("counts Monday as 1 and Sunday as 7, and an empty list as every day", () => {
    expect(isoWeekdayOf("2026-12-21")).toBe(1);
    expect(isoWeekdayOf(SATURDAY)).toBe(6);
    expect(isoWeekdayOf(SUNDAY)).toBe(7);
    expect(slotRunsOn({ weekdays: [] }, SUNDAY)).toBe(true);
    expect(slotRunsOn({}, SUNDAY)).toBe(true);
    expect(slotRunsOn({ weekdays: [6] }, SUNDAY)).toBe(false);
    expect(slotRunsOn({ weekdays: [6, 7] }, SUNDAY)).toBe(true);
  });
});

describe("POST/PATCH /admin/shipping/methods/{methodId}/slots — #145: weekdays on a slot", () => {
  const post = (cookie: string, url: string, payload: unknown) =>
    app.inject({ method: "POST", url, headers: { cookie }, payload: payload as object });
  const patch = (cookie: string, url: string, payload: unknown) =>
    app.inject({ method: "PATCH", url, headers: { cookie }, payload: payload as object });

  it("🔴 F-145.1: weekdays are stored, listed, changed and cleared", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const created = await post(admin.cookie, `/admin/shipping/methods/${m.id}/slots`, {
      startTime: "09:00",
      endTime: "12:00",
      capacity: 3,
      weekdays: [6],
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().slot.weekdays).toEqual([6]);
    const id = created.json().slot.id as string;

    const listed = await app.inject({
      method: "GET",
      url: `/admin/shipping/methods/${m.id}/slots`,
      headers: { cookie: admin.cookie },
    });
    expect(listed.json().slots[0].weekdays).toEqual([6]);

    const changed = await patch(admin.cookie, `/admin/shipping/slots/${id}`, { weekdays: [1, 7] });
    expect(changed.json().slot.weekdays).toEqual([1, 7]);
    const cleared = await patch(admin.cookie, `/admin/shipping/slots/${id}`, { weekdays: [] });
    expect(cleared.json().slot.weekdays).toEqual([]);

    // Absent means every day, and a slot written before the column says so.
    const plain = await post(admin.cookie, `/admin/shipping/methods/${m.id}/slots`, {
      startTime: "14:00",
      endTime: "16:00",
      capacity: 1,
    });
    expect(plain.json().slot.weekdays).toEqual([]);
  });

  it("F-145.1: a weekday outside 1 to 7, or twice, is refused by field", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    for (const weekdays of [[0], [8], [1, 1], [1, 2, 3, 4, 5, 6, 7, 1]]) {
      const res = await post(admin.cookie, `/admin/shipping/methods/${m.id}/slots`, {
        startTime: "09:00",
        endTime: "12:00",
        capacity: 3,
        weekdays,
      });
      expect(res.statusCode, JSON.stringify(weekdays)).toBe(400);
    }
    // Reaching the service with a bad list (the schema is the first door, this the second).
    const { createShippingSlot } =
      await import("../../../src/services/shipping/shipping-admin.service.js");
    await expect(
      createShippingSlot(m.id, {
        startTime: "09:00",
        endTime: "12:00",
        capacity: 1,
        weekdays: [0],
      }),
    ).rejects.toMatchObject({ fields: { weekdays: "shipping.slot_weekdays" } });
  });
});

describe("where slots are offered — #145", () => {
  it("🔴 F-145.1: the operator's calendar and the storefront offer a Saturday slot on Saturday only", async () => {
    const m = await method();
    await openWindow(m.id);
    const saturdays = await slot(m.id, { label: "Saturday", weekdays: [6] });
    const everyDay = await slot(m.id, { label: "Daily", startTime: "14:00", endTime: "18:00" });

    const calendar = await getShippingAvailability(m.id, NOW);
    expect(calendar.days).toHaveLength(7);
    for (const day of calendar.days) {
      const ids = day.slots.map((one) => one.slotId);
      expect(ids.includes(saturdays.id), day.date).toBe(day.date === SATURDAY);
      expect(ids.includes(everyDay.id), day.date).toBe(true);
    }

    const offer = await resolveMethodWindow({ id: m.id, requiresSlot: true }, NOW);
    expect(offer!.slots.find((one) => one.id === saturdays.id)!.weekdays).toEqual([6]);
    for (const date of offer!.dates) {
      expect(saturdays.id in offer!.remaining[date]!, date).toBe(date === SATURDAY);
      expect(everyDay.id in offer!.remaining[date]!, date).toBe(true);
    }
  });

  it("🔴 F-145.1: a checkout choosing the Saturday slot for a Sunday is refused", async () => {
    const m = await method({ requiresSlot: true });
    await openWindow(m.id);
    const only = await slot(m.id, { weekdays: [6] });
    const choose = (deliveryDate: string) =>
      resolveDeliverySelection(m, { deliverySlotId: only.id, deliveryDate }, NOW);

    await expect(choose(SUNDAY)).rejects.toMatchObject({
      messageKey: "checkout.delivery_slot_not_that_day",
    });
    expect((await choose(SATURDAY)).booking).toEqual({ slotId: only.id, slotDate: SATURDAY });
  });

  it("F-145.1: the seat itself is refused on the wrong day, whoever asks for it", async () => {
    const m = await method();
    const only = await slot(m.id, { weekdays: [6] });
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-WD-1",
        email: "buyer@example.test",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 1000,
        vatCents: 0,
      },
    });
    const book = (slotDate: string) =>
      prisma.$transaction((tx) =>
        bookSlotAtomic(tx, { slotId: only.id, slotDate, orderId: order.id }),
      );
    expect(await book(SUNDAY)).toMatchObject({ ok: false, reason: "not_that_day" });
    expect(await book(SATURDAY)).toMatchObject({ ok: true });
  });
});
