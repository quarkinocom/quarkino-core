import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * `POST /admin/orders/{id}/payments/excess-refund` (#79): an order paid by card
 * whose total an edit brought down gives back what is above it, and stays paid.
 */
vi.mock("../../../src/lib/queue/queues.js", () => makeQueueMocks());
const gateway = vi.hoisted(() => ({ refund: vi.fn() }));
vi.mock("../../../src/modules/payments/public/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requirePaymentProvider: () => ({ key: "stripe", refund: gateway.refund }),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asOperatorIn } = await import("../../helpers/actors.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  cookie = (await asAdmin(app)).cookie!;
  gateway.refund.mockReset();
  gateway.refund.mockResolvedValue({ kind: "none" });
});

/** 1,000 paid, by one gateway or in cash beside it, for a bag of 400 and a repair of 600. */
async function paid(payments: { providerKey: string; amountMinor: number }[]) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 1000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 1000,
    netCents: 1000,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [
      { title: "Bag", reference: "R-1", unitPriceCents: 400, kind: "SERVICE" },
      { title: "Repair", reference: "R-2", unitPriceCents: 600, kind: "SERVICE" },
    ],
  });
  for (const payment of payments) {
    await prisma.paymentTransaction.create({
      data: {
        ...payment,
        providerRef: payment.providerKey === "cash" ? null : `pi_${order.id}`,
        direction: "IN",
        currencyCode: "EUR",
        status: "CONFIRMED",
        confirmedAt: new Date(),
        relatedType: "order",
        relatedId: order.id,
        organizationId: ROOT_ORGANIZATION_ID,
        idempotencyKey: randomUUID(),
      },
    });
  }
  const card = payments.find((payment) => payment.providerKey !== "cash");
  await prisma.order.update({
    where: { id: order.id },
    data: {
      stateKey: "paid",
      paymentStatus: "PAID",
      paidAt: new Date(),
      paidCents: 1000,
      ...(card ? { paymentIntentId: `pi_${order.id}`, paymentProviderKey: card.providerKey } : {}),
    },
  });
  return order.id;
}
const card = (amountMinor = 1000) => ({ providerKey: "stripe", amountMinor });

async function take(id: string, title: string) {
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id, title } });
  const res = await app.inject({
    method: "DELETE",
    url: `/admin/orders/${id}/lines/${line.id}`,
    headers: { cookie },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().settlement;
}
const giveBack = (id: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: `/admin/orders/${id}/payments/excess-refund`,
    headers: { cookie, ...headers },
  });
const page = async (id: string) =>
  (await app.inject({ method: "GET", url: `/admin/orders/${id}`, headers: { cookie } })).json()
    .order;
const refusal = (res: Awaited<ReturnType<typeof giveBack>>) => [
  res.statusCode,
  res.json().error?.key,
];
const sent = () =>
  gateway.refund.mock.calls.map(([call]) => (call as { amountMinor: number }).amountMinor);

