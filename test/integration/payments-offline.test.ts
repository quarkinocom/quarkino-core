import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.25(b) — the offline / manual payment path. Proves an offline method
 * opens a PENDING attempt with a human tracking code and no gateway call; a
 * receipt moves it to CLAIMED; an admin confirmation settles it CONFIRMED and
 * drives the order to paid, ONCE (a double confirm never double-settles); a
 * rejection fails it; a non-offline method is refused; and confirming needs
 * `orders:manage`. No money is created and nothing is settled twice.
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

describe("offline payments (T29.25b)", () => {
  let app: FastifyInstance;
  let pickupMethodId: string;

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
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    pickupMethodId = (await shippingFixture()).methods.pickup;
  });

  async function adminCookie(adminRole: "SUPER_ADMIN" | "EDITOR"): Promise<string> {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  async function makeOfflineMethod(cookie: string, key = "bank"): Promise<void> {
    const res = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: {
        key,
        title: "Bank transfer",
        description: "Wire to IBAN IT00 0000, then submit the receipt.",
        providerKey: "offline",
        isOffline: true,
        currencyCodes: ["EUR"],
      },
    });
    expect(res.statusCode).toBe(201);
  }

  async function makeProduct(slug: string, priceCents: number) {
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
        data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
      },
    });
  }

  /** A logged-in customer with a PENDING order they can pay offline. */
  async function makePendingOrder(email = "buyer@x.com", priceCents = 50000) {
    const user = await prisma.user.create({ data: { email } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const product = await makeProduct(`bag-${Math.random().toString(36).slice(2)}`, priceCents);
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
    expect(checkout.statusCode).toBe(201);
    return { user, cookie, order: checkout.json().order as { id: string; totalCents: number } };
  }

  it("starts an offline attempt: PENDING, tracking code, no gateway call", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    const { cookie, order } = await makePendingOrder();

    const res = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    expect(res.statusCode).toBe(201);
    const payment = res.json().payment;
    expect(payment.status).toBe("PENDING");
    expect(payment.providerKey).toBe("offline");
    expect(payment.trackingCode).toMatch(/^PAY-\d{4}-\d{6}$/);
    expect(payment.instructions).toContain("IBAN");

    // No Stripe intent, and the order mirrors the offline provider + ref.
    expect(mockStripe.createPaymentIntent).not.toHaveBeenCalled();
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentProviderKey).toBe("offline");
    expect(dbOrder.paymentIntentId).toBe(`offline:${payment.transactionId}`);
    const txn = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
    });
    expect(txn.status).toBe("PENDING");
    expect(txn.relatedType).toBe("order");
    expect(txn.relatedId).toBe(order.id);
  });

  it("submits a receipt (→ CLAIMED) then an admin confirms (→ CONFIRMED + order paid), once", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    const { cookie, order } = await makePendingOrder();
    const start = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    const transactionId = start.json().payment.transactionId as string;

    // Receipt → CLAIMED, with the bank reference recorded.
    const receipt = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment/receipt`,
      headers: { cookie },
      payload: { reference: "BANK-REF-42" },
    });
    expect(receipt.statusCode).toBe(200);
    expect(receipt.json().payment.status).toBe("CLAIMED");
    let txn = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    expect(txn.status).toBe("CLAIMED");
    expect(txn.bankRef).toBe("BANK-REF-42");
    expect(txn.claimedAt).not.toBeNull();

    // Admin confirms → CONFIRMED, and the order is driven to paid.
    const confirm = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transactionId}/confirm`,
      headers: { cookie: admin },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().transaction.status).toBe("CONFIRMED");
    let dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentStatus).toBe("PAID");
    expect(dbOrder.stateKey).toBe("paid");

    // Confirming again is idempotent — the order is not settled a second time.
    const again = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transactionId}/confirm`,
      headers: { cookie: admin },
    });
    expect(again.statusCode).toBe(200);
    txn = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    expect(txn.status).toBe("CONFIRMED");
    dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentStatus).toBe("PAID");
    // Exactly one confirmed IN transaction for this order.
    expect(
      await prisma.paymentTransaction.count({
        where: { relatedType: "order", relatedId: order.id, status: "CONFIRMED" },
      }),
    ).toBe(1);
  });

  // #734 inverted the second half of this: the ATTEMPT still fails, but the
  // ORDER is released back to payable instead of being marked FAILED. A rejected
  // bank transfer is a reason to send another one, and `startPaymentForOrder`
  // refuses an order that is not PENDING — so failing it here locked the
  // customer out of the order they were trying to pay for.
  it("an admin can reject an offline payment (→ FAILED, order released to payable)", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    const { cookie, order } = await makePendingOrder("reject@x.com");
    const start = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    const transactionId = start.json().payment.transactionId as string;

    const reject = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transactionId}/reject`,
      headers: { cookie: admin },
      payload: { reason: "No funds received." },
    });
    expect(reject.statusCode).toBe(200);
    expect(reject.json().transaction.status).toBe("FAILED");
    const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.paymentStatus).toBe("PENDING");
    expect(dbOrder.paymentIntentId).toBeNull();
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events.map((e) => e.type)).toContain("payment_failed");
    expect(events.map((e) => e.type)).not.toContain("payment_abandoned");
  });

  it("refuses a receipt with no proof, a non-offline method, and an unknown method", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    // An online (Stripe) method for the not-offline case.
    await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie: admin },
      payload: { key: "card", title: "Card", providerKey: "stripe", currencyCodes: ["EUR"] },
    });
    const { cookie, order } = await makePendingOrder("neg@x.com");

    // A non-offline method → 422.
    const online = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "card" },
    });
    expect(online.statusCode).toBe(422);

    // An unknown method → 404.
    const unknown = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "ghost" },
    });
    expect(unknown.statusCode).toBe(404);

    // Start a real offline attempt, then a receipt with no proof → 400.
    await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    const empty = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment/receipt`,
      headers: { cookie },
      payload: {},
    });
    expect(empty.statusCode).toBe(422); // a ValidationError
  });

  it("confirming a transaction needs orders:manage (403 for an EDITOR)", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    const { cookie, order } = await makePendingOrder("perm@x.com");
    const start = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    const transactionId = start.json().payment.transactionId as string;

    const editor = await adminCookie("EDITOR");
    const denied = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transactionId}/confirm`,
      headers: { cookie: editor },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("🔴 the order points at the attempt that was PAID, so a refund reaches it (F-102)", async () => {
    // Each start mirrors its provider and reference onto the order, and
    // nothing mirrored the one that was confirmed: a transfer started first and
    // a card started after it left the order naming the card, the transfer was
    // confirmed, and the refund went to a card nobody charged.
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin);
    const { cookie, order } = await makePendingOrder("two-attempts@x.com");
    const transfer = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    const transferId = transfer.json().payment.transactionId as string;

    mockStripe.createPaymentIntent.mockResolvedValue({
      id: "pi_never_charged",
      clientSecret: "pi_never_charged_secret",
      status: "requires_payment_method",
    });
    const card = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });
    expect(card.statusCode, card.body).toBe(200);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentIntentId,
      "the premise: the later card attempt is the one the order names",
    ).toBe("pi_never_charged");

    const confirm = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${transferId}/confirm`,
      headers: { cookie: admin },
    });
    expect(confirm.statusCode, confirm.body).toBe(200);

    const paid = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(paid.paymentStatus).toBe("PAID");
    expect([paid.paymentProviderKey, paid.paymentIntentId]).toEqual([
      "offline",
      `offline:${transferId}`,
    ]);

    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/refund`,
      headers: { cookie: admin },
    });
    expect(
      mockStripe.refundPaymentIntent,
      "a refund of a transfer reached the card",
    ).not.toHaveBeenCalled();
  });

  it("🔴 a refused transfer can be sent again, and two transfer methods are two attempts (F-105)", async () => {
    const admin = await adminCookie("SUPER_ADMIN");
    await makeOfflineMethod(admin, "bank");
    await makeOfflineMethod(admin, "bank2");
    const { cookie, order } = await makePendingOrder("again@x.com");
    const start = (paymentMethodKey: string) =>
      app.inject({
        method: "POST",
        url: `/checkout/${order.id}/offline-payment`,
        headers: { cookie },
        payload: { paymentMethodKey },
      });

    const first = await start("bank");
    expect(first.statusCode).toBe(201);
    const firstId = first.json().payment.transactionId as string;
    // A double click is still one attempt.
    expect((await start("bank")).json().payment.transactionId).toBe(firstId);

    // Another method is another attempt, not the first method's row handed back.
    const other = await start("bank2");
    expect(other.statusCode).toBe(201);
    expect(other.json().payment.transactionId).not.toBe(firstId);

    const reject = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${firstId}/reject`,
      headers: { cookie: admin },
      payload: { reason: "No funds received." },
    });
    expect(reject.statusCode).toBe(200);

    const again = await start("bank");
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().payment.transactionId).not.toBe(firstId);
    const rows = await prisma.paymentTransaction.findMany({
      where: { relatedType: "order", relatedId: order.id },
      select: { methodKey: true, status: true },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toEqual([
      { methodKey: "bank", status: "FAILED" },
      { methodKey: "bank2", status: "PENDING" },
      { methodKey: "bank", status: "PENDING" },
    ]);
  });

  it("🔴 an outgoing attempt is not confirmed at the receipt desk (F-169)", async () => {
    // The desk confirms money that ARRIVED: a receipt is checked and the
    // payment is settled. An OUT row (a refund on its way back) went through
    // the same confirm, so a person's word recorded money leaving that nobody
    // sent, and the order's paidCents fell by it.
    const admin = await adminCookie("SUPER_ADMIN");
    const { order } = await makePendingOrder("out@x.com");
    const out = await prisma.paymentTransaction.create({
      data: {
        providerKey: "offline",
        direction: "OUT",
        amountMinor: 5000,
        currencyCode: "EUR",
        status: "PENDING",
        relatedType: "order",
        relatedId: order.id,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${out.id}/confirm`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.key).toBe("payment.outgoing_not_confirmable");
    const after = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: out.id } });
    expect(after.status).toBe("PENDING");
    const untouched = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([untouched.paymentStatus, untouched.stateKey]).toEqual(["PENDING", "pending_payment"]);
  });
});
