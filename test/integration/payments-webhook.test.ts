import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.25(c) — the generic payment webhook. Proves the Stripe webhook's
 * posture on a gateway-agnostic surface: an unknown provider is 404, a missing
 * secret is 503, a bad signature is 401, and only a verified payload settles the
 * `PaymentTransaction` it names — by `providerRef`, idempotently, driving the
 * order to paid through the workflow. A redelivery never double-settles.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockStripe = vi.hoisted(() => ({
  createPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test_123"),
  refundPaymentIntent: vi.fn(),
  constructWebhookEvent: vi.fn(),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");
const registry = await import("../../src/services/payments/providers/index.js");
const { createPaymentTransaction, attachProviderRef } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");

const SECRET = "whsec_payment_test";

function sign(body: string): string {
  return createHmac("sha256", SECRET).update(body).digest("hex");
}

describe("generic payment webhook (T29.25c)", () => {
  let app: FastifyInstance;
  let pickupMethodId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    // A registered redirect/async gateway that posts to the generic surface.
    registry.addTestPaymentProvider({
      key: "mockpay",
      label: "MockPay",
      startPayment: () =>
        Promise.resolve({ kind: "redirect" as const, providerRef: "x", status: "pending" }),
      refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    });
  });
  afterAll(async () => {
    registry.removeTestPaymentProvider("mockpay");
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    pickupMethodId = (await shippingFixture()).methods.pickup;
  });

  /** A PENDING order plus a PENDING mockpay transaction that names it. */
  async function orderWithPendingTxn(providerRef: string, email = "buyer@x.com") {
    const user = await prisma.user.create({ data: { email } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: email,
        slug: `p-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: { price_cents: 50000, availability: "in_stock", reference: `R-${email}` },
      },
    });
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    const checkout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true },
    });
    const order = checkout.json().order as { id: string; totalCents: number };
    const txn = await createPaymentTransaction({
      organizationId: "org_root",
      providerKey: "mockpay",
      amountMinor: order.totalCents,
      currencyCode: "EUR",
      relatedType: "order",
      relatedId: order.id,
      idempotencyKey: `mock:${order.id}`,
    });
    await attachProviderRef(txn.id, providerRef);
    return { order, txn };
  }

  it("a signed 'confirmed' callback settles the transaction and pays the order, once", async () => {
    const { order, txn } = await orderWithPendingTxn("mockpay_ref_1");
    const body = JSON.stringify({
      providerRef: "mockpay_ref_1",
      status: "confirmed",
      // What the gateway took: the settlement compares it (M81 T81.8).
      amountMinor: order.totalCents,
      currencyCode: "EUR",
    });

    const res = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(202);
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txn.id } })).status,
    ).toBe("CONFIRMED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe(
      "PAID",
    );

    // Redelivery is idempotent — still exactly one confirmed txn, still paid.
    const again = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(again.statusCode).toBe(202);
    expect(
      await prisma.paymentTransaction.count({
        where: { relatedId: order.id, status: "CONFIRMED" },
      }),
    ).toBe(1);
  });

  // #734: the ATTEMPT fails, the ORDER is released. The transaction ledger is
  // where "what did the gateway say" lives; `Order.paymentStatus` answers "has
  // this been paid for", and a decline is not an answer to that question.
  it("a signed 'failed' callback fails the transaction and releases the order", async () => {
    const { order, txn } = await orderWithPendingTxn("mockpay_ref_2", "fail@x.com");
    const body = JSON.stringify({ providerRef: "mockpay_ref_2", status: "failed" });

    const res = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(202);
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txn.id } })).status,
    ).toBe("FAILED");
    const released = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(released.paymentStatus).toBe("PENDING");
    expect(released.paymentIntentId).toBeNull();
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events.map((e) => e.type)).toContain("payment_failed");
  });

  const callback = (providerKey: string, payload: object) => {
    const body = JSON.stringify(payload);
    return app.inject({
      method: "POST",
      url: `/webhooks/payment/${providerKey}`,
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
  };
  const txnRow = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  /** Another PENDING mockpay attempt for an order that already has one. */
  async function anotherAttempt(order: { id: string; totalCents: number }, providerRef: string) {
    const txn = await createPaymentTransaction({
      organizationId: "org_root",
      providerKey: "mockpay",
      amountMinor: order.totalCents,
      currencyCode: "EUR",
      relatedType: "order",
      relatedId: order.id,
      idempotencyKey: `mock:${order.id}:${providerRef}`,
    });
    return attachProviderRef(txn.id, providerRef);
  }

  it("review P2a — the gateway reports a payment failed and then confirms it: the FAILED attempt is confirmed and the order is paid", async () => {
    const { order, txn } = await orderWithPendingTxn("mockpay_late", "late@x.com");
    await callback("mockpay", { providerRef: "mockpay_late", status: "failed" });
    expect(await txnRow(txn.id)).toMatchObject({ status: "FAILED" });

    const res = await callback("mockpay", {
      providerRef: "mockpay_late",
      status: "confirmed",
      amountMinor: order.totalCents,
      currencyCode: "EUR",
    });

    expect(res.statusCode).toBe(202);
    expect(await txnRow(txn.id)).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    expect(
      await orderRow(order.id),
      "the gateway holds the money and the order is unpaid: the confirmation was dropped",
    ).toMatchObject({ paymentStatus: "PAID" });
  });

  it("review P2c — a second attempt of an order that is already paid is confirmed, marked `payments.not_applied`, and the order is paid once", async () => {
    const { order, txn } = await orderWithPendingTxn("mockpay_one", "twice@x.com");
    const second = await anotherAttempt(order, "mockpay_two");
    const confirmed = (providerRef: string) =>
      callback("mockpay", {
        providerRef,
        status: "confirmed",
        amountMinor: order.totalCents,
        currencyCode: "EUR",
      });

    expect((await confirmed("mockpay_one")).statusCode).toBe(202);
    expect((await confirmed("mockpay_two")).statusCode).toBe(202);

    expect(await txnRow(txn.id)).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    // The gateway holds a second payment for an order that owed one.
    expect(await txnRow(second.id)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
    expect(await orderRow(order.id)).toMatchObject({ paymentStatus: "PAID" });
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "paid" } })).toBe(1);
  });

  it("review P2 — money for an order its workflow can no longer take to paid is confirmed and marked, not logged and left", async () => {
    const { order, txn } = await orderWithPendingTxn("mockpay_gone", "gone@x.com");
    // Cancelled while the payer was at the gateway.
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "cancelled" } });

    const res = await callback("mockpay", {
      providerRef: "mockpay_gone",
      status: "confirmed",
      amountMinor: order.totalCents,
      currencyCode: "EUR",
    });

    expect(res.statusCode).toBe(202);
    expect(await txnRow(txn.id)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
    expect(await orderRow(order.id)).toMatchObject({ paymentStatus: "PENDING" });
  });

  it("review P5 — a verified callback on ONE provider's URL does not settle ANOTHER provider's attempt, in either direction, and the right URL then does", async () => {
    // Two registered providers behind the one shared secret. `mockpay`'s
    // attempt is for an order; `otherpay`'s is not this test's subject beyond
    // being somebody else's.
    registry.addTestPaymentProvider({
      key: "otherpay",
      label: "OtherPay",
      startPayment: () =>
        Promise.resolve({ kind: "redirect" as const, providerRef: "y", status: "pending" }),
      refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_other" }),
    });
    try {
      const { order, txn: mine } = await orderWithPendingTxn("ref_of_mockpay", "cross@x.com");
      const theirs = await attachProviderRef(
        (
          await createPaymentTransaction({
            organizationId: null,
            providerKey: "otherpay",
            amountMinor: 7_000,
            currencyCode: "EUR",
            idempotencyKey: "other:1",
          })
        ).id,
        "ref_of_otherpay",
      );
      const confirm = (providerKey: string, providerRef: string, amountMinor: number) =>
        callback(providerKey, {
          providerRef,
          status: "confirmed",
          amountMinor,
          currencyCode: "EUR",
        });

      // mockpay's attempt, named on otherpay's URL: the amount is right, and
      // it is still not otherpay's to confirm.
      const wrongWay = await confirm("otherpay", "ref_of_mockpay", order.totalCents);
      expect(wrongWay.statusCode).toBe(202);
      expect(await txnRow(mine.id)).toMatchObject({ status: "PENDING", opsFlag: null });
      expect(await orderRow(order.id)).toMatchObject({ paymentStatus: "PENDING" });
      // And the other direction: otherpay's attempt on mockpay's URL.
      const otherWay = await confirm("mockpay", "ref_of_otherpay", 7_000);
      expect(otherWay.statusCode).toBe(202);
      expect(await txnRow(theirs.id)).toMatchObject({ status: "PENDING", opsFlag: null });
      // A closure is held to the same: it cannot fail somebody else's attempt.
      await callback("otherpay", { providerRef: "ref_of_mockpay", status: "failed" });
      expect(await txnRow(mine.id)).toMatchObject({ status: "PENDING" });

      // Each on its own URL settles.
      expect((await confirm("mockpay", "ref_of_mockpay", order.totalCents)).statusCode).toBe(202);
      expect((await confirm("otherpay", "ref_of_otherpay", 7_000)).statusCode).toBe(202);
      expect(await txnRow(mine.id)).toMatchObject({ status: "CONFIRMED" });
      expect(await txnRow(theirs.id)).toMatchObject({ status: "CONFIRMED" });
      expect(await orderRow(order.id)).toMatchObject({ paymentStatus: "PAID" });
    } finally {
      registry.removeTestPaymentProvider("otherpay");
    }
  });

  it("rejects an unknown provider (404), a missing secret (503) and a bad signature (401)", async () => {
    const body = JSON.stringify({ providerRef: "x", status: "confirmed" });

    // Unknown provider → 404 (before any secret check).
    const unknown = await app.inject({
      method: "POST",
      url: "/webhooks/payment/ghostpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(unknown.statusCode).toBe(404);

    // Secret not configured → 503.
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    const noSecret = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(noSecret.statusCode).toBe(503);
    process.env.PAYMENT_WEBHOOK_SECRET = SECRET;

    // Bad signature → 401.
    const badSig = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": "deadbeef" },
      payload: body,
    });
    expect(badSig.statusCode).toBe(401);
  });

  it("accepts a verified callback for an unknown ref without settling anything (202)", async () => {
    const body = JSON.stringify({ providerRef: "nope", status: "confirmed" });
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/payment/mockpay",
      headers: { "content-type": "application/json", "x-signature": sign(body) },
      payload: body,
    });
    expect(res.statusCode).toBe(202);
    expect(await prisma.paymentTransaction.count({ where: { status: "CONFIRMED" } })).toBe(0);
  });
});
