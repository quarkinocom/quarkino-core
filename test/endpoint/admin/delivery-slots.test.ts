import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { bookSlotAtomic } = await import("../../../src/repositories/shipping/slot.repository.js");

/**
 * Delivery slots, through the API (M30 T30.43, #612).
 *
 * A slot is a fixed number of seats the instance will sell on every bookable
 * date, and `bookSlotAtomic` reads its `capacity` to decide whether the next
 * customer gets one. These four endpoints are what changes that number, which
 * is why two of the scenarios below reach past the HTTP layer into the booking
 * guard itself.
 *
 * Three findings from the bundle's audit are pinned here rather than described:
 *
 * - 🔴 **Capacity may be lowered below live bookings.** Accepted silently. It
 *   does not overbook — the seat count is derived from rows — but the date is
 *   left over-subscribed with no signal to the operator (issue AC 2).
 * - 🔴 **Deleting a slot cascades its bookings away.** `Order.deliveryDate`
 *   survives because it lives on the order; the booking row does not (AC 3).
 * - The slot routes are not nested under a method and `ShippingSlot` is
 *   `global_`, so there is no cross-method or cross-tenant refusal to assert —
 *   what there is, is a 404 that does not distinguish "never existed" from
 *   "deleted a moment ago" (AC 4, restated).
 */

let seq = 0;
const method = () =>
  prisma.shippingMethod.create({
    data: {
      key: `slot-method-${++seq}`,
      title: "Standard",
      deliveryType: "HOME_DELIVERY",
      rules: [],
    },
  });

const order = (number: string, deliveryDate?: string) =>
  prisma.order.create({
    data: {
      orderNumber: number,
      email: "buyer@example.test",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      ...(deliveryDate ? { deliveryDate } : {}),
    },
  });

// Far enough ahead that "today" in any timezone is behind it, and fixed rather
// than computed so the assertions read as data.
const FUTURE_DATE = "2099-12-01";
const PAST_DATE = "2020-01-01";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const post = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: { cookie }, payload });
const patch = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: path, headers: { cookie }, payload });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

