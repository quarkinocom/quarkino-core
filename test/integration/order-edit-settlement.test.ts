import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * What an edit of a placed order does to what is paid and owed (#79).
 *
 * The workflow is the shipped one without its invoice: an invoiced order refuses
 * an edit of its amount, and most of these begin with a paid one.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notifications/notify.js")>()),
  notify: vi.fn(() =>
    Promise.resolve({ accepted: 0, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 }),
  ),
}));
const gateway = vi.hoisted(() => ({ refund: vi.fn() }));
vi.mock("../../src/modules/payments/public/index.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, requirePaymentProvider: () => ({ key: "stripe", refund: gateway.refund }) };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { driveOrderToPaid } =
  await import("../../src/services/order/order-payment-settlement.service.js");
const { recordGatewayRefundNotice, refundOrderPayment } =
  await import("../../src/services/order/refund-claim.js");
const { settledOrdersOfCustomer } =
  await import("../../src/repositories/order/order.repository.js");
const { loadCustomerValue } =
  await import("../../src/repositories/reports/people-report.repository.js");
const { loadPaidOrdersForReport } =
  await import("../../src/repositories/reports/report.repository.js");
const { toReportOrder } = await import("../../src/services/reports/tax-report.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let H: { cookie: string };
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  const settle = await prisma.orderTransition.findFirstOrThrow({
    where: { key: "settle_payment" },
  });
  await prisma.orderTransition.update({
    where: { id: settle.id },
    data: { effectKeys: settle.effectKeys.filter((key) => key !== "effect.issue_invoice") },
  });
  bustWorkflowCache();
  H = { cookie: (await asAdmin(app)).cookie! };
  gateway.refund.mockReset();
  gateway.refund.mockResolvedValue({ status: "SUCCEEDED", providerRef: "re_1" });
});

/** 1,000 in two lines: a bag of 400 and a repair of 600. */
const place = (over: Record<string, unknown> = {}) =>
  createOrder({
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
    ...over,
  });
type Placed = Awaited<ReturnType<typeof place>>;
const row = (order: { id: string }) =>
  prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { events: true } });
