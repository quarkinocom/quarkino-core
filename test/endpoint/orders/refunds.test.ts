import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";

/**
 * Endpoint QA — the customer's refunds on their order: `refunds[]` on
 * `CustomerOrder`, read by GET /me/orders/{id}, GET /me/orders/ and
 * POST /orders/lookup, and absent from POST /orders/lookup/phone.
 * Scenarios: docs/endpoints/scenarios/orders/GET_me_orders_id.md (R1–R8)
 *
 * 🔒 A refund attempt row carries the gateway's references, the idempotency
 * key, the refusal in the gateway's words, the operator who resolved it and
 * what they wrote. R6 plants every one of them and asserts none reaches any of
 * the three bodies: the customer's refund is an allow-list
 * (`CUSTOMER_ORDER_REFUND_FIELDS`), F-065's rule for the order itself.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { makeCustomer, makeOrder, nextIp } = await import("./_fixtures.js");
const { walletApi } = await import("../../../src/modules/wallet/public/index.js");
const { CUSTOMER_ORDER_REFUND_FIELDS } =
  await import("../../../src/models/order/customer-order.fields.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  // The wallet a store-credit refund lands in is held in a known currency.
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

interface Refund {
  amountCents: number;
  currency: string;
  at: string;
  status: string;
  destination: string;
  method: { key: string; label: string } | null;
}

const read = (customer: Customer, id: string) =>
  app.inject({ method: "GET", url: `/me/orders/${id}`, headers: { cookie: customer.cookie } });
const refundsOf = async (customer: Customer, id: string): Promise<Refund[]> => {
  const res = await read(customer, id);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { order: { refunds: Refund[] } }).order.refunds;
};

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

/** A refund attempt with every column a customer must never read filled in. */
const attempt = (
  orderId: string,
  amountMinor: number,
  outcome: "PENDING" | "SUCCEEDED" | "FAILED" | "ERROR",
  minutesAgo: number,
  refundedBeforeMinor = 0,
) =>
  prisma.orderRefundAttempt.create({
    data: {
      orderId,
      outcome,
      amountMinor,
      currencyCode: "EUR",
      refundedBeforeMinor,
      providerKey: "stripe",
      providerRef: "pi_GATEWAY_PAYMENT_REF",
      refundRef: outcome === "SUCCEEDED" ? "re_GATEWAY_REFUND_REF" : null,
      refundRefSource: outcome === "SUCCEEDED" ? "GATEWAY" : null,
      failureReason: outcome === "FAILED" ? "GATEWAY_SAID_NO_CARD_EXPIRED" : null,
      idempotencyKey: `IDEMPOTENCY_KEY_${orderId}_${refundedBeforeMinor}`,
      claimedAt: at(minutesAgo),
      answeredAt: outcome === "SUCCEEDED" || outcome === "FAILED" ? at(minutesAgo) : null,
      resolvedByActorId: outcome === "ERROR" ? "OPERATOR_ID_WHO_RESOLVED" : null,
      resolutionNote: outcome === "ERROR" ? "OPERATOR TYPED: customer was rude on the phone" : null,
    },
  });

/** The payment the order was made with: what `original_method` names. */
const paidWith = (orderId: string, userId: string) =>
  prisma.paymentTransaction.create({
    data: {
      providerKey: "offline",
      amountMinor: 12_000,
      currencyCode: "EUR",
      status: "CONFIRMED",
      relatedType: "order",
      relatedId: orderId,
      userId,
      trackingCode: "PAY-1",
      providerRef: "secret-payment-ref",
      confirmedAt: new Date(),
    },
  });

const toWallet = (userId: string, orderId: string, amountMinor: number) =>
  walletApi.credit({
    owner: { userId },
    currencyCode: "EUR",
    amountMinor,
    kind: "order_refund",
    reference: { type: "order", id: orderId },
    idempotencyKey: `wallet-refund:order:${orderId}`,
  });