describe("GET /admin/shipping/methods/{methodId}/slots — the bands an operator arranges", () => {
  it("S1 200 — every slot's fields, and a total that matches", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "09:00",
      endTime: "13:00",
      capacity: 5,
      label: "Morning",
    });
    await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "14:00",
      endTime: "18:00",
      capacity: 3,
    });

    const res = await get(`/admin/shipping/methods/${m.id}/slots`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.slots[0]).toMatchObject({ startTime: "09:00", capacity: 5, label: "Morning" });
  });

  it("S2 — the default order is sortOrder then startTime, so paging cannot repeat a row", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    // Equal sortOrder on purpose: without the startTime tie-break the order
    // between these two is whatever the query plan feels like, and a list that
    // reorders between page 1 and page 2 drops rows and shows others twice.
    await prisma.shippingSlot.createMany({
      data: [
        { methodId: m.id, startTime: "14:00", endTime: "18:00", capacity: 1, sortOrder: 0 },
        { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 1, sortOrder: 0 },
        { methodId: m.id, startTime: "06:00", endTime: "08:00", capacity: 1, sortOrder: -1 },
      ],
    });

    const res = await get(`/admin/shipping/methods/${m.id}/slots`, admin.cookie);
    expect(res.json().slots.map((s: { startTime: string }) => s.startTime)).toEqual([
      "06:00",
      "09:00",
      "14:00",
    ]);
  });

  it("S3 — pagination bounds are echoed and the total is of the whole set", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await prisma.shippingSlot.createMany({
      data: [
        { methodId: m.id, startTime: "06:00", endTime: "08:00", capacity: 1, sortOrder: 1 },
        { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 1, sortOrder: 2 },
        { methodId: m.id, startTime: "14:00", endTime: "18:00", capacity: 1, sortOrder: 3 },
      ],
    });

    const res = await get(`/admin/shipping/methods/${m.id}/slots?page=2&pageSize=2`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.slots).toHaveLength(1);
    expect(body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(body.slots[0].startTime).toBe("14:00");
  });

  it("S4 — sorting by startTime overrides the operator's arrangement", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await prisma.shippingSlot.createMany({
      data: [
        { methodId: m.id, startTime: "14:00", endTime: "18:00", capacity: 1, sortOrder: 1 },
        { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 1, sortOrder: 2 },
      ],
    });

    const res = await get(`/admin/shipping/methods/${m.id}/slots?sort=startTime`, admin.cookie);
    expect(res.json().slots.map((s: { startTime: string }) => s.startTime)).toEqual([
      "09:00",
      "14:00",
    ]);
  });

  it("S5 200 — a method with no slots is an empty list, never a 404", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await get(`/admin/shipping/methods/${m.id}/slots`, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ slots: [], total: 0 });
  });

  it("S6 404 — an unknown method, before any query runs", async () => {
    const admin = await asAdmin(app);
    const res = await get("/admin/shipping/methods/nope/slots", admin.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("S7 401 then 403 — no cookie, then an admin without `shipping:manage`", async () => {
    const m = await method();
    const weak = await asAdminWithout(app, "shipping:manage");

    expect((await get(`/admin/shipping/methods/${m.id}/slots`)).statusCode).toBe(401);
    expect((await get(`/admin/shipping/methods/${m.id}/slots`, weak.cookie)).statusCode).toBe(403);
  });
});

describe("POST /admin/shipping/methods/{methodId}/slots — creating capacity", () => {
  it("S1 201 — and the list shows exactly what was asked for", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "09:00",
      endTime: "13:00",
      capacity: 5,
    });
    expect(res.statusCode).toBe(201);

    const stored = await prisma.shippingSlot.findUnique({ where: { id: res.json().slot.id } });
    expect(stored).toMatchObject({ startTime: "09:00", endTime: "13:00", capacity: 5 });
    const listed = (await get(`/admin/shipping/methods/${m.id}/slots`, admin.cookie)).json();
    expect(listed.slots).toHaveLength(1);
  });

  it("S2 201 — the optional fields persist rather than being dropped", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "14:00",
      endTime: "18:00",
      capacity: 2,
      label: "Afternoon",
      sortOrder: 7,
      enabled: false,
    });
    expect(res.statusCode).toBe(201);
    const stored = await prisma.shippingSlot.findUnique({ where: { id: res.json().slot.id } });
    expect(stored).toMatchObject({ label: "Afternoon", sortOrder: 7, enabled: false });
  });

  it("S3 422 — an end that is not after the start names endTime", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "09:00",
      endTime: "09:00",
      capacity: 1,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("endTime");
    expect(await prisma.shippingSlot.count()).toBe(0);
  });

  it("S4 400 — capacity 0 is refused by the schema, before the service", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "09:00",
      endTime: "13:00",
      capacity: 0,
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.shippingSlot.count()).toBe(0);
  });

  it("S5 400 — a four-character time, which is what makes HH:MM unambiguous", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "9:00",
      endTime: "13:00",
      capacity: 1,
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.shippingSlot.count()).toBe(0);
  });

  it("S6 422 — five characters that are not a clock time reach the regex", async () => {
    // The pair to S5: the schema only measures length, so "24:00" gets through
    // it and `assertSlotValid` is what refuses. Both layers are load-bearing.
    const admin = await asAdmin(app);
    const m = await method();

    const res = await post(`/admin/shipping/methods/${m.id}/slots`, admin.cookie, {
      startTime: "24:00",
      endTime: "25:00",
      capacity: 1,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("startTime");
    expect(await prisma.shippingSlot.count()).toBe(0);
  });

  it("S7 404 — an unknown method creates nothing", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/shipping/methods/nope/slots", admin.cookie, {
      startTime: "09:00",
      endTime: "13:00",
      capacity: 1,
    });
    expect(res.statusCode).toBe(404);
    expect(await prisma.shippingSlot.count()).toBe(0);
  });

  it("S8 401 then 403 — and the method still has no slots", async () => {
    const m = await method();
    const body = { startTime: "09:00", endTime: "13:00", capacity: 1 };

    const anonymous = await app.inject({
      method: "POST",
      url: `/admin/shipping/methods/${m.id}/slots`,
      payload: body,
    });
    const weak = await asAdminWithout(app, "shipping:manage");
    const forbidden = await post(`/admin/shipping/methods/${m.id}/slots`, weak.cookie, body);

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    expect(await prisma.shippingSlot.count({ where: { methodId: m.id } })).toBe(0);
  });
});