const figures = async (order: { id: string }) => {
  const { stateKey, paymentStatus, paidCents, totalCents } = await row(order);
  return { stateKey, paymentStatus, paidCents, totalCents };
};
const pay = async (order: { id: string }, amountCents: number) => {
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${order.id}/payments`,
    headers: { ...H, "idempotency-key": randomUUID() },
    payload: { amountCents, method: "cash" },
  });
  return res;
};
async function service(): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const slug = `s-${randomUUID()}`;
  return (
    await prisma.entry.create({
      data: { contentTypeId: type.id, title: slug, slug, status: "PUBLISHED", data: {} },
    })
  ).id;
}
const add = async (order: { id: string }, unitPriceCents: number) => {
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${order.id}/lines`,
    headers: H,
    payload: {
      productEntryId: await service(),
      title: "Extra",
      unitPriceCents,
      kind: "SERVICE",
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { settlement: object };
};
const remove = async (order: Placed, title: string) => {
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, title } });
  const res = await app.inject({
    method: "DELETE",
    url: `/admin/orders/${order.id}/lines/${line.id}`,
    headers: H,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { settlement: object };
};
const byHand = async (order: { id: string }) =>
  (await app.inject({ method: "GET", url: `/admin/orders/${order.id}`, headers: H })).json().order
    .moneyByHand;
/** Paid by card, as a gateway's confirmation leaves it. */
async function paidByCard(order: { id: string }, ledger = true) {
  if (ledger) {
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "stripe",
        providerRef: `pi_${order.id}`,
        direction: "IN",
        amountMinor: 1000,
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
  await prisma.order.update({
    where: { id: order.id },
    data: {
      stateKey: "paid",
      paymentStatus: "PAID",
      paidAt: new Date(),
      paymentIntentId: `pi_${order.id}`,
      paymentProviderKey: "stripe",
    },
  });
}

describe("an order not settled yet", () => {
  it("🔴 a deposit that now covers the total settles it, by the settling move", async () => {
    const order = await place();
    expect((await pay(order, 400)).statusCode).toBe(201);
    const { settlement } = await remove(order, "Repair");
    expect(settlement).toMatchObject({
      owedCents: 0,
      refundableCents: 0,
      gatewayRefundableCents: 0,
    });
    expect(await figures(order)).toEqual({
      stateKey: "paid",
      paymentStatus: "PAID",
      paidCents: 400,
      totalCents: 400,
    });
    const after = await row(order);
    expect(after.paidAt).not.toBeNull();
    expect(after.events.map((event) => event.messageKey)).toContain("order.event.paid_after_edit");
  });

  it("overpaid: settled, and what is over is due back by hand; nothing goes back by itself", async () => {
    const order = await place();
    await pay(order, 700);
    await remove(order, "Repair");
    expect(await figures(order)).toMatchObject({ paymentStatus: "PAID", paidCents: 700 });
    expect(await byHand(order)).toEqual({ heldCents: 700, dueCents: 300 });
    expect(await prisma.paymentTransaction.count({ where: { direction: "OUT" } })).toBe(0);
  });

  it("an edit that changes nothing of it leaves the status as it was", async () => {
    const unpaid = await place();
    await add(unpaid, 50);
    expect(await figures(unpaid)).toMatchObject({ paymentStatus: "PENDING", paidCents: 0 });
    const part = await place();
    await pay(part, 100);
    await add(part, 50);
    expect(await figures(part)).toMatchObject({
      stateKey: "pending_payment",
      paymentStatus: "PARTIALLY_PAID",
      paidCents: 100,
    });
  });
});

describe("an order that was paid", () => {
  it("🔴 owes after a line is added, stays where it is, and is square again once it is paid", async () => {
    const order = await place();
    await pay(order, 1000);
    const paid = await row(order);
    expect((await add(order, 250)).settlement).toMatchObject({
      owedCents: 250,
      refundableCents: 0,
    });
    expect(await figures(order)).toEqual({
      stateKey: "paid",
      paymentStatus: "PARTIALLY_PAID",
      paidCents: 1000,
      totalCents: 1250,
    });
    const link = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payment-links`,
      headers: H,
      payload: {},
    });
    expect(link.statusCode, "its balance can be paid by a link").toBe(201);

    const balance = await pay(order, 250);
    expect(balance.statusCode, balance.body).toBe(201);
    const after = await row(order);
    expect(await figures(order)).toEqual({
      stateKey: "paid",
      paymentStatus: "PAID",
      paidCents: 1250,
      totalCents: 1250,
    });
    expect(after.paidAt, "settled once").toEqual(paid.paidAt);
    expect(
      after.events.filter((event) => event.type === "paid"),
      "the settling move ran once",
    ).toHaveLength(1);
  });

  it("🔴 paid by card, or before the ledger was kept, owes only the difference", async () => {
    for (const ledger of [true, false]) {
      const order = await place();
      await paidByCard(order, ledger);
      expect((await add(order, 250)).settlement).toMatchObject({
        owedCents: 250,
        refundableCents: 0,
      });
      expect((await remove(order, "Extra")).settlement).toMatchObject({
        owedCents: 0,
        refundableCents: 0,
      });
      expect(await figures(order)).toMatchObject({ paymentStatus: "PAID", paidCents: 1000 });
    }
  });

  it("🔴 with store credit, or with nothing to pay, stays paid when it costs less", async () => {
    const credit = await place({ walletAppliedCents: 1000 });
    await prisma.order.update({
      where: { id: credit.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paidAt: new Date() },
    });
    expect((await remove(credit, "Repair")).settlement).toMatchObject({
      owedCents: 0,
      refundableCents: 600,
    });
    expect(await figures(credit)).toMatchObject({ paymentStatus: "PAID", paidCents: 0 });
    expect(await byHand(credit), "no person holds it").toEqual({ heldCents: 0, dueCents: 0 });
    await add(credit, 700);
    expect(await figures(credit)).toMatchObject({ paymentStatus: "PARTIALLY_PAID", paidCents: 0 });
  });

  it("🔴 a refund made as a favour is not asked back by an edit", async () => {
    const order = await place();
    await paidByCard(order);
    await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 200 } });
    await remove(order, "Bag");
    expect(await figures(order)).toMatchObject({ paymentStatus: "PAID", paidCents: 800 });
    const other = await place();
    await paidByCard(other);
    await prisma.order.update({ where: { id: other.id }, data: { refundedCents: 200 } });
    expect((await add(other, 100)).settlement).toMatchObject({
      owedCents: 100,
      refundableCents: 0,
    });
  });

  it("🔴 cancelled while it owes, gives back all the card was charged and no more", async () => {
    const order = await place();
    await paidByCard(order);
    await add(order, 250);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/orders/${order.id}/status`,
      headers: H,
      payload: { status: "cancelled", reason: "Asked by phone" },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(gateway.refund).toHaveBeenCalledOnce();
    expect(JSON.stringify(gateway.refund.mock.calls[0])).toContain("1000");
    const after = await row(order);
    expect(after).toMatchObject({
      stateKey: "cancelled",
      refundedCents: 1000,
      paymentStatus: "REFUNDED",
    });
  });
});

it("🔴 a card charged for the total before an edit settles the order, which owes the rest", async () => {
  const order = await place();
  await paidByCard(order);
  // The payer had the page open: the line went on before the gateway answered.
  await prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "pending_payment", paymentStatus: "PENDING", paidAt: null },
  });
  await add(order, 250);
  await prisma.order.update({
    where: { id: order.id },
    data: { paymentStatus: "PENDING", paidCents: 0 },
  });
  await driveOrderToPaid(order.id, { kind: "system", reason: "gateway" });
  expect(await figures(order)).toEqual({
    stateKey: "paid",
    paymentStatus: "PARTIALLY_PAID",
    paidCents: 1000,
    totalCents: 1250,
  });
  const changed = await prisma.changeField.findMany({
    where: { record: { targetType: "order", targetId: order.id }, field: "paymentStatus" },
  });
  expect(
    changed.map(({ oldValue, newValue }) => [oldValue, newValue]),
    "the history says it was paid, and owes again",
  ).toContainEqual(["PAID", "PARTIALLY_PAID"]);
});

