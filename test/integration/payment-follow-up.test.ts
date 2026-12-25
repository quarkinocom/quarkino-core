import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * 🔒 What follows a confirmation, when it fails (the review of M81, P6).
 *
 * An order is driven to paid AFTER the settlement's transaction commits: the
 * workflow has transactions of its own and cannot run inside it. So the drive
 * can throw with the attempt already CONFIRMED. Traced before the fix: the
 * gateway's redelivery reached `settle`, the conditional write matched
 * nothing (the attempt was settled), and `settle` returned without calling
 * the kind again. Paid, with an unpaid order, for good. Before T81.8 the
 * Stripe handler read the ORDER's status on every delivery and drove it then.
 *
 * So the drive is made to throw once, for real: the module the order's kind
 * imports it from is wrapped, which is the binding the kind calls through.
 * Everything else is the real settlement, the real workflow and the real
 * rows. What is read afterwards is the order, how many times it was paid
 * (`paid` events), and the attempt's mark.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

/** The fault a test arms: the next drive to paid throws it, once. */
const drive = vi.hoisted(() => ({ failNext: null as Error | null, calls: 0 }));
vi.mock("../../src/services/order/order-payment-settlement.service.js", async (original) => {
  const real =
    await original<typeof import("../../src/services/order/order-payment-settlement.service.js")>();
  return {
    ...real,
    driveOrderToPaid: async (...args: Parameters<typeof real.driveOrderToPaid>) => {
      drive.calls += 1;
      if (drive.failNext) {
        const fault = drive.failNext;
        drive.failNext = null;
        throw fault;
      }
      return real.driveOrderToPaid(...args);
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { createPaymentTransaction } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");
const { settlePaymentByProviderRef } =
  await import("../../src/services/payments/payment-settlement.service.js");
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
  vi.clearAllMocks();
  drive.failNext = null;
  drive.calls = 0;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

/** An unpaid order of 10,000 and an open attempt for it under a gateway's reference. */
async function owing(number: string, providerRef: string) {
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
  });
  const created = await createPaymentTransaction({
    organizationId: "org_root",
    providerKey: "stripe",
    amountMinor: 10000,
    currencyCode: "EUR",
    relatedType: "order",
    relatedId: order.id,
    idempotencyKey: `attempt:${number}`,
  });
  await prisma.paymentTransaction.update({ where: { id: created.id }, data: { providerRef } });
  return { order, attemptId: created.id };
}

const delivered = (providerRef: string) =>
  settlePaymentByProviderRef(
    providerRef,
    "CONFIRMED",
    { by: { kind: "gateway" }, amountMinor: 10000, currencyCode: "EUR", source: "payment-webhook" },
    "stripe",
  );
const attemptOf = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
const orderOf = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
const paidEvents = (orderId: string) =>
  prisma.orderEvent.count({ where: { orderId, type: "paid" } });
const reviews = () =>
  notifyMock.notify.mock.calls
    .filter(([event]) => event === "payments.needs_review")
    .map((call) => call[1] as Record<string, string>);

describe("an order's drive to paid throws after the confirmation committed (review P6)", () => {
  it("P6 — the attempt is CONFIRMED, the order unpaid, and it is SAID: marked `payments.follow_up_failed`, the operators told, the gateway answered with the failure", async () => {
    const { order, attemptId } = await owing("F-1", "pi_follow_1");
    drive.failNext = new Error("the workflow's own transaction failed");

    await expect(delivered("pi_follow_1")).rejects.toThrow("the workflow's own transaction failed");

    expect(await attemptOf(attemptId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.follow_up_failed",
    });
    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PENDING" });
    expect(await paidEvents(order.id)).toBe(0);
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0]).toMatchObject({
      transactionId: attemptId,
      flag: "payments.follow_up_failed",
      status: "CONFIRMED",
    });
    // The failure's name, never its message: a message can quote data.
    expect(reviews()[0]?.reason).not.toContain("the workflow's own transaction failed");
  });

  it("🔴 P6 — the redelivery of that confirmation drives the order, once, and takes the mark off; a third delivery does nothing more", async () => {
    const { order, attemptId } = await owing("F-2", "pi_follow_2");
    drive.failNext = new Error("the workflow's own transaction failed");
    await expect(delivered("pi_follow_2")).rejects.toThrow();
    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PENDING" });

    // The gateway delivers again: the attempt is settled, and the order is not.
    expect(await delivered("pi_follow_2")).toEqual({ found: true, changed: false });

    expect(
      await orderOf(order.id),
      "the attempt is CONFIRMED and the order unpaid: the redelivery drove nothing",
    ).toMatchObject({ paymentStatus: "PAID", stateKey: "paid" });
    expect(await paidEvents(order.id)).toBe(1);
    expect(await attemptOf(attemptId)).toMatchObject({ status: "CONFIRMED", opsFlag: null });

    // And again: nothing is owed, so nothing is called.
    const callsBefore = drive.calls;
    expect(await delivered("pi_follow_2")).toEqual({ found: true, changed: false });
    expect(drive.calls).toBe(callsBefore);
    expect(await paidEvents(order.id)).toBe(1);
    expect(await attemptOf(attemptId)).toMatchObject({ opsFlag: null });
  });

  it("P6 — eight redeliveries at once after the failure drive the order once: taking the mark off is the claim", async () => {
    const { order } = await owing("F-3", "pi_follow_3");
    drive.failNext = new Error("the workflow's own transaction failed");
    await expect(delivered("pi_follow_3")).rejects.toThrow();
    const callsBefore = drive.calls;

    await Promise.all(Array.from({ length: 8 }, () => delivered("pi_follow_3")));

    expect(drive.calls - callsBefore, "more than one delivery claimed the turn").toBe(1);
    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PAID" });
    expect(await paidEvents(order.id)).toBe(1);
  });

  it("P6 — a redelivery of a confirmation whose drive did NOT fail calls nothing: a delivery beside the first turn is not a second drive", async () => {
    const { order, attemptId } = await owing("F-4", "pi_follow_4");
    expect(await delivered("pi_follow_4")).toEqual({ found: true, changed: true });
    expect(drive.calls).toBe(1);

    expect(await delivered("pi_follow_4")).toEqual({ found: true, changed: false });

    expect(drive.calls).toBe(1);
    expect(await paidEvents(order.id)).toBe(1);
    expect(await attemptOf(attemptId)).toMatchObject({ status: "CONFIRMED", opsFlag: null });
  });

  it("P6 — a redelivery whose drive throws again writes the mark again, and the one after it finishes", async () => {
    const { order, attemptId } = await owing("F-5", "pi_follow_5");
    drive.failNext = new Error("first");
    await expect(delivered("pi_follow_5")).rejects.toThrow("first");
    drive.failNext = new Error("second");
    await expect(delivered("pi_follow_5")).rejects.toThrow("second");

    expect(await attemptOf(attemptId)).toMatchObject({ opsFlag: "payments.follow_up_failed" });
    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PENDING" });

    await delivered("pi_follow_5");
    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PAID" });
    expect(await attemptOf(attemptId)).toMatchObject({ opsFlag: null });
  });

  it("P6 — an operator confirming the CONFIRMED attempt again finishes it without the gateway: 200, the order paid once", async () => {
    const { order, attemptId } = await owing("F-6", "pi_follow_6");
    drive.failNext = new Error("the workflow's own transaction failed");
    await expect(delivered("pi_follow_6")).rejects.toThrow();
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    const confirm = () =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${attemptId}/confirm`,
        headers: { cookie },
      });

    const res = await confirm();
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);

    expect(await orderOf(order.id)).toMatchObject({ paymentStatus: "PAID" });
    expect(await attemptOf(attemptId)).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    // Pressed again: still 200, and nothing more.
    expect((await confirm()).statusCode).toBe(200);
    expect(await paidEvents(order.id)).toBe(1);
  });
});
