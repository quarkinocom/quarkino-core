import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the operator's refunds on an order: `refunds[]` on
 * `AdminOrder`, read by GET /admin/orders/{id} and answered by
 * POST /admin/orders/{id}/handover, and absent from the list.
 * Scenarios: docs/endpoints/scenarios/admin-orders/GET_admin_orders_id.md (R1–R7)
 *
 * The customer's `refunds` are told by test/endpoint/orders/refunds.test.ts.
 * What this file adds is that the two agree (R3), and that what only an
 * operator may know is on this read alone.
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
const { asAdmin, asOperatorIn } = await import("../../helpers/actors.js");
const { makeCustomer, makeOrder } = await import("../orders/_fixtures.js");
const { walletApi } = await import("../../../src/modules/wallet/public/index.js");
const { CUSTOMER_ORDER_REFUND_FIELDS, pickFields } =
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
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

type Refund = Record<(typeof CUSTOMER_ORDER_REFUND_FIELDS)[number], unknown> & {
  id: string | null;
  outcome: string | null;
  source: string | null;
  reference: string | null;
  failureReason: string | null;
  transactionId: string | null;
  recordedByActorId: string | null;
  resolvedByActorId: string | null;
};

const get = async (url: string, cookie: string) => {
  const res = await app.inject({ method: "GET", url, headers: { cookie } });
  expect(res.statusCode, res.body).toBe(200);
  return res;
};
const refundsAt = async (url: string, cookie: string) =>
  ((await get(url, cookie)).json() as { order: { refunds: Refund[] } }).order.refunds;

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

/** An attempt with the two things no answer may carry: what WE sent the gateway. */
const attempt = (orderId: string, amountMinor: number, minutesAgo: number, over: object) =>
  prisma.orderRefundAttempt.create({
    data: {
      orderId,
      amountMinor,
      currencyCode: "EUR",
      refundedBeforeMinor: minutesAgo,
      providerKey: "stripe",
      providerRef: "pi_WHAT_WE_SENT",
      idempotencyKey: `KEY_WE_SENT_${minutesAgo}`,
      claimedAt: at(minutesAgo),
      ...over,
    },
  });