it("🔴 an edit and a payment at one moment leave what is paid and owed agreeing", async () => {
  const order = await place();
  await pay(order, 400);
  let both!: Promise<unknown>[];
  // Both are held at the order's row, so both have read it as it was.
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
      both = [add(order, 250), pay(order, 600)].map((run) => Promise.resolve(run));
      await vi.waitFor(async () => {
        const [waiting] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%"orders"%FOR UPDATE%'`;
        expect(waiting!.n).toBe(2);
      }, 10_000);
    },
    { timeout: 15_000 },
  );
  await Promise.all(both);
  expect(await figures(order)).toMatchObject({
    paymentStatus: "PARTIALLY_PAID",
    paidCents: 1000,
    totalCents: 1250,
  });
});

describe("an order overpaid by card, once a line of 400 was taken off its 1,000", () => {
  const overpaid = async (over: Record<string, unknown> = {}) => {
    const order = await place(over);
    await paidByCard(order);
    expect((await remove(order, "Bag")).settlement).toMatchObject({
      owedCents: 0,
      refundableCents: 400,
    });
    return order;
  };
  const sent = () =>
    gateway.refund.mock.calls.map(([call]) => (call as { amountMinor: number }).amountMinor);
  const attempts = async (order: { id: string }) =>
    (
      await prisma.orderRefundAttempt.findMany({
        where: { orderId: order.id },
        orderBy: { refundedBeforeMinor: "asc" },
      })
    ).map(({ amountMinor, pastTotalMinor }) => [amountMinor, pastTotalMinor]);
  const window = [new Date(Date.now() - 86_400_000), new Date(Date.now() + 86_400_000)] as const;
  const scope = {
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
    recordWhere: {},
  };

  it.each([
    ["cancelled", "PATCH", "status", { status: "cancelled", reason: "Asked by phone" }],
    ["refunded", "POST", "refund", {}],
  ] as const)(
    "🔴 %s, gives back all the card was charged",
    async (state, method, path, payload) => {
      const order = await overpaid();
      const res = await app.inject({
        method,
        url: `/admin/orders/${order.id}/${path}`,
        headers: H,
        payload,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(sent()).toEqual([1000]);
      expect(await row(order)).toMatchObject({
        stateKey: state,
        paymentStatus: "REFUNDED",
        refundedCents: 1000,
      });
      expect(await attempts(order)).toEqual([[1000, 400]]);
    },
  );

  it("🔴 two moves at one moment, and one after them, send the whole of it once", async () => {
    const order = await overpaid();
    await Promise.allSettled([refundOrderPayment(order.id), refundOrderPayment(order.id)]);
    expect(await refundOrderPayment(order.id), "nothing is left to send").toBeNull();
    expect(sent()).toEqual([1000]);
  });

  it("🔴 a part refund may reach the whole charge; a return's money is the sale's first", async () => {
    const order = await overpaid();
    await refundOrderPayment(order.id, 500);
    await refundOrderPayment(order.id, 900);
    expect(sent()).toEqual([500, 500]);
    expect(await attempts(order)).toEqual([
      [500, 0],
      [500, 400],
    ]);
  });

  it("🔴 the revenue figures take off the sale and not what was past it", async () => {
    const user = await prisma.user.create({ data: { email: "buyer@example.test" } });
    const order = await overpaid({ userId: user.id });
    await refundOrderPayment(order.id);
    const [read] = await loadPaidOrdersForReport(...window, scope);
    expect(toReportOrder(read!)).toMatchObject({
      grossMinor: 600,
      refundedMinor: 600,
      undatedRefundedMinor: 0,
      refunds: [{ amountMinor: 600 }],
    });
    expect(await settledOrdersOfCustomer(user.id, ROOT_ORGANIZATION_ID)).toMatchObject([
      { totalMinor: 600, refundedMinor: 600 },
    ]);
    expect(
      await loadCustomerValue({ from: window[0], to: window[1], scope, limit: 5 }),
    ).toMatchObject([{ totalMinor: 600, refundedMinor: 600 }]);
    const revenue = await app.inject({
      method: "GET",
      url: `/admin/reports/commerce.revenue_over_time?from=${window[0].toISOString().slice(0, 10)}&to=${window[1].toISOString().slice(0, 10)}`,
      headers: H,
    });
    expect(revenue.statusCode, revenue.body).toBe(200);
    expect(revenue.json().rows).toMatchObject([{ refundedMinor: 600, netMinor: 0 }]);
  });

  it("🔴 a notice of what is over, or of more than the new total, is not the whole", async () => {
    const order = await overpaid();
    expect(await recordGatewayRefundNotice(order.id, 400)).toEqual({
      addedMinor: 400,
      whole: false,
    });
    expect(await recordGatewayRefundNotice(order.id, 700)).toEqual({
      addedMinor: 300,
      whole: false,
    });
    expect(await recordGatewayRefundNotice(order.id, null)).toEqual({
      addedMinor: 300,
      whole: true,
    });
    expect(await attempts(order)).toEqual([
      [400, 400],
      [300, 0],
      [300, 0],
    ]);
  });
});

it("🔴 what was over, given back by hand, is no refund of the sale", async () => {
  const order = await place();
  await pay(order, 1000);
  await remove(order, "Bag");
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${order.id}/payments/returns`,
    headers: H,
    payload: { amountCents: 400, method: "cash", reason: "Paid too much" },
  });
  expect(res.statusCode, res.body).toBe(201);
  expect(await figures(order)).toMatchObject({ paymentStatus: "PAID", paidCents: 600 });
  expect(await prisma.orderRefundAttempt.findMany()).toMatchObject([
    { amountMinor: 400, pastTotalMinor: 400 },
  ]);
});

it("🔴 older than the ledger and owing, gives back its charge once, less a favour", async () => {
  const order = await place();
  await paidByCard(order, false);
  await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 200 } });
  await add(order, 250);
  await refundOrderPayment(order.id);
  expect(await refundOrderPayment(order.id)).toBeNull();
  expect(gateway.refund.mock.calls).toMatchObject([[{ amountMinor: 800 }]]);
});
