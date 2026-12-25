import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";

/**
 * Endpoint QA — the customer's refunds on their order: `refunds[]` on
 * `CustomerOrder`, read by GET /me/orders/{id}, GET /me/orders/ and
 * POST /orders/lookup, and absent from POST /orders/lookup/phone.
 * Scenarios: docs/endpoints/scenarios/orders/GET_me_orders_id.md (R1–R10)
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
const mockStripe = vi.hoisted(() => ({ refundPaymentIntent: vi.fn() }));
vi.mock("../../../src/lib/stripe/stripe.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/stripe/stripe.js")>()),
  ...mockStripe,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { giveSystemRole } = await import("../../helpers/actors.js");
const { RETURN_BY_HAND_REF } = await import("../../../src/services/order/money-by-hand.js");
const { makeCustomer, makeOrder, nextIp } = await import("./_fixtures.js");
const { walletApi } = await import("../../../src/modules/wallet/public/index.js");
const { CUSTOMER_ORDER_REFUND_FIELDS } =
  await import("../../../src/models/order/customer-order.fields.js");
const { refundOrderPayment } = await import("../../../src/services/order/refund-claim.js");
const { takeForAnOrder } = await import("../../../src/services/checkout/stripe-webhook.service.js");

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

/** The card payment the order was made with: what a gateway refund names. */
const paidWith = (orderId: string, userId: string) =>
  prisma.paymentTransaction.create({
    data: {
      providerKey: "stripe",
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
        method: { key: "stripe", label: expect.any(String) },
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
    // No payment on record: each refund still names the gateway it went through.
    expect(refunds.map((r) => r.method?.key)).toEqual(["stripe", "stripe"]);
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

  it("R9 200 — money given back by hand another way than it was paid is `other_method`, naming the way; the same way is `original_method`; a return is never the last payment", async () => {
    const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const desk = { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` };
    await prisma.paymentMethod.create({
      data: {
        key: "bank_transfer",
        title: "Bank transfer",
        providerKey: "offline",
        isOffline: true,
      },
    });
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const paid = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: desk,
      payload: { amountCents: order.totalCents, method: "bank_transfer" },
    });
    expect(paid.statusCode, paid.body).toBe(201);
    for (const [amountCents, method] of [
      [1_000, "cash"],
      [500, "bank_transfer"],
    ] as const) {
      const back = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/payments/returns`,
        headers: desk,
        payload: { amountCents, method, reason: "Returned at the counter." },
      });
      expect(back.statusCode, back.body).toBe(201);
    }

    const res = await read(customer, order.id);
    const body = res.json() as {
      order: {
        refunds: Refund[];
        lastPayment: { transactionId: string; method: { key: string } } | null;
      };
    };
    const incoming = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedId: order.id, direction: "IN" },
    });
    expect(
      body.order.refunds.map((r) => [r.amountCents, r.status, r.destination, r.method]),
    ).toEqual([
      [1_000, "succeeded", "other_method", { key: "cash", label: expect.any(String) }],
      [500, "succeeded", "original_method", { key: "bank_transfer", label: "Bank transfer" }],
    ]);
    // The last payment is the money that came in, never what went back.
    expect(body.order.lastPayment).toMatchObject({
      transactionId: incoming.id,
      method: { key: "bank_transfer" },
    });
  });

  it("R10 200 — each refund names its own way: a card refund stays the card when a later payment came by hand", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email, paid: true });
    const pay = (providerKey: string, providerRef: string | null, minutesAgo: number) =>
      prisma.paymentTransaction.create({
        data: {
          providerKey,
          amountMinor: 6_000,
          currencyCode: "EUR",
          status: "CONFIRMED",
          relatedType: "order",
          relatedId: order.id,
          userId: customer.id,
          providerRef,
          createdAt: at(minutesAgo),
          confirmedAt: at(minutesAgo),
        },
      });
    await pay("stripe", "pi_CARD", 60);
    const cash = await pay("cash", null, 50);
    await attempt(order.id, 2_000, "SUCCEEDED", 40, 0);
    await prisma.orderRefundAttempt.create({
      data: {
        orderId: order.id,
        outcome: "SUCCEEDED",
        amountMinor: 1_000,
        currencyCode: "EUR",
        refundedBeforeMinor: 2_000,
        providerKey: "cash",
        providerRef: `${RETURN_BY_HAND_REF}${cash.id}`,
        idempotencyKey: `refund:${RETURN_BY_HAND_REF}${cash.id}`,
        claimedAt: at(30),
        answeredAt: at(30),
        refundRefSource: "NONE",
      },
    });

    const refunds = await refundsOf(customer, order.id);
    expect(refunds.map((r) => [r.amountCents, r.destination, r.method?.key])).toEqual([
      [2_000, "original_method", "stripe"],
      [1_000, "original_method", "cash"],
    ]);
  });

  it("R11 200 🔴 — every way of refunding, one after another: the refunds add up to what the order says came back, the wallet's part included", async () => {
    // A €120 order: €20 from the wallet, €30 in cash at the desk, €70 by card.
    mockStripe.refundPaymentIntent.mockResolvedValue("re_ours");
    const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const desk = { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` };
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const paid = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments`,
      headers: desk,
      payload: { amountCents: 3_000, method: "cash" },
    });
    expect(paid.statusCode, paid.body).toBe(201);
    await prisma.order.update({
      where: { id: order.id },
      data: {
        stateKey: "paid",
        paymentStatus: "PAID",
        paymentIntentId: "pi_EVERY_WAY",
        paymentProviderKey: "stripe",
        walletAppliedCents: 2_000,
      },
    });
    const notice = (amountMinor: number | null) =>
      takeForAnOrder({
        providerKey: "stripe",
        kind: "refunded",
        providerRef: "pi_EVERY_WAY",
        metadata: {},
        amountMinor,
        currencyCode: "EUR",
      } as unknown as Parameters<typeof takeForAnOrder>[0]);
    const byHand = async (amountCents: number) => {
      const back = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/payments/returns`,
        headers: desk,
        payload: { amountCents, method: "cash", reason: "Returned at the counter." },
      });
      expect(back.statusCode, back.body).toBe(201);
    };
    /** What the order says came back, and what the customer's refunds add up to. */
    const balance = async () => {
      const [row, refunds, credits] = await Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: order.id } }),
        refundsOf(customer, order.id),
        prisma.walletLedgerEntry.aggregate({
          // Every credit about the order, read apart from the customer view's
          // own query: the only ones this order can have are its refunds.
          where: { referenceType: "order", referenceId: order.id, direction: "CREDIT" },
          _sum: { amountMinor: true },
        }),
      ]);
      const wallet = Number(credits._sum.amountMinor ?? 0);
      return {
        refunded: row.refundedCents,
        orderSays: row.refundedCents + wallet,
        refundsAddUpTo: refunds.reduce((total, r) => total + r.amountCents, 0),
      };
    };
    const steps: [string, () => Promise<unknown>, number][] = [
      ["a claim of €10 through the gateway", () => refundOrderPayment(order.id, 1_000), 1_000],
      ["€15 more from the gateway's dashboard (its total €25)", () => notice(2_500), 2_500],
      ["the same notice again", () => notice(2_500), 2_500],
      ["€10 of the cash back by hand", () => byHand(1_000), 3_500],
      ["the rest of the card from the dashboard, no amount named", () => notice(null), 8_000],
      // The last of the card's part back: the order moves to refunded, and that
      // move gives the wallet's €20 back to the wallet.
      ["the last €20 of cash back by hand", () => byHand(2_000), 10_000],
      [
        "the wallet's €20 asked for again, given once",
        () => toWallet(customer.id, order.id, 2_000),
        10_000,
      ],
    ];
    for (const [step, run, refunded] of steps) {
      await run();
      const now = await balance();
      expect(now.refunded, step).toBe(refunded);
      expect(now.refundsAddUpTo, step).toBe(now.orderSays);
    }
    expect((await balance()).orderSays).toBe(12_000);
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