describe("GET /me/orders/{id} — the refunds a customer reads on their order", () => {
  it("R1 200 — no refund at all is an empty array, present on the page, the list and the email lookup", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    expect(await refundsOf(customer, order.id)).toEqual([]);

    const listed = await app.inject({
      method: "GET",
      url: "/me/orders/",
      headers: { cookie: customer.cookie },
    });
    expect((listed.json() as { orders: { refunds: unknown }[] }).orders[0]!.refunds).toEqual([]);

    const looked = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      remoteAddress: nextIp(),
      payload: { orderNumber: order.orderNumber, email: customer.email },
    });
    expect(looked.statusCode, looked.body).toBe(200);
    expect((looked.json() as { order: { refunds: unknown } }).order.refunds).toEqual([]);
  });

  it("R2 200 — a partial refund to the way it was paid, with the method's key and name", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await paidWith(order.id, customer.id);
    const row = await attempt(order.id, 3_000, "SUCCEEDED", 5);

    const refunds = await refundsOf(customer, order.id);
    expect(refunds).toEqual([
      {
        amountCents: 3_000,
        currency: "EUR",
        at: row.answeredAt!.toISOString(),
        status: "succeeded",
        destination: "original_method",
        method: { key: "offline", label: expect.any(String) },
      },
    ]);
    expect(refunds[0]!.method!.label.length).toBeGreaterThan(0);
    // Exactly the allow-list, nothing beside it.
    expect(Object.keys(refunds[0]!).sort()).toEqual([...CUSTOMER_ORDER_REFUND_FIELDS].sort());
  });

  it("R3 200 — two partial refunds, oldest first; one the gateway refused is not listed", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await attempt(order.id, 2_000, "SUCCEEDED", 30, 0);
    await attempt(order.id, 1_000, "FAILED", 20, 2_000);
    await attempt(order.id, 1_500, "SUCCEEDED", 10, 2_000);

    const refunds = await refundsOf(customer, order.id);
    expect(refunds.map((r) => [r.amountCents, r.status, r.destination])).toEqual([
      [2_000, "succeeded", "original_method"],
      [1_500, "succeeded", "original_method"],
    ]);
    // No payment on record: the method is not known, and says so.
    expect(refunds.map((r) => r.method)).toEqual([null, null]);
  });

  it("R4 200 — a refund to the wallet is `wallet`, succeeded, with no method", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await paidWith(order.id, customer.id);
    await toWallet(customer.id, order.id, 4_000);

    expect(await refundsOf(customer, order.id)).toEqual([
      {
        amountCents: 4_000,
        currency: "EUR",
        at: expect.any(String),
        status: "succeeded",
        destination: "wallet",
        method: null,
      },
    ]);
  });

  it("R5 200 — a refund still pending, and one nobody heard back from, both read `pending`", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    const pending = await attempt(order.id, 2_500, "PENDING", 3, 0);
    await attempt(order.id, 500, "ERROR", 1, 2_500);

    const refunds = await refundsOf(customer, order.id);
    expect(refunds.map((r) => r.status)).toEqual(["pending", "pending"]);
    // A pending refund is dated when it was asked for.
    expect(refunds[0]!.at).toBe(pending.claimedAt.toISOString());
  });

  it("R6 200 🔒 — no gateway reference, key, refusal, operator id or operator's words reach any body", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    await paidWith(order.id, customer.id);
    await attempt(order.id, 1_000, "SUCCEEDED", 30, 0);
    await attempt(order.id, 1_000, "FAILED", 20, 1_000);
    await attempt(order.id, 1_000, "ERROR", 10, 1_000);

    const bodies = [
      (await read(customer, order.id)).body,
      (
        await app.inject({
          method: "GET",
          url: "/me/orders/",
          headers: { cookie: customer.cookie },
        })
      ).body,
      (
        await app.inject({
          method: "POST",
          url: "/orders/lookup",
          remoteAddress: nextIp(),
          payload: { orderNumber: order.orderNumber, email: customer.email },
        })
      ).body,
    ];
    for (const body of bodies) {
      for (const planted of [
        "pi_GATEWAY_PAYMENT_REF",
        "re_GATEWAY_REFUND_REF",
        "GATEWAY_SAID_NO_CARD_EXPIRED",
        "IDEMPOTENCY_KEY_",
        "OPERATOR_ID_WHO_RESOLVED",
        "customer was rude",
        "secret-payment-ref",
      ]) {
        expect(body, planted).not.toContain(planted);
      }
      expect(body).toContain('"refunds":[');
    }
  });

  it("R7 200 — the phone lookup's answer has no `refunds`", async () => {
    const order = await makeOrder({ email: "guest-r7@example.test", phone: "+393331234567" });
    await attempt(order.id, 1_000, "SUCCEEDED", 5);
    const res = await app.inject({
      method: "POST",
      url: "/orders/lookup/phone",
      remoteAddress: nextIp(),
      payload: { orderNumber: order.orderNumber, phone: "+393331234567" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const answer = res.json() as { order: Record<string, unknown> };
    expect(answer.order).not.toHaveProperty("refunds");
    expect(res.body).not.toContain("refunds");
  });

  it("R8 200 — a page of orders reads its refunds in one query each, whatever the page holds", async () => {
    const customer = await makeCustomer(app);
    for (let i = 0; i < 4; i++) {
      const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
      await attempt(order.id, 1_000 + i, "SUCCEEDED", 10 + i);
      await toWallet(customer.id, order.id, 500 + i);
    }
    const attempts = vi.spyOn(prisma.orderRefundAttempt, "findMany");
    const credits = vi.spyOn(prisma.walletLedgerEntry, "findMany");

    const res = await app.inject({
      method: "GET",
      url: "/me/orders/",
      headers: { cookie: customer.cookie },
    });
    expect(res.statusCode).toBe(200);
    const orders = (res.json() as { orders: { refunds: Refund[] }[] }).orders;
    expect(orders).toHaveLength(4);
    for (const order of orders) {
      expect(order.refunds.map((r) => r.destination).sort()).toEqual(["original_method", "wallet"]);
    }
    expect(attempts).toHaveBeenCalledTimes(1);
    expect(credits).toHaveBeenCalledTimes(1);
  });
});