describe("PATCH /admin/shipping/slots/{slotId} — changing capacity", () => {
  it("S1 200 — the changed fields change and the others do not", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: {
        methodId: m.id,
        label: "Morning",
        startTime: "09:00",
        endTime: "13:00",
        capacity: 5,
        sortOrder: 3,
      },
    });

    const res = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, {
      label: "Early",
      capacity: 8,
      enabled: false,
    });
    expect(res.statusCode).toBe(200);

    const stored = await prisma.shippingSlot.findUnique({ where: { id: slot.id } });
    expect(stored).toMatchObject({ label: "Early", capacity: 8, enabled: false });
    expect(stored).toMatchObject({ startTime: "09:00", endTime: "13:00", sortOrder: 3 });
  });

  it("🔴 S2 — cutting capacity below live bookings is accepted AND reported (#763)", async () => {
    // `assertSlotValid` checks capacity >= 1 and never looks at bookings, so
    // this used to be a plain 200 and the operator was never told. It still does
    // not overbook — the seat count is derived from rows, so everything after
    // the second booking is refused — but the date is over-subscribed, and the
    // reply now says which date and by how much. Refusing outright was the other
    // option and is worse: the workaround is to delete and recreate the slot,
    // which cascades every booking away.
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 3 },
    });
    const [first, second, third] = await Promise.all([
      order("ORD-S-1"),
      order("ORD-S-2"),
      order("ORD-S-3"),
    ]);
    for (const o of [first, second]) {
      await prisma.$transaction((tx) =>
        bookSlotAtomic(tx, { slotId: slot.id, slotDate: FUTURE_DATE, orderId: o.id }),
      );
    }

    const res = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, { capacity: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json().overSubscribed).toEqual([{ date: FUTURE_DATE, booked: 2, capacity: 1 }]);

    // Nobody was bumped.
    expect(await prisma.slotBooking.count({ where: { slotId: slot.id, status: "BOOKED" } })).toBe(
      2,
    );
    // And nobody else gets in — the count is read from rows, so it cannot drift.
    const next = await prisma.$transaction((tx) =>
      bookSlotAtomic(tx, { slotId: slot.id, slotDate: FUTURE_DATE, orderId: third.id }),
    );
    expect(next).toEqual({ ok: false, reason: "full" });
  });

  it("S2b — the field is ABSENT when the change caused nothing, not an empty array", async () => {
    // Absence has to mean "nothing to tell you" rather than "not checked", or a
    // panel cannot treat its presence as the warning.
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    const customer = await order("ORD-S-4");
    await prisma.$transaction((tx) =>
      bookSlotAtomic(tx, { slotId: slot.id, slotDate: FUTURE_DATE, orderId: customer.id }),
    );

    const raised = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, { capacity: 9 });
    const renamed = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, {
      label: "Morning",
    });

    expect(raised.statusCode).toBe(200);
    expect(raised.json()).not.toHaveProperty("overSubscribed");
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).not.toHaveProperty("overSubscribed");
  });

  it("S2c — a date already past is not reported, because nobody can act on it", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    const [old1, old2] = await Promise.all([order("ORD-S-5"), order("ORD-S-6")]);
    for (const o of [old1, old2]) {
      await prisma.slotBooking.create({
        data: { slotId: slot.id, slotDate: PAST_DATE, orderId: o.id },
      });
    }

    const res = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, { capacity: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty("overSubscribed");
  });

  it("S3 — 400 for a shape the schema refuses, 422 for a time the regex refuses", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });

    const zero = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, { capacity: 0 });
    const backwards = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, {
      startTime: "13:00",
      endTime: "09:00",
    });

    expect(zero.statusCode).toBe(400);
    expect(backwards.statusCode).toBe(422);
    expect(backwards.json().error.details.fields).toHaveProperty("endTime");
    const stored = await prisma.shippingSlot.findUnique({ where: { id: slot.id } });
    expect(stored).toMatchObject({ capacity: 2, startTime: "09:00" });
  });

  it("🔴 F-492 S3b — 422 when one end alone is moved past the other's stored value", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    for (const body of [{ startTime: "14:00" }, { endTime: "08:00" }]) {
      const res = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(422);
      expect(res.json().error.details.fieldKeys).toEqual({
        endTime: "shipping.slot_ends_before_start",
      });
    }
    const stored = await prisma.shippingSlot.findUnique({ where: { id: slot.id } });
    expect(stored).toMatchObject({ startTime: "09:00", endTime: "13:00" });
  });

  it("S4 404 — never existed and just deleted are the same refusal", async () => {
    // Restating the issue's AC 4, whose premise (a slot belonging to another
    // method) does not exist: the route is not nested under a method and the
    // model is instance-wide. What can be asserted is that the 404 is not an
    // oracle over which ids once existed.
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    await prisma.shippingSlot.delete({ where: { id: slot.id } });

    const deleted = await patch(`/admin/shipping/slots/${slot.id}`, admin.cookie, { capacity: 1 });
    const never = await patch("/admin/shipping/slots/never-existed", admin.cookie, { capacity: 1 });

    expect(deleted.statusCode).toBe(404);
    expect(never.statusCode).toBe(404);
    expect(deleted.json().error.code).toBe(never.json().error.code);
    expect(deleted.json().error.message).toBe(never.json().error.message);
  });

  it("S5 401 then 403 — and the slot is unchanged after both", async () => {
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });

    const anonymous = await app.inject({
      method: "PATCH",
      url: `/admin/shipping/slots/${slot.id}`,
      payload: { capacity: 99 },
    });
    const weak = await asAdminWithout(app, "shipping:manage");
    const forbidden = await patch(`/admin/shipping/slots/${slot.id}`, weak.cookie, {
      capacity: 99,
    });

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    expect((await prisma.shippingSlot.findUnique({ where: { id: slot.id } }))?.capacity).toBe(2);
  });

  it("🔴 S6 — two overlapping transactions cannot both take the last seat", async () => {
    // Issue AC 1, and #119's shape. No endpoint in this bundle books anything —
    // booking is `bookSlotAtomic`, called from checkout and the order desk — but
    // `capacity` is the number it reads and PATCH is what changes it.
    //
    // The overlap is forced rather than hoped for: the first transaction books
    // and then HOLDS, so at the moment the second runs, the first booking is
    // uncommitted. Without the advisory lock the second would count zero
    // committed rows and take the same seat; both would succeed and a capacity-1
    // slot would hold two deliveries. With it, the second waits for the commit
    // and then sees the seat gone.
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 1 },
    });
    const [a, b] = await Promise.all([order("ORD-C-1"), order("ORD-C-2")]);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = prisma.$transaction(
      async (tx) => {
        const booked = await bookSlotAtomic(tx, {
          slotId: slot.id,
          slotDate: FUTURE_DATE,
          orderId: a.id,
        });
        await held; // still uncommitted while the second attempt runs
        return booked;
      },
      { timeout: 15_000 },
    );

    // Let the first reach its hold, then start the second and let it block.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const second = prisma.$transaction(
      async (tx) => bookSlotAtomic(tx, { slotId: slot.id, slotDate: FUTURE_DATE, orderId: b.id }),
      { timeout: 15_000 },
    );
    setTimeout(() => release(), 250);

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toMatchObject({ ok: true });
    expect(secondResult).toEqual({ ok: false, reason: "full" });
    expect(
      await prisma.slotBooking.count({ where: { slotId: slot.id, slotDate: FUTURE_DATE } }),
    ).toBe(1);
  });
});

