import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * An order paid at a gateway that has no refund, as every redirect gateway (#79):
 * the shop sends the money back by a transfer and records it, whether that is what
 * an edit left above the total, or the whole of an order cancelled or refunded.
 */
vi.mock("../../../src/lib/queue/queues.js", () => makeQueueMocks());
const gateway = vi.hoisted(() => ({ refund: vi.fn() }));
vi.mock("../../../src/modules/payments/public/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requirePaymentProvider: (key: string) => ({
    key,
    refund: (input: object) => gateway.refund({ key, ...input }) as unknown,
  }),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");

let app: FastifyInstance;
let cookie: string;
let buyer: { id: string; cookie: string };
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  cookie = (await asAdmin(app)).cookie!;
  const { id } = await prisma.user.create({ data: { email: "buyer@example.test" } });
  buyer = { id, cookie: `access_token=${app.jwt.sign({ userId: id })}` };
  gateway.refund.mockReset();
  gateway.refund.mockResolvedValue({ kind: "none" });
});

/** 1,000 paid for a bag of 400 and a repair of 600; the last payment is the order's own. */
async function paid(payments = [{ providerKey: "zarinpal", amountMinor: 1000 }]) {
  const { id } = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: buyer.id,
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
        providerRef: `${payment.providerKey}_${id}`,
        direction: "IN",
        currencyCode: "EUR",
        status: "CONFIRMED",
        confirmedAt: new Date(),
        relatedType: "order",
        relatedId: id,
        organizationId: ROOT_ORGANIZATION_ID,
        idempotencyKey: randomUUID(),
      },
    });
  }
  const own = payments.at(-1)!.providerKey;
  await prisma.order.update({
    where: { id },
    data: {
      stateKey: "paid",
      paymentStatus: "PAID",
      paidAt: new Date(),
      paidCents: 1000,
      paymentIntentId: `${own}_${id}`,
      paymentProviderKey: own,
    },
  });
  return id;
}
const MIXED = [
  { providerKey: "stripe", amountMinor: 300 },
  { providerKey: "zarinpal", amountMinor: 700 },
];
const desk = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/admin/orders/${url}`,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
const takeTheBag = async (id: string) => {
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id, title: "Bag" } });
  const res = await desk("DELETE", `${id}/lines/${line.id}`);
  expect(res.statusCode, res.body).toBe(200);
};
const giveBack = (id: string, amountCents: number, idempotencyKey: string = randomUUID()) =>
  desk("POST", `${id}/payments/returns`, {
    amountCents,
    method: "bank_transfer",
    reason: "Sent to their account.",
    bankRef: "TR-77",
    idempotencyKey,
  });
const excess = (id: string) => desk("POST", `${id}/payments/excess-refund`);
const refund = (id: string) => desk("POST", `${id}/refund`);
const cancel = (id: string) =>
  desk("PATCH", `${id}/status`, { status: "cancelled", reason: "Asked by phone" });
const page = async (id: string) => (await desk("GET", id)).json().order;
const attempts = (orderId: string) =>
  prisma.orderRefundAttempt.findMany({
    where: { orderId },
    orderBy: { claimedAt: "asc" },
    select: { outcome: true, amountMinor: true, pastTotalMinor: true, providerKey: true },
  });
const answer = (res: Awaited<ReturnType<typeof desk>>) => [res.statusCode, res.json().error?.key];
const NOTHING = {
  owedCents: 0,
  refundableCents: 0,
  gatewayRefundableCents: 0,
  handReturnableCents: 0,
};

describe("POST /admin/orders/{id}/payments/returns — an order paid at a gateway that has no refund", () => {
  it("🔴 what an edit left above the total is sent back and recorded once, and the order stays paid", async () => {
    const id = await paid();
    await takeTheBag(id);
    expect(await page(id)).toMatchObject({
      settlement: { refundableCents: 400, gatewayRefundableCents: 0, handReturnableCents: 400 },
      moneyByHand: { heldCents: 1000, dueCents: 400 },
    });
    const presses = await Promise.all([giveBack(id, 400, "one"), giveBack(id, 400, "one")]);
    expect(presses.map((res) => res.statusCode)).toEqual([201, 201]);
    expect(presses[0]!.json()).toEqual(presses[1]!.json());
    expect(await page(id)).toMatchObject({
      status: "paid",
      paymentStatus: "PAID",
      refundedCents: 400,
      settlement: NOTHING,
      moneyByHand: { heldCents: 600, dueCents: 0 },
    });
    // The transfer's reference is kept, and none of it is taken off the sale.
    expect(
      await prisma.paymentTransaction.findMany({ where: { relatedId: id, direction: "OUT" } }),
    ).toMatchObject([{ amountMinor: 400, bankRef: "TR-77", providerKey: "bank_transfer" }]);
    expect(await attempts(id)).toEqual([
      { outcome: "SUCCEEDED", amountMinor: 400, pastTotalMinor: 400, providerKey: "bank_transfer" },
    ]);
    expect(answer(await excess(id))).toEqual([409, "order_payment.no_excess_held"]);
  });

  it("🔴 two at one moment never return more than it holds", async () => {
    const id = await paid();
    const both = await Promise.all([giveBack(id, 600), giveBack(id, 600)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([201, 422]);
    // It is still paid, so the part returned is not asked for again.
    expect(await page(id)).toMatchObject({ refundedCents: 600, settlement: NOTHING });
    expect(answer(await giveBack(id, 401))).toEqual([422, "order_payment.return_exceeds_held"]);
  });

  it("🔴 refunded whole: refused with the way out, and it goes through once the money is recorded", async () => {
    const id = await paid();
    const early = await refund(id);
    expect(answer(early)).toEqual([422, "order.refund_return_by_hand_first"]);
    expect(early.json().error.message).toContain("10.00 of this payment");
    expect(await attempts(id)).toEqual([]);

    const back = await giveBack(id, 1000);
    expect(back.json()).toMatchObject({ paidCents: 0, status: "REFUNDED" });
    expect(await page(id)).toMatchObject({
      status: "refunded",
      paymentStatus: "REFUNDED",
      refundedCents: 1000,
      settlement: NOTHING,
      moneyByHand: { heldCents: 0, dueCents: 0 },
    });
    const mine = await app.inject({
      method: "GET",
      url: `/me/orders/${id}`,
      headers: { cookie: buyer.cookie },
    });
    expect(mine.json().order).toMatchObject({
      paymentStatus: "REFUNDED",
      refunds: [{ amountCents: 1000 }],
    });
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const revenue = await app.inject({
      method: "GET",
      url: `/admin/reports/commerce.revenue_over_time?from=${day(-1)}&to=${day(1)}`,
      headers: { cookie },
    });
    expect(revenue.json().rows).toMatchObject([{ refundedMinor: 1000, netMinor: 0 }]);
  });

  it("🔴 cancelled by its customer: cancelled, the money still due, and refunded once it is recorded", async () => {
    const id = await paid();
    const res = await app.inject({
      method: "POST",
      url: `/me/orders/${id}/cancel`,
      headers: { cookie: buyer.cookie },
      payload: { confirm: true },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await page(id)).toMatchObject({
      status: "cancelled",
      paymentStatus: "PAID",
      refundedCents: 0,
      moneyByHand: { heldCents: 1000, dueCents: 1000 },
    });
    expect(
      await prisma.orderEvent.findMany({
        where: { orderId: id, type: "refund_due" },
        select: { metadata: true },
      }),
    ).toEqual([{ metadata: { amountMinor: 1000 } }]);

    expect((await giveBack(id, 1000)).json()).toMatchObject({ status: "REFUNDED" });
    expect(await page(id)).toMatchObject({
      status: "cancelled",
      paymentStatus: "REFUNDED",
      refundedCents: 1000,
      moneyByHand: { heldCents: 0, dueCents: 0 },
    });
    expect(answer(await giveBack(id, 1))).toEqual([422, "order_payment.return_exceeds_held"]);
  });

  it("🔴 beside a card, each gives back its own part", async () => {
    const id = await paid(MIXED);
    await takeTheBag(id);
    expect((await page(id)).settlement).toMatchObject({
      refundableCents: 400,
      gatewayRefundableCents: 300,
      handReturnableCents: 100,
    });
    const both = await Promise.all([excess(id), giveBack(id, 100)]);
    expect(both.map((res) => res.statusCode)).toEqual([201, 201]);
    expect(gateway.refund.mock.calls).toMatchObject([[{ key: "stripe", amountMinor: 300 }]]);
    expect(await page(id)).toMatchObject({
      paymentStatus: "PAID",
      refundedCents: 400,
      settlement: NOTHING,
    });

    const cancelled = await paid(MIXED);
    expect((await cancel(cancelled)).statusCode).toBe(200);
    expect(gateway.refund).toHaveBeenCalledTimes(2);
    expect(await page(cancelled)).toMatchObject({
      paymentStatus: "PAID",
      refundedCents: 300,
      moneyByHand: { heldCents: 700, dueCents: 700 },
    });
    expect((await giveBack(cancelled, 700)).json()).toMatchObject({ status: "REFUNDED" });
  });

  it("🔴 raised again afterwards, the order owes what went back", async () => {
    const id = await paid();
    await takeTheBag(id);
    expect((await giveBack(id, 400)).statusCode).toBe(201);
    await prisma.order.update({
      where: { id },
      data: { totalCents: 850, paymentStatus: "PARTIALLY_PAID" },
    });
    expect((await page(id)).settlement).toMatchObject({ owedCents: 250, refundableCents: 0 });
  });

  it("🔴 a shop's own refund move without the guard does not say refunded while the gateway holds it", async () => {
    const id = await paid();
    const move = await prisma.orderTransition.findFirstOrThrow({ where: { key: "refund" } });
    await prisma.orderTransition.update({ where: { id: move.id }, data: { guardKeys: [] } });
    bustWorkflowCache();
    expect(answer(await refund(id))).toEqual([409, "order.refund_return_by_hand_first"]);
    expect(await page(id)).toMatchObject({ status: "paid", paymentStatus: "PAID" });
  });
});
