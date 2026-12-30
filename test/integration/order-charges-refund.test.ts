import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Giving back the money of an order that was paid twice (#79): paid, edited
 * until it owed, and its balance paid by card. Each payment is a charge of its
 * own at the gateway, and is refunded by its own reference.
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
  return {
    ...actual,
    requirePaymentProvider: (key: string) => ({ key, refund: gateway.refund }),
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { recordGatewayRefundNotice, refundOrderPayment } =
  await import("../../src/services/order/refund-claim.js");
const { gatewayChargesOf, heldMinorOf, moneyByHand } =
  await import("../../src/services/order/money-by-hand.js");
const { takeForAnOrder } = await import("../../src/services/checkout/stripe-webhook.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  gateway.refund.mockReset();
  gateway.refund.mockResolvedValue({ kind: "none" });
});

const charge = (orderId: string, name: string, amountMinor: number, minutesAgo: number) =>
  prisma.paymentTransaction.create({
    data: {
      providerKey: "stripe",
      providerRef: `${name}_${orderId}`,
      direction: "IN",
      amountMinor,
      currencyCode: "EUR",
      status: "CONFIRMED",
      confirmedAt: new Date(Date.now() - minutesAgo * 60_000),
      relatedType: "order",
      relatedId: orderId,
      organizationId: ROOT_ORGANIZATION_ID,
      idempotencyKey: randomUUID(),
    },
  });

/** 1,000 paid by card, 250 added, and the 250 paid by card. */
async function paidTwice({ firstOnLedger = true } = {}) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 1250,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 1250,
    netCents: 1250,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "R-1", unitPriceCents: 1250, kind: "SERVICE" }],
  });
  if (firstOnLedger) await charge(order.id, "first", 1000, 60);
  await charge(order.id, "balance", 250, 5);
  await prisma.order.update({
    where: { id: order.id },
    data: {
      stateKey: "paid",
      paymentStatus: "PAID",
      paidAt: new Date(),
      paidCents: 1250,
      paymentIntentId: `first_${order.id}`,
      paymentProviderKey: "stripe",
    },
  });
  return order.id;
}

const row = (id: string) =>
  prisma.order.findUniqueOrThrow({ where: { id }, include: { events: true } });
const sent = (id: string) =>
  gateway.refund.mock.calls.map(([call]) => {
    const { providerRef, amountMinor } = call as { providerRef: string; amountMinor: number };
    return [providerRef.replace(`_${id}`, ""), amountMinor];
  });
const keys = () =>
  gateway.refund.mock.calls.map(([call]) => (call as { idempotencyKey: string }).idempotencyKey);
const attempts = async (orderId: string) =>
  (
    await prisma.orderRefundAttempt.findMany({
      where: { orderId },
      orderBy: [{ claimedAt: "asc" }, { refundedBeforeMinor: "asc" }],
    })
  ).map((one) => [one.providerRef.split("_")[0], one.amountMinor, one.outcome]);
const held = async (id: string) => {
  const order = await row(id);
  const charges = await gatewayChargesOf(order, await moneyByHand(id));
  return charges.map((one) => [one.providerRef.split("_")[0], one.heldMinor]);
};
const refused = () => new Error("Your card issuer refused the refund.");