describe("DELETE /admin/shipping/slots/{slotId} — the destructive one", () => {
  it("S1 204 — gone from the list, and the total drops", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });

    const res = await del(`/admin/shipping/slots/${slot.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(await prisma.shippingSlot.findUnique({ where: { id: slot.id } })).toBeNull();
    expect((await get(`/admin/shipping/methods/${m.id}/slots`, admin.cookie)).json().total).toBe(0);
  });

  it("🔴 S2 — refused while a delivery is to come; then only the order's date is left", async () => {
    // F-147. `SlotBooking.slot` is onDelete: Cascade, so a slot somebody waits
    // for stays. Once the seat is given back the slot goes with its bookings, and
    // what survives is `Order.deliveryDate`, a plain column on the order. `Order.deliverySlotId` is a bare
    // String with no relation, so it is left pointing at nothing; inert, because
    // only draft re-selection dereferences it.
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    const customer = await order("ORD-D-1", FUTURE_DATE);
    await prisma.order.update({
      where: { id: customer.id },
      data: { deliverySlotId: slot.id },
    });
    await prisma.$transaction((tx) =>
      bookSlotAtomic(tx, { slotId: slot.id, slotDate: FUTURE_DATE, orderId: customer.id }),
    );

    const refused = await del(`/admin/shipping/slots/${slot.id}`, admin.cookie);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("CONFLICT");
    expect(await prisma.slotBooking.count({ where: { orderId: customer.id } })).toBe(1);

    await prisma.slotBooking.updateMany({ data: { status: "RELEASED" } });
    expect((await del(`/admin/shipping/slots/${slot.id}`, admin.cookie)).statusCode).toBe(204);

    expect(await prisma.slotBooking.count({ where: { orderId: customer.id } })).toBe(0);
    const after = await prisma.order.findUnique({ where: { id: customer.id } });
    expect(after?.deliveryDate).toBe(FUTURE_DATE);
    expect(after?.deliverySlotId).toBe(slot.id); // dangling, and deliberately recorded
  });

  it("S3 404 — deleting the same id again is refused, not another 204", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });

    expect((await del(`/admin/shipping/slots/${slot.id}`, admin.cookie)).statusCode).toBe(204);
    expect((await del(`/admin/shipping/slots/${slot.id}`, admin.cookie)).statusCode).toBe(404);
  });

  it("S4 404 — an id that never existed gives the same answer as S3", async () => {
    const admin = await asAdmin(app);
    const res = await del("/admin/shipping/slots/never-existed", admin.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("S5 401 then 403 — and the slot is still there", async () => {
    const m = await method();
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });

    const anonymous = await del(`/admin/shipping/slots/${slot.id}`);
    const weak = await asAdminWithout(app, "shipping:manage");
    const forbidden = await del(`/admin/shipping/slots/${slot.id}`, weak.cookie);

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    expect(await prisma.shippingSlot.findUnique({ where: { id: slot.id } })).not.toBeNull();
  });

  it("S6 — the cascade reaches bookings, not sibling slots", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const [doomed, sibling] = await Promise.all([
      prisma.shippingSlot.create({
        data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
      }),
      prisma.shippingSlot.create({
        data: { methodId: m.id, startTime: "14:00", endTime: "18:00", capacity: 2 },
      }),
    ]);

    expect((await del(`/admin/shipping/slots/${doomed.id}`, admin.cookie)).statusCode).toBe(204);
    expect(await prisma.shippingSlot.findUnique({ where: { id: sibling.id } })).not.toBeNull();
  });
});
