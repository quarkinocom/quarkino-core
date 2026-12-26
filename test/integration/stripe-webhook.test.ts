import { makeCoupon } from "../helpers/coupons.js";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { reserveManyForOrder } =
  await import("../../src/repositories/cart/reservation.repository.js");

// T6.6 — Stripe webhook: signature verification, idempotency, paid → sold.

const SECRET = "whsec_test_secret";

function signed(event: object): { payload: string; header: string } {
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", SECRET).update(`${t}.${payload}`).digest("hex");
  return { payload, header: `t=${t},v1=${sig}` };
}

function post(app: FastifyInstance, event: object, header?: string) {
  const { payload, header: h } = signed(event);
  return app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json", "stripe-signature": header ?? h },
    payload,
  });
}

describe("stripe webhook (T6.6)", () => {
  let app: FastifyInstance;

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
  });

  async function makeProduct() {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `bag-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
  }

  async function pendingOrder(over: Record<string, unknown> = {}) {
    const product = await makeProduct();
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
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
      lines: [{ productEntryId: product.id, title: "Bag", unitPriceCents: 120000 }],
      ...over,
    });
    await prisma.order.update({ where: { id: order.id }, data: { paymentIntentId: "pi_1" } });
    // The order's own hold (#8: F-090): a piece merely marked reserved belongs
    // to no order, and an order acts only on what it holds.
    expect(
      await reserveManyForOrder([product.id], order.id, new Date(Date.now() + 3_600_000)),
    ).toBeNull();
    return { order, productId: product.id };
  }

  const succeeded = (id = "evt_1") => ({
    id,
    type: "payment_intent.succeeded",
    data: { object: { id: "pi_1", metadata: { orderId: "" } } },
  });

  it("rejects a missing/invalid signature with 400 and no state change", async () => {
    const { order } = await pendingOrder();
    const evt = {
      ...succeeded(),
      data: {
        object: {
          id: "pi_1",
          metadata: { orderId: order.id },
          // What Stripe received: the order's total (M81 T81.8, D81.6).
          amount_received: 120000,
          currency: "eur",
        },
      },
    };

    const bad = await post(app, evt, "t=123,v1=deadbeef");
    expect(bad.statusCode).toBe(400);
    expect((await prisma.order.findUnique({ where: { id: order.id } }))?.paymentStatus).toBe(
      "PENDING",
    );
  });

  it("marks the order PAID, sells the pieces, bumps the coupon, and queues the confirmation", async () => {
    const coupon = await makeCoupon({
      data: { code: "TEN", rules: [], timesUsed: 0 },
    });
    const { order, productId } = await pendingOrder({ couponCode: coupon.code });
    const evt = {
      ...succeeded(),
      data: {
        object: {
          id: "pi_1",
          metadata: { orderId: order.id },
          // What Stripe received: the order's total (M81 T81.8, D81.6).
          amount_received: 120000,
          currency: "eur",
        },
      },
    };

    const res = await post(app, evt);
    expect(res.statusCode).toBe(200);

    const saved = await prisma.order.findUnique({
      where: { id: order.id },
      include: { events: true },
    });
    expect(saved?.stateKey).toBe("paid");
    expect(saved?.paymentStatus).toBe("PAID");
    expect(saved?.paidAt).not.toBeNull();
    expect(saved?.events.map((e) => e.type)).toContain("paid");

    const piece = await prisma.entry.findUnique({ where: { id: productId } });
    expect((piece?.data as { availability: string }).availability).toBe("sold");
    expect((await prisma.coupon.findUnique({ where: { id: coupon.id } }))?.timesUsed).toBe(1);

    expect(mockNotify.notify).toHaveBeenCalledWith(
      "order.confirmation",
      expect.anything(),
      expect.objectContaining({
        // M41 T41.4a: a guest order addresses an anonymous recipient.
        anonymous: [expect.objectContaining({ address: "buyer@x.com", originType: "order" })],
        dedupeKey: expect.stringContaining("order.confirmation"),
      }),
    );
    // ops is also notified of the new paid order (admin audience, deduped)
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "order.paid.ops",
      expect.anything(),
      expect.objectContaining({ dedupeKey: expect.stringContaining("order.paid.ops") }),
    );
  });

  it("F-489 (already true since F-113): every code on the order is counted as used, not only the first", async () => {
    const first = await makeCoupon({ data: { code: "ONE", rules: [], timesUsed: 0 } });
    const second = await makeCoupon({ data: { code: "TWO", rules: [], timesUsed: 0 } });
    const { order } = await pendingOrder({ couponCode: first.code });
    for (const coupon of [first, second]) {
      await prisma.couponRedemption.create({
        data: {
          couponId: coupon.id,
          rulebookId: coupon.rulebookId,
          orderId: order.id,
          status: "HELD",
        },
      });
    }
    const evt = {
      ...succeeded(),
      data: {
        object: {
          id: "pi_two_codes",
          metadata: { orderId: order.id },
          amount_received: 120000,
          currency: "eur",
        },
      },
    };
    expect((await post(app, evt)).statusCode).toBe(200);
    const used = async (id: string) =>
      (await prisma.coupon.findUniqueOrThrow({ where: { id } })).timesUsed;
    expect(await used(first.id)).toBe(1);
    expect(await used(second.id), "the second stacked code still shows 0").toBe(1);
  });

  it("is idempotent — replaying the same event doesn't double-process", async () => {
    const { order } = await pendingOrder();
    const evt = {
      ...succeeded(),
      data: {
        object: {
          id: "pi_1",
          metadata: { orderId: order.id },
          // What Stripe received: the order's total (M81 T81.8, D81.6).
          amount_received: 120000,
          currency: "eur",
        },
      },
    };

    await post(app, evt);
    mockNotify.notify.mockClear();
    const replay = await post(app, evt);
    expect(replay.statusCode).toBe(200);
    expect(mockNotify.notify).not.toHaveBeenCalled(); // no second email
    expect(await prisma.webhookEvent.count()).toBe(1);
  });

  it("records a payment failure without selling the piece", async () => {
    const { order, productId } = await pendingOrder();
    const evt = {
      id: "evt_fail",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_1",
          metadata: { orderId: order.id },
          // What Stripe received: the order's total (M81 T81.8, D81.6).
          amount_received: 120000,
          currency: "eur",
        },
      },
    };
    await post(app, evt);

    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    // #734: a declined card leaves the order payable. Stripe is the one provider
    // that can resume, so its intent id survives the failure — the customer
    // retries against the SAME intent rather than opening a second one.
    expect(saved?.paymentStatus).toBe("PENDING");
    expect(saved?.paymentIntentId).toBe("pi_1");
    expect(saved?.stateKey).toBe("pending_payment");
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events.map((e) => e.type)).toContain("payment_failed");
    const piece = await prisma.entry.findUnique({ where: { id: productId } });
    expect((piece?.data as { availability: string }).availability).toBe("reserved"); // not sold
  });

  it("marks an order refunded on charge.refunded", async () => {
    const { order } = await pendingOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID" },
    });
    const evt = {
      id: "evt_refund",
      type: "charge.refunded",
      data: { object: { id: "ch_1", payment_intent: "pi_1" } },
    };
    await post(app, evt);
    expect((await prisma.order.findUnique({ where: { id: order.id } }))?.paymentStatus).toBe(
      "REFUNDED",
    );
  });

  it("🔴 a notice of a PART refunded records that part and leaves the order paid (F-103)", async () => {
    // Every refund notice moved the whole order to refunded and ran the
    // refunded state's effects (a membership ended, downloads revoked), also
    // for 50 of a 1200 order — the notice's own amount was never read.
    const { order } = await pendingOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paidCents: 120000 },
    });
    await post(app, {
      id: "evt_partial",
      type: "charge.refunded",
      data: {
        object: { id: "ch_1", payment_intent: "pi_1", amount_refunded: 5000, currency: "eur" },
      },
    });
    const partly = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([partly.paymentStatus, partly.stateKey, partly.refundedCents]).toEqual([
      "PAID",
      "paid",
      5000,
    ]);

    // The rest refunded at the gateway: the notice carries the charge's total.
    await post(app, {
      id: "evt_rest",
      type: "charge.refunded",
      data: {
        object: { id: "ch_1", payment_intent: "pi_1", amount_refunded: 120000, currency: "eur" },
      },
    });
    const whole = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([whole.paymentStatus, whole.stateKey]).toEqual(["REFUNDED", "refunded"]);
  });
});
