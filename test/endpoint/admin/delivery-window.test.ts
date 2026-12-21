import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");

/**
 * A method's delivery calendar, through the API (M30 T30.43, #612).
 *
 * `src/services/shipping/windows.test.ts` proves the date arithmetic — lead
 * days, cut-offs, closed weekdays, DST. This proves the three ROUTES that
 * configure it, which is a separate claim: rules nobody can save are rules that
 * do nothing.
 *
 * Two facts drive most of what follows, and both are in the scenario documents:
 *
 * - **An unconfigured window is `200 { window: null }`, not a 404.** Only an
 *   unknown METHOD is a 404. A screen that conflates them sends an operator to
 *   fix the wrong thing.
 * - 🔴 **PUT replaces.** `upsertWindowConfig` writes `data.holidays ?? []`,
 *   `data.timezone ?? "UTC"` and so on, so an omitted field returns to its
 *   default. A panel that PUTs one changed number clears the holiday list and
 *   moves an Italian courier to UTC.
 */

let seq = 0;
const method = () =>
  prisma.shippingMethod.create({
    data: {
      key: `window-method-${++seq}`,
      title: "Standard",
      deliveryType: "HOME_DELIVERY",
      rules: [],
    },
  });

const FULL_WINDOW = {
  leadDays: 2,
  maxAdvanceDays: 30,
  closedWeekdays: [0, 6],
  holidays: ["2026-12-25", "2026-12-26"],
  cutoffTime: "14:30",
  timezone: "Europe/Rome",
};

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const put = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PUT", url: path, headers: { cookie }, payload });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

describe("GET /admin/shipping/methods/{methodId}/window — reading the calendar", () => {
  it("S1 200 — a configured window round-trips every field", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const res = await get(`/admin/shipping/methods/${m.id}/window`, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().window).toMatchObject(FULL_WINDOW);
  });

  it("S2 200 — a method with no window answers `null`, NOT 404", async () => {
    // The distinction the endpoint exists to make. `null` is in the response
    // schema (`oneOf [windowConfigSchema, null]`), so it is contract, not luck.
    const admin = await asAdmin(app);
    const m = await method();

    const res = await get(`/admin/shipping/methods/${m.id}/window`, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().window).toBeNull();
  });

  it("S3 404 — an unknown method, in the standard envelope", async () => {
    const admin = await asAdmin(app);
    const res = await get("/admin/shipping/methods/does-not-exist/window", admin.cookie);
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBeTruthy();
  });

  it("S4 401 — no cookie, and a garbage token, tell an anonymous caller nothing", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const anonymous = await get(`/admin/shipping/methods/${m.id}/window`);
    const garbage = await app.inject({
      method: "GET",
      url: `/admin/shipping/methods/${m.id}/window`,
      headers: { cookie: "admin_access_token=not-a-real-token" },
    });
    expect(anonymous.statusCode).toBe(401);
    expect(garbage.statusCode).toBe(401);
    // Neither body may carry the window it refused to serve.
    expect(anonymous.body).not.toContain("Europe/Rome");
    expect(garbage.body).not.toContain("Europe/Rome");
  });

  it("S5 403 — an admin without `shipping:manage`", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const weak = await asAdminWithout(app, "shipping:manage");
    const res = await get(`/admin/shipping/methods/${m.id}/window`, weak.cookie);
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain("Europe/Rome");
  });
});

