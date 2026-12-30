import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({ refundPaymentIntent: vi.fn() }));
vi.mock("../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

// T6.8 — admin order management: list/filter, 4-stage tracking + emails, refunds.

describe("admin orders API (T6.8)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  function makeOrder(overrides: Record<string, unknown> = {}) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@x.com",
      subtotalCents: 120000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 120000,
      netCents: 98361,
      vatCents: 21639,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      shippingCourier: "DHL Express",
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 120000 }],
      ...overrides,
    });
  }

  /** A paid order with a Stripe intent, ready to advance/refund. */
  async function paidOrder() {
    const order = await makeOrder();
    return prisma.order.update({
      where: { id: order.id },
      data: {
        stateKey: "paid",
        paymentStatus: "PAID",
        paymentIntentId: `pi_${order.id}`,
        paidAt: new Date(),
      },
    });
  }

  it("guards every route: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect((await app.inject({ method: "GET", url: "/admin/orders" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/admin/orders", headers: { cookie: cCookie } }))
        .statusCode,
    ).toBe(403);
  });

  // --- the list contract (#544 T544.3) --------------------------------------

  it("sorts by a declared field, and page 2 CONTINUES page 1", async () => {
    // The property that only a page boundary can prove. A frontend that
    // re-sorts the page it was handed looks correct here and is wrong for any
    // dataset larger than one page, which is why the ORDER BY has to reach the
    // database.
    const totals = [500, 100, 400, 200, 300];
    for (const totalCents of totals) await makeOrder({ totalCents });

    const page1 = await app.inject({
      method: "GET",
      url: "/admin/orders?sort=total&pageSize=2&page=1",
      headers: H(),
    });
    const page2 = await app.inject({
      method: "GET",
      url: "/admin/orders?sort=total&pageSize=2&page=2",
      headers: H(),
    });
    expect(page1.statusCode).toBe(200);
    const seen = [
      ...page1.json().orders.map((o: { totalCents: number }) => o.totalCents),
      ...page2.json().orders.map((o: { totalCents: number }) => o.totalCents),
    ];
    expect(seen).toEqual([100, 200, 300, 400]);
    // …and the count describes the whole filtered set, not the page.
    expect(page1.json().total).toBe(5);
  });

  it("reverses on the signed alias", async () => {
    for (const totalCents of [100, 300, 200]) await makeOrder({ totalCents });
    const res = await app.inject({
      method: "GET",
      url: "/admin/orders?sort=-total",
      headers: H(),
    });
    expect(res.json().orders.map((o: { totalCents: number }) => o.totalCents)).toEqual([
      300, 200, 100,
    ]);
  });

  it("keeps its previous order when nothing is asked for", async () => {
    // Adoption must be invisible to a client that has not changed: this list
    // was newest-first before the contract and is newest-first after it.
    const older = await makeOrder();
    await prisma.order.update({
      where: { id: older.id },
      data: { createdAt: new Date("2020-01-01T00:00:00Z") },
    });
    const newer = await makeOrder();
    const res = await app.inject({ method: "GET", url: "/admin/orders", headers: H() });
    expect(res.json().orders.map((o: { id: string }) => o.id)).toEqual([newer.id, older.id]);
  });

  it("refuses a sort that is not on the allow-list, and never the column name", async () => {
    for (const sort of ["totalCents", "id; DROP TABLE orders", "unknown"]) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/orders?sort=${encodeURIComponent(sort)}`,
        headers: H(),
      });
      expect(res.statusCode, `sort=${sort} must be refused`).toBe(400);
    }
  });

  it("bounds by a date range, and the total matches the filtered rows", async () => {
    const old = await makeOrder();
    await prisma.order.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-06-15T12:00:00Z") },
    });
    await makeOrder(); // now

    const res = await app.inject({
      method: "GET",
      url: "/admin/orders?createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().orders).toHaveLength(1);
    expect(res.json().orders[0].id).toBe(old.id);
    // The leak #531 fixed for pages, one axis over: `total` must describe the
    // same set as the rows.
    expect(res.json().total).toBe(1);
  });

  it("refuses an unparseable date instead of ignoring it", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/orders?createdTo=tuesday",
      headers: H(),
    });
    expect(res.statusCode).toBe(400);
  });

  it("lists orders, filters by status, and paginates", async () => {
    await makeOrder(); // pending_payment
    await paidOrder(); // paid

    const all = await app.inject({ method: "GET", url: "/admin/orders", headers: H() });
    expect(all.statusCode).toBe(200);
    expect(all.json().total).toBe(2);
    expect(all.json().orders).toHaveLength(2);

    const paid = await app.inject({
      method: "GET",
      url: "/admin/orders?status=paid",
      headers: H(),
    });
    expect(paid.json().total).toBe(1);
    expect(paid.json().orders[0].status).toBe("paid");

    const page2 = await app.inject({
      method: "GET",
      url: "/admin/orders?page=2&pageSize=1",
      headers: H(),
    });
    expect(page2.json().orders).toHaveLength(1);
    expect(page2.json().page).toBe(2);
  });

  it("shows an order's detail (lines + events) and 404s an unknown id", async () => {
    const order = await paidOrder();
    const res = await app.inject({ method: "GET", url: `/admin/orders/${order.id}`, headers: H() });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.lines).toHaveLength(1);
    expect(res.body).not.toContain("pi_"); // no PaymentIntent leak

    expect(
      (await app.inject({ method: "GET", url: "/admin/orders/nope", headers: H() })).statusCode,
    ).toBe(404);
  });

  it("advances the full 4-stage ladder, each firing its own email + an event", async () => {
    const order = await paidOrder();
    const stages = [
      { status: "handed_to_courier", event: "order.handed_to_courier" },
      { status: "shipped", event: "order.shipped" },
      { status: "out_for_delivery", event: "order.out_for_delivery" },
      { status: "delivered", event: "order.delivered" },
    ];
    for (const [i, stage] of stages.entries()) {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/orders/${order.id}/status`,
        headers: H(),
        payload:
          stage.status === "shipped"
            ? {
                status: stage.status,
                trackingCode: "TRACK-9",
                estimatedDeliveryAt: "2026-08-20T00:00:00.000Z",
              }
            : { status: stage.status },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().order.status).toBe(stage.status);
      expect(mockNotify.notify).toHaveBeenNthCalledWith(
        i + 1,
        stage.event,
        // Facts and no words: the copy's language says them.
        expect.objectContaining({ courier: "DHL Express", refundNote: "" }),
        // A GUEST order (no `userId`) addresses an ANONYMOUS recipient since M41
        // T41.4a: an address with no account behind it, carrying a link back to
        // the record it was read from. The address still comes from the ORDER and
        // never from a request body — which is the whole point of the type.
        expect.objectContaining({
          anonymous: [expect.objectContaining({ address: "buyer@x.com", originType: "order" })],
        }),
      );
    }
    const final = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}`,
      headers: H(),
    });
    expect(final.json().order.trackingCode).toBe("TRACK-9");
    // created + 4 stage events, and that it finished without an invoice: the
    // fixture was put in `paid`, so no move of its issued one.
    expect(final.json().order.events.length).toBe(6);
  });

  it("rejects an illegal transition with 409 and sends no email", async () => {
    const order = await paidOrder();
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/orders/${order.id}/status`,
      headers: H(),
      payload: { status: "shipped" }, // skips handed_to_courier
    });
    expect(res.statusCode).toBe(409);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("refunds a paid order via Stripe (idempotent) and writes an audit row", async () => {
    const order = await paidOrder();
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/refund`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("refunded");
    expect(res.json().order.paymentStatus).toBe("REFUNDED");
    // The whole remaining balance, stated explicitly (M29 T29.14) — and since
    // #573 the claim's own idempotency key travels with it, so a retry of this
    // refund is deduped at Stripe rather than paid a second time.
    expect(mockStripe.refundPaymentIntent).toHaveBeenCalledWith(
      `pi_${order.id}`,
      order.totalCents,
      `refund:order:${order.id}:0:${order.totalCents}`,
    );

    // A second refund is a no-op conflict — Stripe is not called again.
    const again = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/refund`,
      headers: H(),
    });
    expect(again.statusCode).toBe(409);
    expect(mockStripe.refundPaymentIntent).toHaveBeenCalledTimes(1);

    const audits = await prisma.auditLog.findMany({ where: { action: "order.refund" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.targetId).toBe(order.id);
  });

  it("refuses to refund an unpaid order", async () => {
    const order = await makeOrder(); // pending_payment, no intent
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/refund`,
      headers: H(),
    });
    expect(res.statusCode).toBe(409);
    expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
  });
});
