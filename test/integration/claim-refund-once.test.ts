import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { recordPaymentReturned } =
  await import("../../src/services/order/order-payment-return.service.js");
const { moneyByHandOf } = await import("../../src/services/order/admin-order-view.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { resolveRefundAttempt } =
  await import("../../src/services/order/refund-resolution.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

await composeFirstParty();

const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/**
 * A claim's refund leaves once, however its finalisation is pressed (#9: F-096).
 *
 * `pre.refund_claim` runs before the claim's state is claimed, and its refund
 * was keyed by what the order had refunded BEFORE it. A second finalisation —
 * a second operator, a double click, a retry after an effect failed — found
 * the first refund already counted, derived a different key, and paid what was
 * left of the card part as well. The refund is now keyed by the claim.
 *
 * What reached the gateway is counted, as the #573 tests count it: reading the
 * records proves nothing when both of them are internally consistent.
 */
describe("a claim's refund leaves once (#9: F-096)", () => {
  let refunds: PaymentRefundInput[] = [];
  /** Holds the gateway's answer until the test lets go. */
  let gate: Promise<void> | null = null;
  /** The next call dies the way a timeout does: the money may have left. */
  let silenceNext = false;

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: async (input) => {
      refunds.push(input);
      if (gate) await gate;
      if (silenceNext) {
        silenceNext = false;
        const timeout = new TypeError("fetch failed");
        (timeout as { cause?: unknown }).cause = { code: "UND_ERR_CONNECT_TIMEOUT" };
        throw timeout;
      }
      return { kind: "gateway" as const, ref: `re_${refunds.length}` };
    },
  };

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    refunds = [];
    gate = null;
    silenceNext = false;
    addTestPaymentProvider(fake);
    vi.clearAllMocks();
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /** A €100 card order of €60 and €40, the €60 line claimed, inspected and accepted. */
  async function inspectedClaim(number: string, providerKey = "fake") {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const made = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        { title: "Tote", unitPriceMinor: 60_00, netMinor: 49_18, taxMinor: 10_82 },
        { title: "Strap", unitPriceMinor: 40_00, netMinor: 32_79, taxMinor: 7_21 },
      ],
    });
    await prisma.order.update({
      where: { id: made.id },
      data: { stateKey: "delivered", paymentProviderKey: providerKey },
    });
    await prisma.orderEvent.create({ data: { orderId: made.id, type: "delivered" } });
    const order = (await findOrderById(made.id))!;
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, order));
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});
    return { user, order, claim };
  }

  const finalise = (claimId: string) =>
    transitionClaim(claimId, "finalised", { kind: "system", reason: "t" }, {});
  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const claimRow = (id: string) => prisma.claim.findUniqueOrThrow({ where: { id } });

  it("🔴 paid at a gateway that has no refund (#79): finalised, its part due by hand, and counted once returned", async () => {
    const { user, order, claim } = await inspectedClaim("ORD-79-1", "zarinpal");
    await finalise(claim.id);
    expect((await claimRow(claim.id)).stateKey).toBe("finalised");
    expect(refunds).toEqual([]);
    expect(await orderRow(order.id)).toMatchObject({ refundedCents: 0, paymentStatus: "PAID" });
    const due = await prisma.orderEvent.findMany({
      where: { orderId: order.id, type: "refund_due" },
    });
    expect(due.map((event) => event.metadata)).toEqual([{ amountMinor: 60_00, claimId: claim.id }]);
    expect(await moneyByHandOf((await findOrderById(order.id))!)).toEqual({
      heldCents: 100_00,
      dueCents: 60_00,
    });

    await recordPaymentReturned(
      order.id,
      inRootOrg,
      { amountCents: 60_00, method: "bank_transfer", reason: "Return accepted", bankRef: "TR-5" },
      { adminUserId: user.id, capabilities: new Set(["orders:manage"]) },
    );
    expect(await orderRow(order.id)).toMatchObject({ refundedCents: 60_00, paymentStatus: "PAID" });
    expect(await moneyByHandOf((await findOrderById(order.id))!)).toEqual({
      heldCents: 40_00,
      dueCents: 0,
    });
  });

  it("🔴 a second finalisation while the first is at the gateway pays nothing", async () => {
    const { order, claim } = await inspectedClaim("ORD-F096-1");
    let letGo!: () => void;
    gate = new Promise<void>((resolve) => (letGo = resolve));

    const first = finalise(claim.id);
    // The first is now at the gateway, its refund claimed and its state not.
    await vi.waitFor(() => expect(refunds).toHaveLength(1));
    const second = finalise(claim.id);
    // Whatever the second does, it does before the first is let go.
    const secondSettled = await Promise.race([
      second.then(
        () => "resolved",
        (error: unknown) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 1000)),
    ]);
    letGo();
    await first;

    expect(secondSettled).toMatchObject({ messageKey: "refund_resolution.attempt_in_flight" });
    expect(
      refunds.map((r) => r.amountMinor),
      "the gateway is asked once",
    ).toEqual([6000]);
    expect((await orderRow(order.id)).refundedCents).toBe(6000);
    expect((await claimRow(claim.id)).stateKey).toBe("finalised");
  });

  it("🔴 a finalisation retried after an effect failed does not refund again", async () => {
    const { order, claim } = await inspectedClaim("ORD-F096-2");
    // The refund succeeds, then the transaction fails: the wallet's currency
    // is gone, so the wallet share cannot be credited.
    await prisma.order.update({ where: { id: order.id }, data: { walletAppliedCents: 2000 } });
    await prisma.currency.delete({ where: { code: "EUR" } });
    await expect(finalise(claim.id)).rejects.toThrow();
    expect(refunds).toHaveLength(1);
    expect((await claimRow(claim.id)).stateKey).toBe("inspected");

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await finalise(claim.id);

    expect(refunds, "the retry answers from the first refund").toHaveLength(1);
    const after = await orderRow(order.id);
    expect(after.refundedCents).toBe(refunds[0]!.amountMinor);
    expect((await claimRow(claim.id)).stateKey).toBe("finalised");
  });

  it("🔴 a retry finds its refund even after the gateway's notice marked the order refunded", async () => {
    // A claim that takes the whole card part back is answered by the
    // gateway's refund notice, which moves the order to REFUNDED. A retried
    // finalisation then asked "is this order paid?" before it asked for its
    // own refund, got no, and recorded nothing given back.
    const { order, claim } = await inspectedClaim("ORD-F096-4");
    await prisma.order.update({ where: { id: order.id }, data: { walletAppliedCents: 2000 } });
    await prisma.currency.delete({ where: { code: "EUR" } });
    await expect(finalise(claim.id)).rejects.toThrow();
    await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: "REFUNDED" } });
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });

    await finalise(claim.id);

    expect(refunds).toHaveLength(1);
    // The card's €48 and the store credit's €12.
    expect((await claimRow(claim.id)).refundedMinor).toBe(6000);
  });

  it("🔴 a refund resolved as paid is not paid again when the claim is finalised", async () => {
    const { user, order, claim } = await inspectedClaim("ORD-F096-3");
    silenceNext = true;
    await expect(finalise(claim.id)).rejects.toThrow("fetch failed");
    const [attempt] = await prisma.orderRefundAttempt.findMany({ where: { orderId: order.id } });
    expect(attempt!.outcome).toBe("ERROR");

    // The operator finds the money on the statement.
    await resolveRefundAttempt({
      ...inRootOrg,
      attemptId: attempt!.id,
      outcome: "SUCCEEDED",
      note: "On the statement.",
      actorId: user.id,
    });
    await finalise(claim.id);

    expect(refunds, "the gateway is not asked again").toHaveLength(1);
    expect((await orderRow(order.id)).refundedCents).toBe(6000);
    const done = await claimRow(claim.id);
    expect([done.stateKey, done.refundedMinor]).toEqual(["finalised", 6000]);
  });

  // --- the card and the wallet share (#9: F-097) -----------------------------

  /** The store credit this order's claims gave back. */
  const walletCredited = (orderId: string) =>
    prisma.walletLedgerEntry
      .findMany({ where: { orderId, kind: "ORDER_REFUND", direction: "CREDIT" } })
      .then((rows) => rows.reduce((sum, row) => sum + row.amountMinor, 0));

  async function walletRefundable(refundable: boolean) {
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
    const config = { sale: { enabled: true, values: { wallet_refundable: refundable } } };
    await prisma.contentType.upsert({
      where: { key: "product" },
      update: { config },
      create: { key: "product", name: "Product", kind: "COLLECTION", config },
    });
    await bustSaleRules("product");
  }

  it("🔴 a return on an order paid by card and store credit gives back what it accepted (F-097)", async () => {
    // The card was asked for the whole accepted amount and the wallet's share
    // of the same amount was credited on top: €60 accepted, €72 back.
    const { order, claim } = await inspectedClaim("ORD-F097-1");
    await prisma.order.update({ where: { id: order.id }, data: { walletAppliedCents: 4000 } });
    await walletRefundable(true);

    await finalise(claim.id);

    // 40% of the order was store credit, so 40% of the return is.
    expect(refunds.map((r) => r.amountMinor)).toEqual([3600]);
    expect(await walletCredited(order.id)).toBe(2400);
    expect((await orderRow(order.id)).refundedCents).toBe(3600);
    expect((await claimRow(claim.id)).refundedMinor).toBe(6000);
  });

  it("🔴 the wallet's share stays where the shop's rule keeps it, and does not move onto the card (F-097)", async () => {
    // `wallet_refundable` was asked on an order's reversal only: a claim
    // credited the wallet whatever the shop had decided.
    const { order, claim } = await inspectedClaim("ORD-F097-2");
    await prisma.order.update({ where: { id: order.id }, data: { walletAppliedCents: 4000 } });
    await walletRefundable(false);

    await finalise(claim.id);

    expect(refunds.map((r) => r.amountMinor)).toEqual([3600]);
    expect(await walletCredited(order.id)).toBe(0);
    expect((await claimRow(claim.id)).refundedMinor).toBe(3600);
  });

  // --- what the claim says it gave back (#9: F-098) ---------------------------

  /** The `formattedRefund` the finalisation's notification carried. */
  const notifiedRefund = () =>
    notifyMock.notify.mock.calls
      .filter(([event]) => event === "claim.finalised")
      .map(([, params]) => (params as { formattedRefund: string }).formattedRefund);

  it("🔴 a claim on an order nobody paid says it gave back nothing (F-098)", async () => {
    // `refundedMinor` was written from the accepted amount on every way out,
    // so a claim on an unpaid order said €60 was refunded, and told the
    // customer so, with nothing sent anywhere.
    const { order, claim } = await inspectedClaim("ORD-F098-1");
    await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: "PENDING" } });

    await finalise(claim.id);

    expect(refunds).toHaveLength(0);
    expect((await claimRow(claim.id)).refundedMinor).toBe(0);
    expect(notifiedRefund()).toEqual(["EUR 0.00"]);
  });

  it("🔴 a claim records what the card refund allocated, not what it asked for (F-098)", async () => {
    // €70 of the card was already given back, so €30 is all the claim's €60
    // can still take from it.
    const { order, claim } = await inspectedClaim("ORD-F098-2");
    await prisma.order.update({ where: { id: order.id }, data: { refundedCents: 7000 } });

    await finalise(claim.id);

    expect(refunds.map((r) => r.amountMinor)).toEqual([3000]);
    expect((await claimRow(claim.id)).refundedMinor).toBe(3000);
    expect(notifiedRefund()).toEqual(["EUR 30.00"]);
  });

  // --- the shipping fee (#9: F-207) -------------------------------------------

  /** Raise, receive, accept and inspect a claim on one line of the order. */
  async function inspectedClaimOn(userId: string, orderId: string, lineId: string) {
    const claim = await raiseClaim(userId, {
      orderId,
      reasonKey: "withdrawal",
      items: [{ orderLineId: lineId, quantity: 1 }],
    });
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: userId,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});
    return claim;
  }

  it("🔴 a reason that refunds delivery gives the fee back, once per order (F-207)", async () => {
    // `refundsShipping` was stored on the reason and read by nothing.
    const { user, order, claim } = await inspectedClaim("ORD-F207-1");
    await prisma.order.update({
      where: { id: order.id },
      data: { shippingCents: 500, totalCents: 10500 },
    });
    await prisma.claimReason.update({
      where: { key: "withdrawal" },
      data: { refundsShipping: true },
    });

    await finalise(claim.id);
    const second = await inspectedClaimOn(user.id, order.id, order.lines[1]!.id);
    await finalise(second.id);

    // The €60 line and the €5 fee; then the €40 line, and the fee not again.
    expect(refunds.map((r) => r.amountMinor)).toEqual([6500, 4000]);
    expect((await claimRow(claim.id)).refundedMinor).toBe(6500);
    expect((await claimRow(second.id)).refundedMinor).toBe(4000);
    expect((await orderRow(order.id)).refundedCents).toBe(10500);
  });

  it("a reason that does not refund delivery keeps the fee (F-207)", async () => {
    const { order, claim } = await inspectedClaim("ORD-F207-2");
    await prisma.order.update({
      where: { id: order.id },
      data: { shippingCents: 500, totalCents: 10500 },
    });

    await finalise(claim.id);

    expect(refunds.map((r) => r.amountMinor)).toEqual([6000]);
  });
});
