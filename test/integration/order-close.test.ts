import { composeFirstParty } from "../helpers/composition.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { rootReach } = await import("../helpers/access.js");
const { closeOrder, listOrderReopens, reopenOrder } =
  await import("../../src/services/order/order-close.service.js");
const { addLineToOrder, removeLineFromOrder, setOrderAddress, loadEditableOrder } =
  await import("../../src/services/order/order-edit.service.js");
const { refundOrderPayment } = await import("../../src/services/order/refund-claim.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

import type { PaymentProvider } from "../../src/services/payments/providers/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

// An order's creation states a domain event, which is read from the composed units (M76 T76.3): this
// file builds no app.
await composeFirstParty();

/**
 * Closing an order, and reopening one (#278, M50 T50.5a).
 *
 * 🔴 THE BOUNDARY IS POROUS IN ONE DIRECTION, AND THAT IS THE WHOLE FEATURE.
 *
 * A closed order is shut to EDITING and open to MONEY. AC 3 says so and the
 * issue says it is the criterion most likely to be got wrong — which is exactly
 * right, because a suite that tests only the shut half passes completely while
 * describing a system that refuses to refund people. Both halves are here, and
 * the money half is asserted through the refund path rather than inferred from
 * the policy function not being called.
 *
 * 🔴 AND CLOSING IS NOT THE SAME FACT AS `isTerminal`.
 *
 * Terminal already freezes editing, so on a delivered order the refusals
 * overlap and a careless test cannot tell which rule produced them. Every
 * refusal below is asserted by its MESSAGE KEY: `order_close.edit_closed` is
 * the closure speaking, `order_desk.edit_terminal` is the state, and a test
 * that accepted either would pass with the feature deleted.
 */
describe("closing an order (#278)", () => {
  let seq = 0;

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
  };

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    addTestPaymentProvider(fake);
  });

  afterEach(() => removeTestPaymentProvider("fake"));

  const ACTOR = "admin-1";

  async function makeOrder(stateKey: string, over: Record<string, unknown> = {}) {
    seq += 1;
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@example.com",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [
        { productEntryId: null, title: "Bag", reference: `REF-${seq}`, unitPriceCents: 6000 },
        { productEntryId: null, title: "Belt", reference: `REF-B${seq}`, unitPriceCents: 4000 },
      ],
    });
    return prisma.order.update({ where: { id: order.id }, data: { stateKey, ...over } });
  }

  /** A settled €100 card order, delivered — the ordinary thing to close. */
  const deliveredPaidOrder = () =>
    makeOrder("delivered", {
      paymentStatus: "PAID",
      paymentProviderKey: "fake",
      paymentIntentId: `pi_${Math.random().toString(36).slice(2)}`,
      paidAt: new Date(),
      paidCents: 10000,
    });

  /**
   * The reopen rows for ONE order, oldest first.
   *
   * Scoped to the order and never counted globally: `order_reopens` is small
   * today and a global count would be the wrong instrument the moment anything
   * else writes it. Naming the order makes the assertion exact.
   */
  const reopensFor = (orderId: string) =>
    prisma.orderReopen.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });

  /** The refusal's message key, or `null` if the call unexpectedly succeeded. */
  async function refusalKey(run: () => Promise<unknown>): Promise<string | null> {
    try {
      await run();
      return null;
    } catch (error) {
      return (error as { messageKey?: string }).messageKey ?? String(error);
    }
  }

  // --- AC1: the closure is recorded, with an actor and a timestamp ----------

  it("stamps the closure with the actor and the time", async () => {
    const order = await deliveredPaidOrder();
    const before = Date.now();
    const closed = await closeOrder(order.id, ACTOR, rootReach());

    expect(closed.closedByAdminId).toBe(ACTOR);
    expect(closed.closedAt).toBeInstanceOf(Date);
    expect(closed.closedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("refuses to close an order that is already closed", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());
    expect(await refusalKey(() => closeOrder(order.id, "admin-2", rootReach()))).toBe(
      "order_close.already_closed",
    );
  });

  // --- AC8, AC9, AC10: which orders may be closed (D50.6) -------------------

  it("refuses a non-terminal order and names the state it is in", async () => {
    // Freezing an order that still has somewhere to go would produce one that
    // can neither be edited nor advanced.
    const order = await makeOrder("paid", { paymentStatus: "PAID", paidAt: new Date() });
    expect(await refusalKey(() => closeOrder(order.id, ACTOR, rootReach()))).toBe(
      "order_close.not_finished",
    );
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.closedAt).toBeNull();
  });

  it.each(["cancelled", "refunded"])(
    "closes a %s order — a finished order is finished whatever finished it",
    async (stateKey) => {
      // AC 8 asks for the decision to be stated rather than left to whichever
      // branch runs first. It is `isTerminal`, not `delivered`: these two are as
      // much part of the period as a delivered order, and their figures are the
      // ones a restatement would move.
      const order = await makeOrder(stateKey);
      const closed = await closeOrder(order.id, ACTOR, rootReach());
      expect(closed.closedAt).not.toBeNull();
    },
  );

  it("refuses an order whose state the workflow no longer knows", async () => {
    const order = await makeOrder("delivered");
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "retired_state" } });
    expect(await refusalKey(() => closeOrder(order.id, ACTOR, rootReach()))).toBe(
      "order_close.state_unknown",
    );
  });

  // --- AC2: shut to editing, and the refusal names the CLOSURE --------------

  it("refuses every ordinary mutation, naming the closure rather than the state", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());
    const [, second] = await prisma.orderLine.findMany({
      where: { orderId: order.id },
      orderBy: { id: "asc" },
    });

    // Each path separately, because the claim is that EVERY route reaches the
    // same chokepoint — not that the policy function has the right opinion.
    const addLine = () =>
      addLineToOrder(
        order.id,
        {
          productEntryId: "x",
          title: "Another",
          unitPriceCents: 1000,
          kind: "PHYSICAL",
        },
        rootReach(),
        { capabilities: new Set(["order_discounts:manage"]) },
      );
    const removeLine = () => removeLineFromOrder(order.id, second!.id, rootReach());
    const changeAddress = () =>
      setOrderAddress(
        order.id,
        { address1: "Elsewhere", city: "Rome", zip: "00100", countryCode: "IT" },
        rootReach(),
      );

    for (const [name, run] of [
      ["add a line", addLine],
      ["remove a line", removeLine],
      ["change the address", changeAddress],
    ] as const) {
      // `order_desk.edit_terminal` would be TRUE of this order and useless: it
      // tells an operator the order is finished when what they need to know is
      // that somebody closed the period and a reopen is the way back.
      expect(await refusalKey(run), name).toBe("order_close.edit_closed");
    }
  });

  it("says the same thing on the policy an operator reads before composing an edit", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());
    const { policy } = await loadEditableOrder(order.id, rootReach());
    expect(policy).toMatchObject({
      mayEditLines: false,
      mayEditAddress: false,
      refusedBecause: "order_close.edit_closed",
      amountChangesRefusedBecause: "order_close.edit_closed",
    });
  });

  it("leaves an OPEN order editable — the freeze is the closure, not the feature", async () => {
    // The control case. Without it every assertion above passes against a
    // policy that refuses everything.
    const order = await makeOrder("paid", { paymentStatus: "PAID", paidAt: new Date() });
    const { policy } = await loadEditableOrder(order.id, rootReach());
    expect(policy.refusedBecause).toBeNull();
    expect(policy.mayEditLines).toBe(true);
  });

  // --- AC3, AC15: open to money ---------------------------------------------

  it("still refunds a closed order — closing is an editing boundary, not a money one", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());

    await expect(refundOrderPayment(order.id)).resolves.not.toThrow();
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.refundedCents).toBe(10000);
    // And the order is still closed: a refund is not an edit and must not
    // silently reopen the period it belongs to.
    expect(after.closedAt).not.toBeNull();
  });

  it("still accepts a claim raised against a closed order", async () => {
    // The second money path, asserted separately. One passing does not prove
    // the other: they reach the order through different services, and only one
    // of them consults the edit policy at all.
    const { seedClaimWorkflowForTest } = await import("../helpers/db.js");
    await seedClaimWorkflowForTest();
    const { raiseClaim } = await import("../../src/services/order/claim/claim.service.js");

    seq += 1;
    const user = await prisma.user.create({ data: { email: `claimant-${seq}@x.com` } });
    const created = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: user.id,
      email: user.email!,
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [
        { productEntryId: null, title: "Bag", reference: `REF-C${seq}`, unitPriceCents: 10000 },
      ],
    });
    const order = await prisma.order.update({
      where: { id: created.id },
      data: {
        stateKey: "delivered",
        paymentStatus: "PAID",
        paidAt: new Date(),
        paidCents: 10000,
        // The withdrawal window runs from the delivery EVENT, not a column.
        events: { create: { type: "delivered", message: "Delivered." } },
      },
    });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    await closeOrder(order.id, ACTOR, rootReach());

    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: line.id, quantity: 1 }],
    });
    expect(claim.id).toBeTruthy();
  });

  // --- AC5, AC13, AC14: reopening is a history ------------------------------

  it("requires a reason, and writes nothing when there is none", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());

    for (const reason of ["", "   "]) {
      // `"   "` is a string of length three and a reason of length zero. The
      // schema's `minLength` catches the first and only the service catches
      // the second, which is why the service trims rather than trusting it.
      expect(await refusalKey(() => reopenOrder(order.id, ACTOR, reason, rootReach()))).toBe(
        "order_close.reopen_reason_required",
      );
    }
    expect(await reopensFor(order.id)).toHaveLength(0);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt,
    ).not.toBeNull();
  });

  it("refuses to reopen an order that is not closed", async () => {
    const order = await deliveredPaidOrder();
    expect(await refusalKey(() => reopenOrder(order.id, ACTOR, "why", rootReach()))).toBe(
      "order_close.not_closed",
    );
  });

  it("lifts the closure and records who lifted it and why", async () => {
    const order = await deliveredPaidOrder();
    const closed = await closeOrder(order.id, ACTOR, rootReach());
    const reopened = await reopenOrder(order.id, "admin-2", "  VAT correction  ", rootReach());

    expect(reopened.closedAt).toBeNull();
    expect(reopened.closedByAdminId).toBeNull();

    const [row, ...rest] = await reopensFor(order.id);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ actorId: "admin-2", reason: "VAT correction" });
    // The closure it reversed, copied rather than joined — the order's own
    // `closedAt` is null now and will be a different value after the next one.
    expect(row!.closedAt.getTime()).toBe(closed.closedAt!.getTime());

    // And its record can be corrected again, which is the point of reopening it
    // (F-200). The goods and the money of a finished order stay as they are.
    const { policy } = await loadEditableOrder(order.id, rootReach());
    expect(policy).toMatchObject({
      refusedBecause: null,
      mayEditAddress: true,
      mayEditLines: false,
      amountChangesRefusedBecause: "order_desk.edit_terminal",
    });
  });

  it("keeps every reversal — two reopens leave two rows, and the first is untouched", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());
    await reopenOrder(order.id, "admin-2", "first correction", rootReach());
    const [first] = await reopensFor(order.id);

    await closeOrder(order.id, "admin-3", rootReach());
    await reopenOrder(order.id, "admin-4", "second correction", rootReach());

    const rows = await reopensFor(order.id);
    // A `reopenedAt` column would answer this question once and overwrite its
    // own answer here — and an order reopened twice is precisely what somebody
    // investigating a restated period is looking for.
    expect(rows.map((r) => `${r.actorId}:${r.reason}`)).toEqual([
      "admin-2:first correction",
      "admin-4:second correction",
    ]);
    // Append-only: the earlier row is byte-identical to what it was, including
    // the closure it named, which is NOT the closure the second row names.
    expect(rows[0]).toEqual(first);
    expect(rows[0]!.closedAt.getTime()).not.toBe(rows[1]!.closedAt.getTime());

    // Closing a third time leaves both where they are.
    await closeOrder(order.id, "admin-5", rootReach());
    expect(await reopensFor(order.id)).toHaveLength(2);
  });

  it("pages the history oldest first", async () => {
    const order = await deliveredPaidOrder();
    for (const n of [1, 2, 3]) {
      await closeOrder(order.id, ACTOR, rootReach());
      await reopenOrder(order.id, ACTOR, `reason ${n}`, rootReach());
    }

    const page1 = await listOrderReopens(order.id, rootReach(), { page: 1, pageSize: 2 });
    expect(page1.total).toBe(3);
    expect(page1.reopens.map((r) => r.reason)).toEqual(["reason 1", "reason 2"]);
    const page2 = await listOrderReopens(order.id, rootReach(), { page: 2, pageSize: 2 });
    expect(page2.reopens.map((r) => r.reason)).toEqual(["reason 3"]);
  });

  // --- AC7/AC17: a closed order's figures do not move -----------------------

  it("leaves a closed order's reported figures identical after a refused mutation", async () => {
    const order = await deliveredPaidOrder();
    await closeOrder(order.id, ACTOR, rootReach());

    const figures = () =>
      prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        select: {
          subtotalCents: true,
          totalCents: true,
          netCents: true,
          vatCents: true,
          discountCents: true,
        },
      });
    const before = await figures();

    await refusalKey(() =>
      addLineToOrder(
        order.id,
        {
          productEntryId: "x",
          title: "Sneaked in",
          unitPriceCents: 5000,
          kind: "PHYSICAL",
        },
        rootReach(),
        { capabilities: new Set(["order_discounts:manage"]) },
      ),
    );

    // Byte-identical, and the line count too: a refusal that threw AFTER
    // writing the line would leave these figures alone and still be a defect.
    expect(await figures()).toEqual(before);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(2);
  });
});