describe("POST /admin/orders/{id}/payments/excess-refund — what an edit left above the total", () => {
  it("🔴 S1 goes back through the gateway, and the order stays paid", async () => {
    const id = await paid([card()]);
    expect(await take(id, "Bag")).toEqual({
      owedCents: 0,
      refundableCents: 400,
      gatewayRefundableCents: 400,
    });
    const res = await giveBack(id);
    expect(res.statusCode, res.body).toBe(201);
    const square = { owedCents: 0, refundableCents: 0, gatewayRefundableCents: 0 };
    expect(res.json()).toEqual({ amountCents: 400, status: "PAID", settlement: square });
    expect(sent()).toEqual([400]);
    expect(await page(id)).toMatchObject({
      status: "paid",
      paymentStatus: "PAID",
      totalCents: 600,
      refundedCents: 400,
      settlement: square,
      refunds: [{ amountCents: 400 }],
    });
    const list = await app.inject({ method: "GET", url: "/admin/orders/", headers: { cookie } });
    expect(list.json().orders).toMatchObject([{ id, refundedCents: 400 }]);
    expect(await prisma.orderRefundAttempt.findMany()).toMatchObject([
      { amountMinor: 400, pastTotalMinor: 400, outcome: "SUCCEEDED" },
    ]);
    expect(
      await prisma.orderEvent.findMany({ where: { orderId: id, type: "excess_refunded" } }),
    ).toMatchObject([{ metadata: { amountMinor: 400 } }]);
    expect(
      await prisma.auditLog.findMany({ where: { action: "order.excess_refunded" } }),
    ).toMatchObject([{ targetId: id, metadata: { amountCents: 400 } }]);
  });

  it("🔴 S2 a second press, and two at one moment, send it once", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    const both = await Promise.all([giveBack(id), giveBack(id)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([201, 409]);
    const again = await giveBack(id);
    expect([again.statusCode, again.json().error.key]).toEqual([
      409,
      "order_payment.no_excess_held",
    ]);
    expect(sent()).toEqual([400]);
  });

  it("🔴 S3 the same Idempotency-Key is answered with the first answer", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    const key = { "idempotency-key": randomUUID() };
    const first = await giveBack(id, key);
    const second = await giveBack(id, key);
    expect([second.statusCode, second.json()]).toEqual([201, first.json()]);
    expect(sent()).toEqual([400]);
  });

  it("🔴 S4 what is held by hand is not the gateway's to give back", async () => {
    const id = await paid([card(300), { providerKey: "cash", amountMinor: 700 }]);
    expect(await take(id, "Bag")).toMatchObject({
      refundableCents: 400,
      gatewayRefundableCents: 300,
    });
    expect((await giveBack(id)).json()).toMatchObject({
      amountCents: 300,
      settlement: { refundableCents: 100, gatewayRefundableCents: 0 },
    });
  });

  it("🔴 S5 a gateway that gives nothing back is not asked", async () => {
    const id = await paid([{ providerKey: "zarinpal", amountMinor: 1000 }]);
    expect(await take(id, "Bag")).toMatchObject({
      refundableCents: 400,
      gatewayRefundableCents: 0,
    });
    expect(refusal(await giveBack(id))).toEqual([409, "order_payment.no_excess_held"]);
    expect(sent()).toEqual([]);
    // Nor can the desk write it down: only money taken by hand is given back by hand.
    const byHand = await app.inject({
      method: "POST",
      url: `/admin/orders/${id}/payments/returns`,
      headers: { cookie },
      payload: { amountCents: 400, method: "cash", reason: "Given back in cash." },
    });
    expect(refusal(byHand)).toEqual([422, "order_payment.return_exceeds_held"]);
  });

  it("🔴 S11 pressed while another refund of the order is at the gateway: it says so", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    let answer!: () => void;
    gateway.refund.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ kind: "none" }))),
    );
    const first = giveBack(id);
    await vi.waitFor(() => expect(sent()).toEqual([400]));
    const second = await giveBack(id);
    answer();
    expect(refusal(second)).toEqual([409, "refund_resolution.attempt_in_flight"]);
    expect((await first).statusCode).toBe(201);
    expect(sent()).toEqual([400]);
  });

  it("🔴 S12 no state refuses it: a shipped order gives back; one refunded or cancelled holds nothing", async () => {
    const shipped = await paid([card()]);
    await take(shipped, "Bag");
    await prisma.order.update({ where: { id: shipped }, data: { stateKey: "shipped" } });
    expect((await giveBack(shipped)).statusCode).toBe(201);
    for (const status of ["refunded", "cancelled"]) {
      const id = await paid([card()]);
      await take(id, "Bag");
      const moved = await app.inject({
        method: "PATCH",
        url: `/admin/orders/${id}/status`,
        headers: { cookie },
        payload: { status, reason: "Asked by phone" },
      });
      expect(moved.statusCode, moved.body).toBe(200);
      expect(refusal(await giveBack(id)), status).toEqual([409, "order_payment.no_excess_held"]);
    }
  });

  it("🔴 S6 raised again afterwards, the order owes what went back", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    await giveBack(id);
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "S", slug: "s", status: "PUBLISHED", data: {} },
    });
    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/${id}/lines`,
      headers: { cookie },
      payload: { productEntryId: entry.id, title: "S", unitPriceCents: 250, kind: "SERVICE" },
    });
    expect(res.json().settlement).toEqual({
      owedCents: 250,
      refundableCents: 0,
      gatewayRefundableCents: 0,
    });
  });

  it("🔴 S7 refused by the gateway: nothing is counted, and it may be asked again", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    gateway.refund.mockRejectedValueOnce(new Error("Your card issuer refused the refund."));
    const refused = await giveBack(id);
    expect(refusal(refused)).toEqual([502, "order_payment.refund_refused"]);
    expect(refused.body, "the gateway's words are not for the answer").not.toContain("issuer");
    expect(await page(id)).toMatchObject({
      refundedCents: 0,
      settlement: { gatewayRefundableCents: 400 },
    });
    expect((await giveBack(id)).statusCode).toBe(201);
  });

  it("🔴 S10 no answer from the gateway: nobody knows, and nothing more is sent until it is decided", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    gateway.refund.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(refusal(await giveBack(id))).toEqual([502, "order_payment.refund_unanswered"]);
    expect(refusal(await giveBack(id))).toEqual([409, "refund_resolution.attempt_unanswered"]);
    expect(sent()).toEqual([400]);
  });

  it("🔴 the refund of the whole order says the same", async () => {
    const id = await paid([card()]);
    const refund = () =>
      app.inject({ method: "POST", url: `/admin/orders/${id}/refund`, headers: { cookie } });
    gateway.refund.mockRejectedValueOnce(new Error("Your card issuer refused the refund."));
    expect(refusal(await refund())).toEqual([502, "order_payment.refund_refused"]);
    gateway.refund.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(refusal(await refund())).toEqual([502, "order_payment.refund_unanswered"]);
    expect(await page(id)).toMatchObject({ status: "paid", paymentStatus: "PAID" });
  });

  it("S8 an order with nothing above its total, and an unknown one", async () => {
    const id = await paid([card()]);
    expect((await giveBack(id)).statusCode).toBe(409);
    expect((await giveBack("nope")).statusCode).toBe(404);
    expect(sent()).toEqual([]);
  });

  it("🔒 S9 asks the right of the refund, in the order's organisation", async () => {
    const id = await paid([card()]);
    await take(id, "Bag");
    const without = await asAdminWithout(app, "orders:manage");
    expect((await giveBack(id, { cookie: without.cookie! })).statusCode).toBe(403);
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    const theirs = await asOperatorIn(app, other, ["orders:manage"]);
    expect((await giveBack(id, theirs.headers)).statusCode).toBe(404);
    expect((await giveBack(id, { cookie: "" })).statusCode).toBe(401);
    expect((await giveBack(id, { cookie: "access_token=not-a-jwt" })).statusCode).toBe(401);
    expect(sent()).toEqual([]);
  });
});