describe("PUT /admin/shipping/methods/{methodId}/window — saving the calendar", () => {
  it("S1 200 — creates, and the row is what the GET returns", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);
    expect(res.statusCode).toBe(200);

    const stored = await prisma.shippingWindowConfig.findUnique({ where: { methodId: m.id } });
    expect(stored).toMatchObject(FULL_WINDOW);
    expect(
      (await get(`/admin/shipping/methods/${m.id}/window`, admin.cookie)).json().window,
    ).toMatchObject(FULL_WINDOW);
  });

  it("S2 200 — a second PUT replaces the row rather than adding one", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const res = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, {
      ...FULL_WINDOW,
      leadDays: 5,
      timezone: "Europe/Paris",
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(1);
    const stored = await prisma.shippingWindowConfig.findUnique({ where: { methodId: m.id } });
    expect(stored?.leadDays).toBe(5);
    expect(stored?.timezone).toBe("Europe/Paris");
  });

  it("🔴 S3 — PUT is a FULL REPLACE: an omitted field returns to its default", async () => {
    // The sharp edge. A panel changing one number with a partial body silently
    // clears the holidays and the cut-off and moves the courier to UTC. Asserted
    // as loss, not as change: if merge semantics are ever introduced, this test
    // has to be deliberately rewritten, which is the point of writing it.
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const res = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, { leadDays: 3 });
    expect(res.statusCode).toBe(200);

    const stored = await prisma.shippingWindowConfig.findUnique({ where: { methodId: m.id } });
    expect(stored?.leadDays).toBe(3);
    expect(stored?.holidays).toEqual([]);
    expect(stored?.closedWeekdays).toEqual([]);
    expect(stored?.cutoffTime).toBeNull();
    expect(stored?.timezone).toBe("UTC");
    expect(stored?.maxAdvanceDays).toBe(14);
  });

  it("S4 422 — an unknown timezone, named in details.fields", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const res = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, {
      ...FULL_WINDOW,
      timezone: "Mars/Olympus",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("timezone");
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(0);
  });

  it("S5 422 — a malformed cut-off and a malformed holiday each name their field", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const cutoff = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, {
      ...FULL_WINDOW,
      cutoffTime: "25:00",
    });
    const holiday = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, {
      ...FULL_WINDOW,
      holidays: ["not-a-date"],
    });

    expect(cutoff.statusCode).toBe(422);
    expect(cutoff.json().error.details.fields).toHaveProperty("cutoffTime");
    expect(holiday.statusCode).toBe(422);
    expect(holiday.json().error.details.fields).toHaveProperty("holidays");
    // 🔴 F-636: which refusal it was is a key, not an English sentence.
    expect(cutoff.json().error.details.fieldKeys).toEqual({
      cutoffTime: "shipping.time_malformed",
    });
    expect(holiday.json().error.details.fieldKeys).toEqual({
      holidays: "shipping.window_holidays",
    });
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(0);
  });

  it("🔴 F-493 S5b 422 — a notice longer than the booking horizon, which offers no day at all", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    const url = `/admin/shipping/methods/${m.id}/window`;

    const never = await put(url, admin.cookie, {
      ...FULL_WINDOW,
      leadDays: 20,
      maxAdvanceDays: 10,
    });
    expect(never.statusCode).toBe(422);
    expect(never.json().error.details).toMatchObject({
      fieldKeys: { leadDays: "shipping.window_never_opens" },
      fieldParams: { leadDays: { maxAdvanceDays: 10 } },
    });
    expect(never.json().error.details.fields.leadDays).toContain("10");
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(0);

    // Equal is one day on offer, and stays allowed.
    const one = await put(url, admin.cookie, { ...FULL_WINDOW, leadDays: 10, maxAdvanceDays: 10 });
    expect(one.statusCode).toBe(200);
  });

  it("S6 400 — out of the schema's bounds is refused before the service sees it", async () => {
    // 400 REQUEST_VALIDATION and 422 VALIDATION_FAILED are both "validation" and
    // are not interchangeable: only the 422 carries a domain reason.
    const admin = await asAdmin(app);
    const m = await method();

    const res = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, {
      leadDays: 400,
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(0);
  });

  it("S7 — the same body twice is idempotent, and leaves one row", async () => {
    const admin = await asAdmin(app);
    const m = await method();

    const first = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);
    const second = await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.json().window.timezone).toBe(second.json().window.timezone);
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(1);
  });

  it("S8 404 — an unknown method writes nothing", async () => {
    const admin = await asAdmin(app);
    const res = await put("/admin/shipping/methods/nope/window", admin.cookie, FULL_WINDOW);
    expect(res.statusCode).toBe(404);
    expect(await prisma.shippingWindowConfig.count()).toBe(0);
  });

  it("S9 401 then 403 — and the stored window survives both", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const anonymous = await app.inject({
      method: "PUT",
      url: `/admin/shipping/methods/${m.id}/window`,
      payload: { leadDays: 99 },
    });
    const weak = await asAdminWithout(app, "shipping:manage");
    const forbidden = await put(`/admin/shipping/methods/${m.id}/window`, weak.cookie, {
      leadDays: 99,
    });

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    const stored = await prisma.shippingWindowConfig.findUnique({ where: { methodId: m.id } });
    expect(stored?.leadDays).toBe(FULL_WINDOW.leadDays);
  });
});

describe("DELETE /admin/shipping/methods/{methodId}/window — removing the calendar", () => {
  it("S1 204 — and the GET then answers null", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const res = await del(`/admin/shipping/methods/${m.id}/window`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(0);
    expect(
      (await get(`/admin/shipping/methods/${m.id}/window`, admin.cookie)).json().window,
    ).toBeNull();
  });

  it("S2 204 — deleting again is another 204, because `deleteMany` matched nothing", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    await del(`/admin/shipping/methods/${m.id}/window`, admin.cookie);
    const again = await del(`/admin/shipping/methods/${m.id}/window`, admin.cookie);
    expect(again.statusCode).toBe(204);
  });

  it("🔴 S3 — the blast radius stops at the calendar: slots and bookings survive", async () => {
    // The neighbouring DELETE /slots/{id} cascades bookings away. This one does
    // not touch them, and an operator will confuse the two.
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);
    const slot = await prisma.shippingSlot.create({
      data: { methodId: m.id, startTime: "09:00", endTime: "13:00", capacity: 2 },
    });
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-W-1",
        email: "buyer@example.test",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 1000,
        vatCents: 0,
      },
    });
    await prisma.slotBooking.create({
      data: { slotId: slot.id, slotDate: "2026-12-01", orderId: order.id },
    });

    expect((await del(`/admin/shipping/methods/${m.id}/window`, admin.cookie)).statusCode).toBe(
      204,
    );

    expect(await prisma.shippingSlot.count({ where: { methodId: m.id } })).toBe(1);
    expect(await prisma.slotBooking.count({ where: { slotId: slot.id } })).toBe(1);
  });

  it("S4 404 — an unknown method is refused, not silently accepted", async () => {
    const admin = await asAdmin(app);
    const res = await del("/admin/shipping/methods/nope/window", admin.cookie);
    expect(res.statusCode).toBe(404);
  });

  it("S5 401 then 403 — and the window still resolves afterwards", async () => {
    const admin = await asAdmin(app);
    const m = await method();
    await put(`/admin/shipping/methods/${m.id}/window`, admin.cookie, FULL_WINDOW);

    const anonymous = await del(`/admin/shipping/methods/${m.id}/window`);
    const weak = await asAdminWithout(app, "shipping:manage");
    const forbidden = await del(`/admin/shipping/methods/${m.id}/window`, weak.cookie);

    expect(anonymous.statusCode).toBe(401);
    expect(forbidden.statusCode).toBe(403);
    expect(await prisma.shippingWindowConfig.count({ where: { methodId: m.id } })).toBe(1);
  });
});