describe("a refund of an order with two charges", () => {
  it("🔴 the whole: one refund of each charge, the newest first, each under its own key", async () => {
    const id = await paidTwice();
    const claim = await refundOrderPayment(id);
    expect(claim?.allocation.amountMinor).toBe(1250);
    expect(sent(id)).toEqual([
      ["balance", 250],
      ["first", 1000],
    ]);
    expect(new Set(keys()).size).toBe(2);
    expect(await attempts(id)).toEqual([
      ["balance", 250, "SUCCEEDED"],
      ["first", 1000, "SUCCEEDED"],
    ]);
    expect((await row(id)).refundedCents).toBe(1250);
    expect(await refundOrderPayment(id), "nothing is left").toBeNull();
  });

  it("🔴 a part within the newest charge, then one that spans both", async () => {
    const id = await paidTwice();
    await refundOrderPayment(id, 200, { key: "refund:claim:a" });
    expect(sent(id)).toEqual([["balance", 200]]);
    await refundOrderPayment(id, 300, { key: "refund:claim:b" });
    expect(sent(id).slice(1)).toEqual([
      ["balance", 50],
      ["first", 250],
    ]);
    expect(await held(id)).toEqual([
      ["balance", 0],
      ["first", 750],
    ]);
  });

  it("🔴 the second refused after the first: it says what went back, and a retry sends only the rest", async () => {
    const id = await paidTwice();
    gateway.refund.mockResolvedValueOnce({ kind: "none" }).mockRejectedValueOnce(refused());
    await expect(refundOrderPayment(id)).rejects.toMatchObject({
      message: "Your card issuer refused the refund.",
      statusCode: 502,
      messageKey: "order_payment.refund_refused_in_part",
      messageParams: { amount: expect.stringContaining("2.50") },
    });
    const after = await row(id);
    expect(after.refundedCents).toBe(250);
    expect(after.paymentStatus).toBe("PAID");
    expect(after.events).toContainEqual(
      expect.objectContaining({
        type: "partially_refunded",
        metadata: { refundedMinor: 250 },
      }),
    );
    await refundOrderPayment(id);
    expect(sent(id)).toEqual([
      ["balance", 250],
      ["first", 1000],
      ["first", 1000],
    ]);
    expect(keys()[2], "the gateway is asked again under the same key").toBe(keys()[1]);
    expect((await row(id)).refundedCents).toBe(1250);
  });

  it("🔴 the first refused: the second is not sent, and nothing is counted", async () => {
    const id = await paidTwice();
    gateway.refund.mockRejectedValueOnce(refused());
    await expect(refundOrderPayment(id)).rejects.toThrow("refused the refund");
    expect(sent(id)).toEqual([["balance", 250]]);
    expect(await attempts(id)).toEqual([
      ["balance", 250, "FAILED"],
      ["first", 1000, "FAILED"],
    ]);
    expect((await row(id)).refundedCents).toBe(0);
  });

  it("🔴 the second never answered: its claim stands, and nothing more is sent until a person decides", async () => {
    const id = await paidTwice();
    gateway.refund
      .mockResolvedValueOnce({ kind: "none" })
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(refundOrderPayment(id)).rejects.toThrow("fetch failed");
    expect(await attempts(id)).toEqual([
      ["balance", 250, "SUCCEEDED"],
      ["first", 1000, "ERROR"],
    ]);
    expect((await row(id)).refundedCents).toBe(1250);
    await expect(refundOrderPayment(id)).rejects.toMatchObject({
      messageKey: "refund_resolution.attempt_unanswered",
    });
  });

  it("🔴 a return's refund, refused half way, is finished under its key and never paid twice", async () => {
    const id = await paidTwice();
    const key = "refund:claim:c";
    gateway.refund.mockResolvedValueOnce({ kind: "none" }).mockRejectedValueOnce(refused());
    await expect(refundOrderPayment(id, 400, { key })).rejects.toThrow("refused the refund");
    expect((await row(id)).refundedCents).toBe(250);
    const finished = await refundOrderPayment(id, 400, { key });
    expect(finished?.allocation.amountMinor, "the whole of it, for the return's record").toBe(400);
    const again = await refundOrderPayment(id, 400, { key });
    expect(again).toMatchObject({ alreadyPaid: true, allocation: { amountMinor: 400 } });
    expect(sent(id)).toEqual([
      ["balance", 250],
      ["first", 150],
      ["first", 150],
    ]);
    expect((await row(id)).refundedCents).toBe(400);
  });

  it("🔴 two at one moment send each charge once", async () => {
    const id = await paidTwice();
    await Promise.allSettled([refundOrderPayment(id), refundOrderPayment(id)]);
    expect(sent(id)).toEqual([
      ["balance", 250],
      ["first", 1000],
    ]);
  });

  it("🔴 the first charge older than the ledger: each still gives back what it took", async () => {
    const id = await paidTwice({ firstOnLedger: false });
    expect(await heldMinorOf(await row(id))).toBe(1250);
    // Brought down since: the charge took what it took.
    await prisma.order.update({ where: { id }, data: { totalCents: 900 } });
    await refundOrderPayment(id);
    expect(sent(id)).toEqual([
      ["balance", 250],
      ["first", 1000],
    ]);
  });

  it("🔒 a payment that was never applied to the order is not refunded with it", async () => {
    const id = await paidTwice();
    const second = await charge(id, "second", 250, 1);
    await prisma.paymentTransaction.update({
      where: { id: second.id },
      data: { opsFlag: "payments.not_applied" },
    });
    await refundOrderPayment(id);
    expect(sent(id).map(([name]) => name)).toEqual(["balance", "first"]);
  });
});

describe("a gateway's refund notice for an order with two charges", () => {
  const notice = (id: string, name: string, amountMinor: number | null) =>
    takeForAnOrder({
      kind: "refunded",
      providerKey: "stripe",
      providerRef: `${name}_${id}`,
      metadata: {},
      amountMinor,
      currencyCode: "EUR",
    });

  it("🔴 each is counted against its own charge, and the order is refunded with the last", async () => {
    const id = await paidTwice();
    expect(await notice(id, "balance", 250)).toBe(true);
    expect(await row(id)).toMatchObject({ refundedCents: 250, paymentStatus: "PAID" });
    expect(await notice(id, "first", 250), "the same figure, another charge").toBe(true);
    expect(await row(id)).toMatchObject({ refundedCents: 500, paymentStatus: "PAID" });
    expect(await notice(id, "balance", 250), "repeated").toBe(true);
    expect((await row(id)).refundedCents).toBe(500);
    await notice(id, "first", 1000);
    expect(await row(id)).toMatchObject({
      refundedCents: 1250,
      paymentStatus: "REFUNDED",
      stateKey: "refunded",
    });
    expect(gateway.refund, "the gateway has moved the money").not.toHaveBeenCalled();
  });

  it("🔴 of the first part of our own refund, before the next is sent: the order is not refunded yet", async () => {
    const id = await paidTwice();
    let verdict: unknown;
    gateway.refund
      .mockImplementationOnce(async () => {
        verdict = await recordGatewayRefundNotice(id, 250, `balance_${id}`);
        return { kind: "none" };
      })
      .mockRejectedValueOnce(refused());
    await expect(refundOrderPayment(id)).rejects.toThrow("refused the refund");
    expect(verdict).toEqual({ addedMinor: 0, whole: false });
    expect(await row(id)).toMatchObject({ refundedCents: 250, paymentStatus: "PAID" });
  });
});
