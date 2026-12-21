import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeCoupon } from "../helpers/coupons.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { claimCouponRedemption } = await import("../../src/services/coupon/redemption.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { runDueAutoTransitions } =
  await import("../../src/services/order/workflow/auto-transition.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A redemption's whole life, and why the owner's decision had two halves
 * (#829, W3.10).
 *
 * The ledger changed what an UNPAID order costs. Before it, the caps counted
 * paid orders, so a checkout in flight consumed nothing; a `HELD` claim spends
 * a use from the moment the order exists. That is what makes the race closable
 * and it is also a new way to leak: **an abandoned checkout would hold somebody
 * else's budget forever.**
 *
 * So the cases below are not four features. They are one:
 *
 *   claim → the next buyer is refused        (the cap now bites immediately)
 *   settle → confirmed                       (the use is spent for good)
 *   cancel → released, the code works again  (#284's restoration, automatic)
 *   abandon → the CLOCK releases it          (what makes the first line safe)
 *
 * The last one is the half that is easy to leave out, and leaving it out would
 * ship a single-use campaign that dies on its first abandoned tab.
 */
describe("a coupon redemption's lifecycle (#829)", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    bustWorkflowCache();
    vi.clearAllMocks();
  });

  /** A single-use code, the smallest cap that can be observed at all. */
  async function singleUse() {
    seq += 1;
    return makeCoupon({
      data: {
        code: `ONCE${seq}`,
        isActive: true,
        rules: [
          { type: "USAGE_LIMIT", config: { maxTotal: 1 } },
          { type: "PERCENTAGE", config: { percent: 50 } },
        ],
      },
    });
  }

  /** An order sitting in `pending_payment`, exactly where a checkout leaves it. */
  async function unpaidOrder(code: string, userId: string | null = null) {
    seq += 1;
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          orderNumber: `LIFE-${seq}`,
          email: `buyer-${seq}@example.test`,
          userId,
          stateKey: "pending_payment",
          currency: "EUR",
          subtotalCents: 10000,
          discountCents: 5000,
          totalCents: 5000,
          netCents: 5000,
          vatCents: 0,
          couponCode: code,
        },
      });
      await claimCouponRedemption(tx, {
        code,
        rulebookVersionId: null,
        discountMinor: 0,
        orderId: order.id,
        userId,
        organizationId: order.organizationId,
      });
      return order;
    });
  }

  const statusesOf = (code: string) =>
    prisma.couponRedemption
      .findMany({ where: { coupon: { code } }, select: { status: true } })
      .then((rows) => rows.map((row) => row.status));

  it("a HELD claim already spends the use — the next buyer is refused", async () => {
    // The change an operator will notice. Before the ledger this second order
    // would have been created happily, because the caps counted PAID orders and
    // an unpaid one was invisible to them.
    const coupon = await singleUse();
    await unpaidOrder(coupon.code);

    await expect(unpaidOrder(coupon.code)).rejects.toMatchObject({
      messageKey: "coupon.usage_limit_reached",
    });
    expect(await statusesOf(coupon.code)).toEqual(["HELD"]);
  });

  it("settling confirms it, and it stays spent", async () => {
    const coupon = await singleUse();
    const order = await unpaidOrder(coupon.code);

    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });

    expect(await statusesOf(coupon.code)).toEqual(["CONFIRMED"]);
    // Still counted — CONFIRMED and HELD both spend a use, which is the whole
    // arithmetic of the three-member enum.
    await expect(unpaidOrder(coupon.code)).rejects.toMatchObject({
      messageKey: "coupon.usage_limit_reached",
    });
  });

  it("cancelling an unpaid order gives the use back, and the code works again", async () => {
    const coupon = await singleUse();
    const order = await unpaidOrder(coupon.code);

    await transitionOrder(
      order.id,
      "cancelled",
      { kind: "system", reason: "test" },
      {
        confirm: true,
      },
    );

    expect(await statusesOf(coupon.code)).toEqual(["RELEASED"]);
    // And the proof that RELEASED does not count: somebody else can have it.
    const next = await unpaidOrder(coupon.code);
    expect(next.id).toBeTruthy();
    expect((await statusesOf(coupon.code)).sort()).toEqual(["HELD", "RELEASED"]);
  });

  it("cancelling a PAID order gives back a CONFIRMED use too", async () => {
    // #284's restoration, reaching the automatic path. An operator releasing a
    // code by hand was already covered; a cancelled order was not, and a
    // release that only reached `HELD` would leave every cancelled paid order
    // holding its use forever.
    const coupon = await singleUse();
    const order = await unpaidOrder(coupon.code);
    await transitionOrder(order.id, "paid", { kind: "system", reason: "test" });
    expect(await statusesOf(coupon.code)).toEqual(["CONFIRMED"]);

    await transitionOrder(
      order.id,
      "cancelled",
      { kind: "system", reason: "test" },
      {
        confirm: true,
      },
    );
    expect(await statusesOf(coupon.code)).toEqual(["RELEASED"]);
  });

  it("🔴 the clock releases an ABANDONED checkout — the half that makes HELD safe", async () => {
    // Nobody cancels an abandoned order. There is no person on the other end of
    // it: the tab was closed. Without this the first case in this file is a
    // permanent denial rather than a temporary one, and a single-use campaign
    // dies on its first abandoned checkout.
    const coupon = await singleUse();
    const abandoned = await unpaidOrder(coupon.code);

    // Not yet: the window is 48 hours and this order is seconds old. Asserted
    // BEFORE the ageing, because a sweep that fired on everything would pass
    // the second half of this test and be catastrophic.
    expect(await runDueAutoTransitions()).toMatchObject({ moved: 0 });
    expect(await statusesOf(coupon.code)).toEqual(["HELD"]);

    await prisma.order.update({
      where: { id: abandoned.id },
      data: { updatedAt: new Date(Date.now() - 49 * 60 * 60 * 1000) },
    });

    expect(await runDueAutoTransitions()).toMatchObject({ moved: 1 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: abandoned.id } })).stateKey).toBe(
      "cancelled",
    );
    expect(await statusesOf(coupon.code)).toEqual(["RELEASED"]);

    // And the budget is genuinely back: the next buyer gets it.
    const next = await unpaidOrder(coupon.code);
    expect(next.id).toBeTruthy();
  });

  it("the clock refuses an order whose money arrived while it was ageing", async () => {
    // `guard.payment_unsettled`, wired for the first time by this bundle. The
    // state would normally have moved to `paid` as well, so this is the webhook
    // race: the money landed, the state has not caught up, and the sweep must
    // not cancel a paid order out from under it.
    const coupon = await singleUse();
    const order = await unpaidOrder(coupon.code);
    await prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: "PAID",
        updatedAt: new Date(Date.now() - 49 * 60 * 60 * 1000),
      },
    });

    expect(await runDueAutoTransitions()).toMatchObject({ moved: 0, failed: 1 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "pending_payment",
    );
    // The use is untouched: refusing to cancel must not half-release anything.
    expect(await statusesOf(coupon.code)).toEqual(["HELD"]);
  });

  it("🔴 the clock leaves an order with a deposit, and one with a receipt handed in (F-104)", async () => {
    // The guard refused PAID only. An order with a deposit taken at the desk,
    // or with a transfer whose receipt is waiting for an operator, was
    // cancelled by the sweep through the edge that refunds nothing: the
    // deposit was kept and the transfer had nothing left to pay.
    const old = new Date(Date.now() - 49 * 60 * 60 * 1000);
    const deposit = await unpaidOrder((await singleUse()).code);
    await prisma.order.update({
      where: { id: deposit.id },
      data: { paymentStatus: "PARTIALLY_PAID", paidCents: 2000, updatedAt: old },
    });
    const receipt = await unpaidOrder((await singleUse()).code);
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "offline",
        direction: "IN",
        amountMinor: 5000,
        currencyCode: "EUR",
        status: "CLAIMED",
        relatedType: "order",
        relatedId: receipt.id,
      },
    });
    await prisma.order.update({ where: { id: receipt.id }, data: { updatedAt: old } });

    expect(await runDueAutoTransitions()).toMatchObject({ moved: 0, failed: 2 });
    for (const order of [deposit, receipt]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
        "pending_payment",
      );
    }
  });
});
