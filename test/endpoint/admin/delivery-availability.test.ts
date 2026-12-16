import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { bookSlotAtomic } = await import("../../../src/repositories/shipping/slot.repository.js");

/**
 * What next week actually looks like (#764).
 *
 * The admin surface showed configuration and never consumption: the slot list
 * carries `capacity`, nothing carried the per-`(slot, date)` booking count, and
 * the only way to learn a Saturday was full was to attempt a booking and be
 * refused. Usage is per DATE and the slot list is per SLOT, so it could never
 * have been one more column.
 *
 * Two distinctions carry most of the weight here, and both are asserted rather
 * than described:
 *
 * - **No calendar is not an empty calendar.** `windowConfigured: false` and
 *   `days: []` are different answers from `windowConfigured: true` and
 *   `days: []`, and they send an operator to two different actions.
 * - 🔴 **`remaining` is not clamped.** A negative is an over-subscribed date —
 *   the thing this endpoint exists to make visible. Clamping it at zero would
 *   hide exactly the state #763 is about.
 */

let seq = 0;
const method = () =>
  prisma.shippingMethod.create({
    data: {
      key: `avail-method-${++seq}`,
      title: "Standard",
      deliveryType: "HOME_DELIVERY",
      rules: [],
    },
  });

/** An open calendar: today plus three days, nothing closed, read in UTC. */
const openWindow = (methodId: string, over: Record<string, unknown> = {}) =>
  prisma.shippingWindowConfig.create({
    data: {
      methodId,
      leadDays: 0,
      maxAdvanceDays: 3,
      closedWeekdays: [],
      holidays: [],
      cutoffTime: null,
      timezone: "UTC",
      ...over,
    },
  });

const slot = (methodId: string, over: Record<string, unknown> = {}) =>
  prisma.shippingSlot.create({
    data: {
      methodId,
      startTime: "09:00",
      endTime: "13:00",
      capacity: 2,
      sortOrder: 0,
      ...over,
    },
  });

const order = (number: string) =>
  prisma.order.create({
    data: {
      orderNumber: number,
      email: "buyer@example.test",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
    },
  });

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });

