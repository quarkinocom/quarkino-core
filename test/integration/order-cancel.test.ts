import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const { prisma, resetDatabase, seedOrderWorkflowForTest, seedClaimWorkflowForTest } =
  await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { reserveManyForOrder } =
  await import("../../src/repositories/cart/reservation.repository.js");

// T6.9 — guarded customer cancellation + 14-day right of withdrawal.

describe("customer cancellation + withdrawal (T6.9)", () => {
  let app: FastifyInstance;
  let userId: string;
  let cookie: string;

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
    // Since M40 T40.1f a withdrawal IS a claim, so the return process and its
    // reason vocabulary have to exist for this endpoint to work at all.
    await seedClaimWorkflowForTest();
    vi.clearAllMocks();
    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    userId = user.id;
    cookie = `access_token=${app.jwt.sign({ userId })}`;
  });

  const H = () => ({ cookie });

  async function makeProduct(slug: string, availability: string) {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability, reference: `REF-${slug}` },
      },
    });
  }

  async function orderFor(owner: string | null, productEntryId: string) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: owner,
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
      lines: [{ productEntryId, title: "Bag", reference: "REF-1", unitPriceCents: 120000 }],
    });
  }

  function availabilityOf(entryId: string) {
    return prisma.entry
      .findUnique({ where: { id: entryId } })
      .then((e) => (e?.data as { availability?: string })?.availability);
  }

  it("rejects a cancel without confirm:true (the guarded step)", async () => {
    const p = await makeProduct("bag", "reserved");
    const order = await orderFor(userId, p.id);
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { reason: "changed my mind" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("404s a cancel on another user's order (no cross-user)", async () => {
    const other = await prisma.user.create({ data: { email: "other@x.com" } });
    const p = await makeProduct("bag", "reserved");
    const order = await orderFor(other.id, p.id);
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { confirm: true },
    });
    expect(res.statusCode).toBe(404);
  });

  it("cancels a pending order: releases the hold, no refund, emails the customer", async () => {
    const p = await makeProduct("bag", "in_stock");
    const order = await orderFor(userId, p.id);
    // The order's own hold (#8: F-090): a piece merely marked reserved belongs
    // to no order, and an order acts only on what it holds.
    expect(
      await reserveManyForOrder([p.id], order.id, new Date(Date.now() + 3_600_000)),
    ).toBeNull();

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { confirm: true, reason: "no longer needed" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("cancelled");
    expect(await availabilityOf(p.id)).toBe("in_stock");
    expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "order.cancelled",
      expect.objectContaining({ refundNote: "" }),
      expect.anything(),
    );
  });

  it("cancels a paid, pre-dispatch order: refunds, restocks the piece, marks REFUNDED", async () => {
    const p = await makeProduct("bag", "sold");
    const order = await orderFor(userId, p.id);
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paymentIntentId: `pi_${order.id}` },
    });

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { confirm: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("cancelled");
    expect(res.json().order.paymentStatus).toBe("REFUNDED");
    expect(await availabilityOf(p.id)).toBe("in_stock");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "order.cancelled",
      expect.objectContaining({ courier: "", refundNote: "refunded" }),
      expect.anything(),
    );
  });

  it("🔴 a gateway that refuses: not cancelled, and the customer is not told what an operator does", async () => {
    const p = await makeProduct("bag-refused", "sold");
    const order = await orderFor(userId, p.id);
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paymentIntentId: `pi_${order.id}` },
    });
    mockStripe.refundPaymentIntent.mockRejectedValueOnce(new Error("card_declined"));
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { confirm: true },
    });
    expect([res.statusCode, res.json().error.key]).toEqual([502, "order.cancel_refund_failed"]);
    expect(res.body).not.toContain("card_declined");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "paid",
    );
  });

  it("refuses to cancel a dispatched order (409, returns guidance), no refund", async () => {
    const p = await makeProduct("bag", "sold");
    const order = await orderFor(userId, p.id);
    await prisma.order.update({
      where: { id: order.id },
      data: {
        stateKey: "handed_to_courier",
        paymentStatus: "PAID",
        paymentIntentId: `pi_${order.id}`,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/cancel`,
      headers: H(),
      payload: { confirm: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toMatch(/returns/i);
    expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
    expect(await availabilityOf(p.id)).toBe("sold");
  });

  async function markDelivered(orderId: string, deliveredAt: Date) {
    await prisma.order.update({ where: { id: orderId }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId, type: "delivered", message: "Delivered.", createdAt: deliveredAt },
    });
  }

  it("records a withdrawal within 14 days of delivery (claim + email + seal notes)", async () => {
    const p = await makeProduct("bag", "sold");
    const order = await orderFor(userId, p.id);
    await markDelivered(order.id, new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)); // 3 days ago

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/withdraw`,
      headers: H(),
      payload: { reason: "no longer suits me" },
    });
    expect(res.statusCode).toBe(200);
    // The RESPONSE contract is unchanged, which is the whole of T40.1f AC1 —
    // the storefront still reads `withdrawal.deadline` and `withdrawal.notes`.
    expect(res.json().withdrawal.notes.length).toBeGreaterThan(0);
    expect(res.json().withdrawal.deadline).toBeTruthy();

    // What CHANGED is what stands behind it. There is a real claim now, with a
    // reference and a lifecycle, instead of an `OrderEvent` and an email — so
    // "where has my return got to" has an answer. The legacy event is gone
    // deliberately: two records of the same intent is how a support team learns
    // to distrust the system (T40.1f AC5).
    const claim = await prisma.claim.findFirstOrThrow({ where: { orderId: order.id } });
    expect(claim.reasonKey).toBe("withdrawal");
    expect(claim.note).toBe("no longer suits me");
    // Asserted over the ROWS, not over the response. M50 T50.8 removed `events`
    // from the customer's order shape, and an assertion against a field that no
    // longer exists would have passed for the wrong reason for ever — the
    // property T40.1f AC5 is about is that no second record was WRITTEN.
    expect(
      await prisma.orderEvent.count({
        where: { orderId: order.id, type: "withdrawal_requested" },
      }),
    ).toBe(0);
    expect(res.json().order).not.toHaveProperty("events");

    // The customer is still told, by the claim's own event. `order.withdrawal`
    // is superseded by `claim.raised`; an instance that customised the old
    // template needs to move it, which is noted in the MR.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "claim.raised",
      expect.anything(),
      expect.anything(),
    );
  });

  it("refuses a withdrawal outside the 14-day window (409)", async () => {
    const p = await makeProduct("bag", "sold");
    const order = await orderFor(userId, p.id);
    await markDelivered(order.id, new Date(Date.now() - 20 * 24 * 60 * 60 * 1000)); // 20 days ago

    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/withdraw`,
      headers: H(),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
  });

  it("refuses a withdrawal on an order that isn't delivered (409)", async () => {
    const p = await makeProduct("bag", "sold");
    const order = await orderFor(userId, p.id); // still pending_payment
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${order.id}/withdraw`,
      headers: H(),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
  });
});