/** A paid order with one refund of every kind, and the operator who worked it. */
async function everyKind() {
  const operator = await asAdmin(app);
  const customer = await makeCustomer(app);
  const order = await makeOrder({ userId: customer.id, email: customer.email });
  const desk = async (path: string, payload: object) => {
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}${path}`,
      headers: { cookie: operator.cookie },
      payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { transactionId: string };
  };
  await desk("/payments", { amountCents: 3_000, method: "cash" });
  await prisma.order.update({
    where: { id: order.id },
    data: {
      stateKey: "paid",
      paymentStatus: "PAID",
      paymentIntentId: "pi_WHAT_WE_SENT",
      paymentProviderKey: "stripe",
    },
  });
  const answered = await attempt(order.id, 100, 60, {
    outcome: "SUCCEEDED",
    answeredAt: at(60),
    refundRef: "re_gateway",
    refundRefSource: "GATEWAY",
  });
  const refused = await attempt(order.id, 200, 50, {
    outcome: "FAILED",
    answeredAt: at(50),
    failureReason: "The card has expired.",
  });
  const unanswered = await attempt(order.id, 300, 40, { outcome: "ERROR" });
  const waiting = await attempt(order.id, 400, 30, { outcome: "PENDING" });
  const decided = await attempt(order.id, 500, 20, {
    outcome: "SUCCEEDED",
    resolvedAt: at(20),
    resolvedByActorId: operator.id,
    resolutionNote: "Seen on the statement.",
    refundRef: "re_typed",
    refundRefSource: "OPERATOR",
  });
  const announced = await attempt(order.id, 600, 10, {
    outcome: "SUCCEEDED",
    answeredAt: at(10),
    refundRefSource: "NOTICE",
  });
  const { transactionId } = await desk("/payments/returns", {
    amountCents: 700,
    method: "cash",
    reason: "Returned at the counter.",
  });
  await walletApi.credit({
    owner: { userId: customer.id },
    currencyCode: "EUR",
    amountMinor: 800,
    kind: "order_refund",
    reference: { type: "order", id: order.id },
    idempotencyKey: `wallet-refund:order:${order.id}`,
  });
  return {
    operator,
    customer,
    order,
    transactionId,
    attempts: { answered, refused, unanswered, waiting, decided, announced },
  };
}

describe("GET /admin/orders/{id} — the refunds an operator reads on an order", () => {
  it("R1 200 — an order with none answers an empty array", async () => {
    const operator = await asAdmin(app);
    const order = await makeOrder({ paid: true });
    expect(await refundsAt(`/admin/orders/${order.id}`, operator.cookie)).toEqual([]);
  });

  it("R2 200 — every kind, oldest first, each with how it is known, its reference, its refusal and who", async () => {
    const { operator, order, attempts, transactionId } = await everyKind();
    const refunds = await refundsAt(`/admin/orders/${order.id}`, operator.cookie);
    const nothing = {
      reference: null,
      failureReason: null,
      transactionId: null,
      recordedByActorId: null,
      resolvedByActorId: null,
    };
    expect(refunds.map(({ at: _at, currency: _c, method: _m, ...rest }) => rest)).toEqual([
      {
        ...nothing,
        amountCents: 100,
        status: "succeeded",
        destination: "original_method",
        id: attempts.answered.id,
        outcome: "SUCCEEDED",
        source: "GATEWAY",
        reference: "re_gateway",
      },
      {
        ...nothing,
        amountCents: 200,
        status: "failed",
        destination: "original_method",
        id: attempts.refused.id,
        outcome: "FAILED",
        source: null,
        failureReason: "The card has expired.",
      },
      {
        ...nothing,
        amountCents: 300,
        status: "pending",
        destination: "original_method",
        id: attempts.unanswered.id,
        outcome: "ERROR",
        source: null,
      },
      {
        ...nothing,
        amountCents: 400,
        status: "pending",
        destination: "original_method",
        id: attempts.waiting.id,
        outcome: "PENDING",
        source: null,
      },
      {
        ...nothing,
        amountCents: 500,
        status: "succeeded",
        destination: "original_method",
        id: attempts.decided.id,
        outcome: "SUCCEEDED",
        source: "OPERATOR",
        reference: "re_typed",
        resolvedByActorId: operator.id,
      },
      {
        ...nothing,
        amountCents: 600,
        status: "succeeded",
        destination: "original_method",
        id: attempts.announced.id,
        outcome: "SUCCEEDED",
        source: "NOTICE",
      },
      {
        ...nothing,
        amountCents: 700,
        status: "succeeded",
        destination: "original_method",
        id: expect.any(String),
        outcome: "SUCCEEDED",
        source: "BY_HAND",
        transactionId,
        recordedByActorId: operator.id,
      },
      {
        ...nothing,
        amountCents: 800,
        status: "succeeded",
        destination: "wallet",
        id: null,
        outcome: null,
        source: null,
      },
    ]);
  });

  it("R3 200 🔴 — the customer's refunds are the operator's less the refused, field for field, and nothing more", async () => {
    const { operator, customer, order } = await everyKind();
    const theirs = await refundsAt(`/me/orders/${order.id}`, customer.cookie);
    const ours = await refundsAt(`/admin/orders/${order.id}`, operator.cookie);
    expect(theirs).toHaveLength(7);
    expect(theirs).toEqual(
      ours
        .filter((refund) => refund.status !== "failed")
        .map((refund) => pickFields(refund, CUSTOMER_ORDER_REFUND_FIELDS)),
    );
  });

  it("R4 200 🔒 — what we sent the gateway reaches no operator either", async () => {
    const { operator, order } = await everyKind();
    const { body } = await get(`/admin/orders/${order.id}`, operator.cookie);
    expect(body).toContain("re_gateway");
    expect(body).not.toContain("KEY_WE_SENT");
    const { order: read } = JSON.parse(body) as { order: { refunds: Refund[] } };
    expect(JSON.stringify(read.refunds)).not.toContain("pi_WHAT_WE_SENT");
  });

  it("R5 200 — a refund of ours, and one from the gateway's own site, by the paths that write them", async () => {
    mockStripe.refundPaymentIntent.mockResolvedValue("re_ours");
    const operator = await asAdmin(app);
    const order = await makeOrder({ paid: true });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: "pi_REAL", paymentProviderKey: "stripe" },
    });
    await refundOrderPayment(order.id, 1_000);
    await takeForAnOrder({
      providerKey: "stripe",
      kind: "refunded",
      providerRef: "pi_REAL",
      metadata: {},
      amountMinor: 2_500,
      currencyCode: "EUR",
    } as unknown as Parameters<typeof takeForAnOrder>[0]);
    const refunds = await refundsAt(`/admin/orders/${order.id}`, operator.cookie);
    expect(refunds.map((r) => [r.amountCents, r.source, r.reference])).toEqual([
      [1_000, "GATEWAY", "re_ours"],
      [1_500, "NOTICE", null],
    ]);
  });

  it("R6 200 — a return whose event does not name it says nobody, never a guess", async () => {
    const { operator, order, transactionId } = await everyKind();
    const event = await prisma.orderEvent.findFirstOrThrow({
      where: { orderId: order.id, type: "payment_returned" },
    });
    const { transactionId: _dropped, ...before } = event.metadata as Record<string, string>;
    await prisma.orderEvent.update({ where: { id: event.id }, data: { metadata: before } });
    const refunds = await refundsAt(`/admin/orders/${order.id}`, operator.cookie);
    expect(refunds.find((r) => r.source === "BY_HAND")).toMatchObject({
      transactionId,
      recordedByActorId: null,
    });
  });

  it("R7 403, 404 🔒 — the order's own right, in the organisation that holds it; nothing is read for anybody else", async () => {
    const { order } = await everyKind();
    const org = await prisma.organization.create({ data: { key: "other-shop", name: "Other" } });
    const reads = vi.spyOn(prisma.orderRefundAttempt, "findMany");
    const editor = await asAdmin(app, ["content:manage"]);
    const stranger = await asOperatorIn(app, org, ["orders:manage"]);
    const ask = (cookie: string, headers = {}) =>
      app.inject({
        method: "GET",
        url: `/admin/orders/${order.id}`,
        headers: { cookie, ...headers },
      });
    expect((await ask(editor.cookie!)).statusCode).toBe(403);
    const other = await ask(stranger.cookie!, { "x-organization": org.key });
    expect(other.statusCode, other.body).toBe(404);
    expect(reads).not.toHaveBeenCalled();
  });
});

describe("the other answers that carry an order", () => {
  it("R8 200 — the handover answers the same refunds", async () => {
    const { operator, order } = await everyKind();
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie: operator.cookie },
      payload: { handedOverTo: "Ada" },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { order: { refunds: Refund[] } }).order.refunds).toEqual(
      await refundsAt(`/admin/orders/${order.id}`, operator.cookie),
    );
  });

  it("R9 200 — the list has none, and reads none", async () => {
    const { operator } = await everyKind();
    const reads = vi.spyOn(prisma.orderRefundAttempt, "findMany");
    const res = await get("/admin/orders/", operator.cookie!);
    const { orders } = res.json() as { orders: object[] };
    expect(orders).toHaveLength(1);
    expect(orders[0]).not.toHaveProperty("refunds");
    expect(reads).not.toHaveBeenCalled();
  });
});