describe("GET /admin/shipping/methods/{methodId}/availability — the operator's calendar", () => {
  it("S1 200 — every bookable date, every slot, with capacity and what is left", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await openWindow(m.id);
    await slot(m.id, { label: "Morning", capacity: 5 });
    await slot(m.id, { label: "Afternoon", startTime: "14:00", endTime: "18:00", sortOrder: 1 });

    const res = await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.windowConfigured).toBe(true);
    expect(body.timezone).toBe("UTC");
    // leadDays 0 and maxAdvanceDays 3, nothing closed: today plus three.
    expect(body.days).toHaveLength(4);
    expect(body.days[0].slots).toHaveLength(2);
    expect(body.days[0].slots[0]).toMatchObject({
      label: "Morning",
      capacity: 5,
      booked: 0,
      remaining: 5,
      enabled: true,
    });
  });

  it("S2 — a booking is spent on ITS date and no other", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await openWindow(m.id);
    const only = await slot(m.id, { capacity: 3 });
    const customer = await order("ORD-A-1");

    const before = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    const day = before.days[1].date as string;
    await prisma.$transaction((tx) =>
      bookSlotAtomic(tx, { slotId: only.id, slotDate: day, orderId: customer.id }),
    );

    const body = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    const booked = body.days.find((d: { date: string }) => d.date === day);
    const untouched = body.days.find((d: { date: string }) => d.date !== day);
    expect(booked.slots[0]).toMatchObject({ booked: 1, remaining: 2 });
    expect(untouched.slots[0]).toMatchObject({ booked: 0, remaining: 3 });
  });

  it("🔴 S3 — an over-subscribed date shows a NEGATIVE remaining, not a clamped zero", async () => {
    // The state #763 reports at the moment of the change; this is where anybody
    // looking afterwards can still see it. Clamping would hide it.
    const admin = await asAdmin(app);
    const m = await method();
    await openWindow(m.id);
    const only = await slot(m.id, { capacity: 2 });
    const [a, b] = await Promise.all([order("ORD-A-2"), order("ORD-A-3")]);

    const first = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    const day = first.days[0].date as string;
    for (const o of [a, b]) {
      await prisma.$transaction((tx) =>
        bookSlotAtomic(tx, { slotId: only.id, slotDate: day, orderId: o.id }),
      );
    }
    await prisma.shippingSlot.update({ where: { id: only.id }, data: { capacity: 1 } });

    const body = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    const today = body.days.find((d: { date: string }) => d.date === day);
    expect(today.slots[0]).toMatchObject({ capacity: 1, booked: 2, remaining: -1 });
  });

  it("S4 — no calendar and an empty calendar are different answers", async () => {
    // An operator whose method has no window needs "configure a delivery
    // window"; one whose window closes every weekday needs "open a day". A
    // single empty list would send both to the wrong place.
    const admin = await asAdmin(app);
    const unconfigured = await method();
    const closed = await method();
    await openWindow(closed.id, { closedWeekdays: [0, 1, 2, 3, 4, 5, 6] });
    await slot(closed.id);

    const none = (
      await get(`/admin/shipping/methods/${unconfigured.id}/availability`, admin.cookie)
    ).json();
    const shut = (
      await get(`/admin/shipping/methods/${closed.id}/availability`, admin.cookie)
    ).json();

    expect(none).toEqual({ windowConfigured: false, timezone: null, days: [] });
    expect(shut).toMatchObject({ windowConfigured: true, timezone: "UTC", days: [] });
  });

  it("S5 — a disabled slot is shown, flagged, because the operator switched it off", async () => {
    // The storefront's resolveMethodWindow lists enabled slots only. An operator
    // needs the opposite: the band they turned off is the one they are looking
    // for when they wonder why nothing is bookable.
    const admin = await asAdmin(app);
    const m = await method();
    await openWindow(m.id);
    await slot(m.id, { label: "Live" });
    await slot(m.id, {
      label: "Paused",
      enabled: false,
      startTime: "14:00",
      endTime: "18:00",
      sortOrder: 1,
    });

    const body = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    expect(
      body.days[0].slots.map((s: { label: string; enabled: boolean }) => [s.label, s.enabled]),
    ).toEqual([
      ["Live", true],
      ["Paused", false],
    ]);
  });

  it("S6 — the range is the window's own, so it cannot be asked to enumerate a year", async () => {
    // No from/to parameter exists on purpose: the bound is the configuration,
    // not a number somebody could pass 3650 to. Holidays and closed weekdays
    // drop out of the list the same way they do for a customer.
    const admin = await asAdmin(app);
    const m = await method();
    await openWindow(m.id, { maxAdvanceDays: 1 });
    await slot(m.id);

    const body = (await get(`/admin/shipping/methods/${m.id}/availability`, admin.cookie)).json();
    expect(body.days).toHaveLength(2); // today and tomorrow

    const withHoliday = await method();
    await openWindow(withHoliday.id, { holidays: [body.days[1].date] });
    await slot(withHoliday.id);
    const trimmed = (
      await get(`/admin/shipping/methods/${withHoliday.id}/availability`, admin.cookie)
    ).json();
    expect(trimmed.days.map((d: { date: string }) => d.date)).not.toContain(body.days[1].date);
  });

  it("S7 404 — an unknown method, before any calendar is computed", async () => {
    const admin = await asAdmin(app);
    const res = await get("/admin/shipping/methods/nope/availability", admin.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("S8 401 then 403 — no cookie, then an admin without `shipping:manage`", async () => {
    const m = await method();
    await openWindow(m.id);
    await slot(m.id);
    const weak = await asAdminWithout(app, "shipping:manage");

    expect((await get(`/admin/shipping/methods/${m.id}/availability`)).statusCode).toBe(401);
    expect(
      (await get(`/admin/shipping/methods/${m.id}/availability`, weak.cookie)).statusCode,
    ).toBe(403);
  });
});
