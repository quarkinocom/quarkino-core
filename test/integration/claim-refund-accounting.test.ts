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
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * The organisation these fixtures have always been in, now said out loud.
 *
 * `Order.organizationId` defaults to `org_root`, so every claim raised here has
 * been a root-organisation claim from the start. #692 did not change which rows
 * these tests see; it made the caller state the bound instead of leaving the
 * query unbounded and calling the result the same thing.
 */
const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A claim refund counts against the order it left (#665).
 *
 * 🔴 THE DEFECT, AND WHY IT IS WORSE THAN #573.
 *
 * `pre.refund_claim` bounded itself by reading `order.refundedCents` and then
 * never wrote it: `refundedMinor` landed on the CLAIM, and nothing in the claim
 * path ever incremented the order's total. So a claim accepted for €60 paid €60
 * out and left `Order.refundedCents` at 0; an ordinary refund on the same order
 * then computed `remaining = 100 − 0 = 100` and paid €100 as well.
 *
 * **€160 left a €100 order — sequentially. One operator, no race at all.** Both
 * records were internally consistent and neither was wrong on its own; the
 * discrepancy existed only on the gateway's statement.
 *
 * So this file counts what reached the GATEWAY, exactly as the #573 tests do,
 * and for exactly the same reason: reading either record proves nothing.
 */
describe("a claim refund counts against the order (#665)", () => {
  /** What actually reached the gateway — from BOTH paths, in one list. */
  let refunds: PaymentRefundInput[] = [];

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: (input) => {
      refunds.push(input);
      return Promise.resolve({ kind: "gateway" as const, ref: `re_${refunds.length}` });
    },
  };

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    // The wallet-paid cases below reach `effect.refund_to_wallet`, which needs a
    // real currency row behind the wallet it credits.
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    refunds = [];
    addTestPaymentProvider(fake);
    vi.clearAllMocks();
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /**
   * A €100 card order of two lines — €60 and €40 — with a claim raised against
   * the €60 one. The split is what lets the claim refund PART of the order, so
   * "what is left afterwards" has a value worth asserting.
   */
  async function orderWithClaimOnTheSixtyLine(number: string) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        { title: "Tote", unitPriceMinor: 60_00, netMinor: 49_18, taxMinor: 10_82 },
        { title: "Strap", unitPriceMinor: 40_00, netMinor: 32_79, taxMinor: 7_21 },
      ],
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "delivered", paymentProviderKey: "fake" },
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });

    const reloaded = (await findOrderById(order.id))!;
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded));
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: reloaded.lines[0]!.id, quantity: 1 }],
    });
    return { user, order: reloaded, claim };
  }

  /** Take the claim all the way to `finalised`, accepting its one item. */
  async function finalise(claimId: string, userId: string) {
    await transitionClaim(claimId, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claimId },
      include: { items: true },
    });
    await decideClaimItem(claimId, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: userId,
    });
    await transitionClaim(claimId, "inspected", { kind: "system", reason: "t" }, {});
    return transitionClaim(claimId, "finalised", { kind: "system", reason: "t" }, {});
  }

  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });

  // --- AC2: the claim refund lands on the order -----------------------------

  it("increases the order's refunded total by the card portion the claim paid out", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-1");

    await finalise(claim.id, user.id);

    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amountMinor).toBe(6000);
    // ⚠️ THE SABOTAGE TARGET. Before the fix this was 0, and that single zero
    // is the whole defect: it is what told the next refund the order was
    // untouched.
    expect((await orderRow(order.id)).refundedCents).toBe(6000);
  });

  it("🔴 F-101: a return on an order paid in cash says what a person owes, and claims no refund", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-F101-1");
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: null, paymentProviderKey: null },
    });
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "cash",
        amountMinor: 10000,
        currencyCode: "EUR",
        status: "CONFIRMED",
        relatedType: "order",
        relatedId: order.id,
      },
    });

    await finalise(claim.id, user.id);

    expect(refunds).toEqual([]);
    expect((await orderRow(order.id)).refundedCents).toBe(0);
    const due = await prisma.orderEvent.findMany({
      where: { orderId: order.id, type: "refund_due" },
    });
    expect(due.map((event) => event.metadata)).toEqual([{ amountMinor: 6000, claimId: claim.id }]);
  });

  // --- AC3: the claim keeps its own record ----------------------------------

  it("still records the claim's own amount on the claim, as it always did", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-2");

    await finalise(claim.id, user.id);

    // The Claim's `refundedMinor` is not replaced by the order's total and does
    // not stop being written — it simply stops being the ONLY record. "What did
    // this return give back" and "what has this order given back" are different
    // questions and both keep their answer.
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).refundedMinor).toBe(
      6000,
    );
    expect((await orderRow(order.id)).refundedCents).toBe(6000);
  });

  // --- AC1: the sequential case, named --------------------------------------

  it("bounds an ordinary refund by what a claim refund already paid — €160 cannot leave a €100 order", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-3");

    // 1. A return is accepted for €60. The gateway pays €60.
    await finalise(claim.id, user.id);
    expect(refunds.map((r) => r.amountMinor)).toEqual([6000]);

    // 2. The customer is then refunded through the ordinary order path — the
    //    same decision `pre.refund_payment` makes, with nothing between.
    await refundOrderPayment(order.id);

    // 🔒 THE ASSERTION, and it counts the GATEWAY. Before the fix this list was
    // [6000, 10000]: €160 out of a €100 order, sequentially, with both records
    // internally consistent and neither of them wrong on its own.
    const paidOut = refunds.reduce((sum, r) => sum + (r.amountMinor ?? 0), 0);
    expect(refunds.map((r) => r.amountMinor)).toEqual([6000, 4000]);
    expect(paidOut, "€160 must never leave a €100 order").toBe(10000);
    expect((await orderRow(order.id)).refundedCents).toBe(10000);
  });

  // --- the card/wallet split, in BOTH directions ----------------------------

  it("increments by the CARD portion only, so store credit is not counted as a card refund", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-5");
    // €70 of the €100 was paid with store credit, so the gateway only ever
    // captured €30 (M29 T29.17c). The claim accepts its €60 line, and splits it
    // in the order's own proportion (#9: F-097): €42 of store credit through
    // `effect.refund_claim_to_wallet`, €18 to the card.
    await prisma.order.update({
      where: { id: order.id },
      data: { walletAppliedCents: 7000 },
    });

    await finalise(claim.id, user.id);

    // ⚠️ BOTH DIRECTIONS MATTER, and they fail differently.
    //
    // Sending the claim's full €60 would ask the gateway for money it never
    // took, and be rejected. Incrementing by €60 while sending €30 would be the
    // opposite mistake: it would bound the NEXT refund by money the provider
    // never captured, so a legitimate refund would be refused — paying twice
    // traded for paying nothing. The amount sent and the amount recorded must
    // be the same figure, and that figure is the card portion.
    //
    // 🔴 It used to send €30 — the whole €60 clamped to what the card took —
    // while the wallet got its €42 share on top: €72 back for a €60 return.
    expect(refunds.map((r) => r.amountMinor)).toEqual([1800]);
    expect((await orderRow(order.id)).refundedCents).toBe(1800);
    // The claim's own record is everything it gave back: the card's €18 and
    // the store credit's €42.
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).refundedMinor).toBe(
      6000,
    );
    // …and nothing legitimate is refused: the €12 the card still holds is
    // the €40 line's card share, refundable by an ordinary refund.
    await refundOrderPayment(order.id);
    expect(refunds.map((r) => r.amountMinor)).toEqual([1800, 1200]);
    expect((await orderRow(order.id)).refundedCents).toBe(3000);
  });

  it("does not refuse the card refund that is still owed after a smaller claim", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-6");
    // €20 on store credit: the gateway took €80. The claim gives back €60, of
    // which €12 is store credit and €48 card (#9: F-097), and €32 of card money
    // is still legitimately refundable afterwards.
    await prisma.order.update({
      where: { id: order.id },
      data: { walletAppliedCents: 2000 },
    });

    await finalise(claim.id, user.id);
    expect(refunds.map((r) => r.amountMinor)).toEqual([4800]);

    await refundOrderPayment(order.id);
    expect(refunds.map((r) => r.amountMinor)).toEqual([4800, 3200]);
    expect((await orderRow(order.id)).refundedCents).toBe(8000);
  });

  it("leaves nothing for an ordinary refund once a claim has given the whole order back", async () => {
    const { user, order, claim } = await orderWithClaimOnTheSixtyLine("ORD-R665-4");
    await finalise(claim.id, user.id);
    // Spend the rest through the order path, then ask again.
    await refundOrderPayment(order.id);
    expect(refunds).toHaveLength(2);

    expect(await refundOrderPayment(order.id)).toBeNull();
    expect(refunds, "a spent balance reaches the gateway not at all").toHaveLength(2);
    expect((await orderRow(order.id)).refundedCents).toBe(10000);
  });
});
