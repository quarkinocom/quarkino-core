import { makeCoupon, upsertCoupon } from "../helpers/coupons.js";
import { LIVE_REDEMPTION_STATUSES } from "../../src/repositories/coupon/redemption.repository.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { releaseOrderCoupon } = await import("../../src/services/coupon/coupon-release.service.js");
const { rootReach } = await import("../helpers/access.js");
const { settlementOf } = await import("../../src/services/order/order-edit.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Handing a coupon redemption back (#284, M50 T50.6).
 *
 * 🔴 THE ORDER USED TO BE THE REDEMPTION RECORD. IT IS NOT ANY MORE (#829).
 *
 * D50.2 derived both gates from PAID orders carrying the code, so detaching the
 * code restored the global count AND that customer's own entitlement in one
 * write, with nothing to reconcile. That property is also what made a CLAIM
 * impossible — a `count(*)` has no row to lock — so W3.10 reversed the decision
 * and these cases now assert against `coupon_redemptions`.
 *
 * What did NOT change is what each case is about: a release still has to give
 * back the global use and the customer's own, still in money and not in flags.
 * `timesUsed` is a display counter that follows along; the invariant case below
 * proves it agrees with the ledger rather than trusting that it does.
 *
 * 🔴 AND AC 2 IS ASSERTED IN MONEY, NOT IN FLAGS.
 *
 * "The order no longer carries the discount" is satisfied by nulling a column
 * while leaving the total wrong. Every case here reads `totalCents`.
 */
describe("releasing a coupon redemption (#284)", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  async function coupon(code: string, timesUsed = 1) {
    return upsertCoupon({
      where: { code },
      update: { timesUsed },
      create: { code, isActive: true, timesUsed, rules: [] },
    });
  }

  /**
   * A €100 order that paid €90 after a €10 code, settled.
   *
   * `discountCents` 1000 and `manualDiscountCents` 0, so the code's share is
   * the whole discount. One case below adds a discretionary slice on top, which
   * is the part that must NOT come back.
   */
  async function paidOrderWithCoupon(code: string, over: Record<string, unknown> = {}) {
    seq += 1;
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@example.com",
      subtotalCents: 10000,
      discountCents: 1000,
      shippingCents: 0,
      totalCents: 9000,
      netCents: 7377,
      vatCents: 1623,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ productEntryId: null, title: "Bag", reference: `C-${seq}`, unitPriceCents: 10000 }],
    });
    const paid = await prisma.order.update({
      where: { id: order.id },
      data: {
        couponCode: code,
        stateKey: "paid",
        paymentStatus: "PAID",
        paidAt: new Date(),
        paidCents: 9000,
        ...over,
      },
    });
    // 🔴 And the LEDGER row, because since W3.10 (#829) that is what the gates
    // count. This fixture stands in for a checkout, and a checkout claims a
    // redemption in the same transaction as the order — so an order written
    // here without one would be an order that spent nothing, and every release
    // case below would pass against a budget nobody had taken.
    const row = await prisma.coupon.findUniqueOrThrow({ where: { code } });
    await prisma.couponRedemption.create({
      data: {
        couponId: row.id,
        rulebookId: row.rulebookId,
        orderId: paid.id,
        userId: paid.userId,
        status: "CONFIRMED",
        confirmedAt: new Date(),
      },
    });
    return paid;
  }

  /**
   * What the gates actually count (#829, W3.10).
   *
   * `HELD` and `CONFIRMED` spend a use; `RELEASED` does not. These replace
   * `countPaidOrdersWithCoupon`/`ForUser`, which counted paid orders carrying
   * the code and were deleted with the ledger — see the service's docblock for
   * why D50.2 was reversed.
   */
  const LIVE = { in: [...LIVE_REDEMPTION_STATUSES] };
  const redeemedOf = (code: string) =>
    prisma.couponRedemption.count({ where: { coupon: { code }, status: LIVE } });
  const redeemedByOf = (code: string, userId: string) =>
    prisma.couponRedemption.count({ where: { coupon: { code }, userId, status: LIVE } });

  const moneyOf = (orderId: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        couponCode: true,
        discountCents: true,
        manualDiscountCents: true,
        totalCents: true,
        netCents: true,
        subtotalCents: true,
        paidCents: true,
        walletAppliedCents: true,
      },
    });

  const timesUsedOf = (code: string) =>
    prisma.coupon.findUniqueOrThrow({ where: { code } }).then((c) => c.timesUsed);

  // --- AC1, AC2: the count comes back and the money moves --------------------

  it("restores the redemption and puts the discount back on the total", async () => {
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");
    expect(await redeemedOf("TENOFF")).toBe(1);

    const { restoredCents } = await releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach());

    expect(restoredCents).toBe(1000);
    // AC 1, and it is the DERIVED count that matters — this is what the gates
    // read, so this is what "the available uses increase by one" means.
    expect(await redeemedOf("TENOFF")).toBe(0);
    // AC 2 in money. A released coupon that leaves the total unchanged is the
    // bug the issue names, and nulling `couponCode` alone would produce it.
    const money = await moneyOf(order.id);
    expect(money).toMatchObject({
      couponCode: null,
      discountCents: 0,
      totalCents: 10000,
      // `subtotalCents` is pre-discount and must NOT move.
      subtotalCents: 10000,
    });
    expect(await timesUsedOf("TENOFF")).toBe(0);
  });

  it("restores that customer's own entitlement, not only the global count", async () => {
    // AC 5. It needs no separate code path — the per-customer gate counts the
    // same rows narrowed by `userId` — and that is precisely why it is worth
    // asserting: the property is a consequence of the design, and a future
    // refactor to a counter would break it silently.
    await coupon("MINE");
    const user = await prisma.user.create({ data: { email: `c${seq}@x.com` } });
    const order = await paidOrderWithCoupon("MINE", { userId: user.id });
    expect(await redeemedByOf("MINE", user.id)).toBe(1);

    await releaseOrderCoupon(order.id, "MINE", "admin-1", rootReach());

    expect(await redeemedByOf("MINE", user.id)).toBe(0);
  });

  // --- AC3 / D50.8: a paid order is permitted and nothing is charged ---------

  it("permits a paid order and surfaces the difference as owed, charging nothing", async () => {
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");

    const { order: released } = await releaseOrderCoupon(
      order.id,
      "TENOFF",
      "admin-1",
      rootReach(),
    );

    // The customer paid €90 and now owes €100. The gap is VISIBLE and derived,
    // never charged: taking the money is a separate, explicit act, which is the
    // rule the whole edit surface is built around.
    expect(settlementOf(released)).toEqual({ owedCents: 1000, refundableCents: 0 });
    expect((await moneyOf(order.id)).paidCents).toBe(9000);
  });

  it("gives back only what the CODE took, never the discretionary slice", async () => {
    // An operator agreed €5 off on the phone and a code took €10. Releasing the
    // code must not quietly withdraw a discount a person promised.
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF", {
      discountCents: 1500,
      manualDiscountCents: 500,
      totalCents: 8500,
    });

    const { restoredCents } = await releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach());

    expect(restoredCents).toBe(1000);
    expect(await moneyOf(order.id)).toMatchObject({
      discountCents: 500,
      manualDiscountCents: 500,
      totalCents: 9500,
    });
  });

  // --- AC8 / AC14: an ended campaign still gives the use back ---------------

  it("restores the count for a coupon whose campaign has ended", async () => {
    // The record must be truthful whatever the code's current status: the
    // customer did not use it, so the books must not say they did. Whether it
    // can be applied again is the ordinary rules' business, not this act's.
    const ended = await makeCoupon({
      data: { code: "OVER", isActive: false, timesUsed: 1, rules: [] },
    });
    const order = await paidOrderWithCoupon("OVER");

    await releaseOrderCoupon(order.id, "OVER", "admin-1", rootReach());

    expect(await redeemedOf("OVER")).toBe(0);
    expect(await timesUsedOf(ended.code)).toBe(0);
  });

  // --- refusals -------------------------------------------------------------

  it("refuses a code the order does not carry, and changes nothing", async () => {
    await coupon("TENOFF");
    await coupon("OTHER");
    const order = await paidOrderWithCoupon("TENOFF");
    const before = await moneyOf(order.id);

    await expect(
      releaseOrderCoupon(order.id, "OTHER", "admin-1", rootReach()),
    ).rejects.toMatchObject({
      messageKey: "coupon.not_on_order",
    });
    expect(await moneyOf(order.id)).toEqual(before);
    expect(await timesUsedOf("TENOFF")).toBe(1);
  });

  it("🔴 refuses a closed order, whose money belongs to a settled period (F-112)", async () => {
    // Releasing the code puts its discount back on the total, which makes the
    // customer owe more: money moves. A closed order is frozen for every edit
    // (`order_close.edit_closed`) and this path, which is not an edit, read no
    // `closedAt` at all.
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");
    await prisma.order.update({ where: { id: order.id }, data: { closedAt: new Date() } });
    const before = await moneyOf(order.id);

    await expect(
      releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach()),
    ).rejects.toMatchObject({ messageKey: "order_payment.order_closed" });
    expect(await moneyOf(order.id)).toEqual(before);
    expect(await timesUsedOf("TENOFF")).toBe(1);
  });

  it("is a no-op, not an error, when the code is already gone", async () => {
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");
    await releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach());

    // The requested end state IS the state. What it must not do is decrement a
    // second time — which is the same thing the race's loser does.
    const { restoredCents } = await releaseOrderCoupon(order.id, "TENOFF", "admin-2", rootReach());
    expect(restoredCents).toBe(0);
    expect(await timesUsedOf("TENOFF")).toBe(0);
    expect((await moneyOf(order.id)).totalCents).toBe(10000);
  });

  // --- AC4 / AC11: the race -------------------------------------------------

  it("restores exactly one use when two operators release the same redemption", async () => {
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");

    const [a, b] = await Promise.all([
      releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach()),
      releaseOrderCoupon(order.id, "TENOFF", "admin-2", rootReach()),
    ]);

    // One of them did the work and the other found it done. Which is which is
    // not the assertion — the sum is.
    expect([a.restoredCents, b.restoredCents].sort()).toEqual([0, 1000]);
    expect(await timesUsedOf("TENOFF")).toBe(0);
    // 🔒 The money, not the flag: a lost update here gives the customer €20
    // back on a €10 code, which is #573's shape on a discount.
    expect((await moneyOf(order.id)).totalCents).toBe(10000);
    expect((await moneyOf(order.id)).discountCents).toBe(0);
  });

  it("genuinely blocks on the order's row lock rather than merely interleaving", async () => {
    // The assertion above passes against a broken implementation if the two
    // calls never actually overlap — the trap §5 of the round contract records
    // five times over. This one proves they DO overlap, by holding the row and
    // watching the release wait, with a barrier that observes the database
    // rather than a timer.
    //
    // ⚠️ WHAT IT DOES NOT PROVE, established by breaking the code rather than
    // by reading it. Deleting the `FOR UPDATE` from the service leaves this
    // case GREEN, because the `UPDATE` inside the transaction takes the row
    // lock by itself — so what is observed here is that the release serialises
    // against a concurrent holder, not that the DECISION is taken inside the
    // lock. The case above is the one that catches a missing `FOR UPDATE`: with
    // the read unlocked, both releasers see the coupon and both restore it,
    // and it fails with `expected [ 1000, 1000 ] to deeply equal [ 0, 1000 ]`.
    // Neither case covers the other, and this comment exists because the
    // stronger-sounding one is the weaker.
    await coupon("TENOFF");
    const order = await paidOrderWithCoupon("TENOFF");

    let held = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
      held = true;
      await gate;
    });
    while (!held) await new Promise((resolve) => setImmediate(resolve));

    const blocked = releaseOrderCoupon(order.id, "TENOFF", "admin-1", rootReach());
    await waitForABlockedSession();
    // Still untouched while somebody else holds the row.
    expect(await timesUsedOf("TENOFF")).toBe(1);

    release();
    await holder;
    await blocked;
    expect(await timesUsedOf("TENOFF")).toBe(0);
  });

  /** Resolves once some session in THIS worker's database is waiting on a lock. */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  // --- AC15: a draft, whose codes were never a redemption -------------------

  it("refuses a draft, whose code was never a redemption, and points at the desk", async () => {
    // A draft's codes live in `order_coupons`, and BOTH gates count PAID
    // orders — so a draft's code was never a redemption and there is nothing to
    // give back. The desk's own `DELETE .../drafts/{id}/coupons/{code}` already
    // detaches it and recomputes against the remaining chain, which is AC 15
    // met by existing behaviour.
    //
    // Refused rather than delegated because that endpoint requires the version
    // the operator read, so two people editing one draft cannot overwrite each
    // other. Calling it from here would mean reading the version and handing it
    // straight back — supplying the value the check compares against, which
    // switches the guard off for this caller alone.
    const drop = await coupon("DROP", 5);
    seq += 1;
    const draft = await createOrder({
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
      lines: [{ productEntryId: null, title: "Bag", reference: `D-${seq}`, unitPriceCents: 10000 }],
    });
    await prisma.order.update({ where: { id: draft.id }, data: { stateKey: "draft" } });
    await prisma.orderCoupon.create({ data: { orderId: draft.id, couponId: drop.id } });

    await expect(
      releaseOrderCoupon(draft.id, "DROP", "admin-1", rootReach()),
    ).rejects.toMatchObject({
      messageKey: "coupon.release_not_a_redemption",
    });
    // Nothing handed back, because nothing was ever taken — and the code is
    // still on the draft, because refusing must not half-do the work.
    expect(await timesUsedOf("DROP")).toBe(5);
    expect(await prisma.orderCoupon.count({ where: { orderId: draft.id } })).toBe(1);
  });

  // --- AC12: the invariant --------------------------------------------------

  it("keeps timesUsed equal to the derived count across a seeded corpus", async () => {
    // The DoD's invariant. `timesUsed` is display-only and the gates read the
    // derived count, so a drift between them is invisible in behaviour and
    // visible only here — which is the whole reason to assert it over a corpus
    // rather than on one happy path.
    const codes = ["AAA", "BBB", "CCC"];
    for (const code of codes) await coupon(code, 0);

    const orders: { code: string; id: string }[] = [];
    for (const code of codes) {
      for (let n = 0; n < 3; n += 1) {
        const order = await paidOrderWithCoupon(code);
        await prisma.coupon.update({ where: { code }, data: { timesUsed: { increment: 1 } } });
        orders.push({ code, id: order.id });
      }
    }

    // Release a scattering of them, including two of one code.
    for (const target of [orders[0]!, orders[1]!, orders[4]!, orders[8]!]) {
      await releaseOrderCoupon(target.id, target.code, "admin-1", rootReach());
    }

    for (const code of codes) {
      expect(await timesUsedOf(code), `timesUsed drifted for ${code}`).toBe(await redeemedOf(code));
    }
  });
  // --- the history the release leaves behind --------------------------------

  it("records the release in the order's change history", async () => {
    // Found by `history-writes.test.ts` after this service was written: the
    // release moves `couponCode`, `discountCents` and `totalCents`, all three
    // tracked, and it was writing them behind the history's back. "What did
    // this total used to be" is the first question a disputed release asks.
    const code = "TRACE";
    await coupon(code, 3);
    const order = await paidOrderWithCoupon(code);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });

    await releaseOrderCoupon(order.id, code, "admin-1", rootReach());

    const records = await prisma.changeRecord.findMany({
      where: { targetType: "order", targetId: order.id },
      include: { fields: true },
    });
    expect(records).toHaveLength(1);

    const byField = new Map(records[0]!.fields.map((field) => [field.field, field]));
    expect([...byField.keys()].sort()).toEqual([
      "couponCode",
      "discountCents",
      // It was paid, and now owes what the code took off (#79).
      "paymentStatus",
      "totalCents",
      // The VAT inside the discount comes back with it (F-113).
      "vatCents",
    ]);
    expect(byField.get("paymentStatus")).toMatchObject({
      oldValue: "PAID",
      newValue: "PARTIALLY_PAID",
    });
    expect(byField.get("couponCode")!.oldValue).toBe(code);
    expect(byField.get("couponCode")!.newValue).toBeNull();
    expect(byField.get("totalCents")!.oldValue).toBe(String(before.totalCents));
    expect(Number(byField.get("totalCents")!.newValue)).toBeGreaterThan(before.totalCents);
  });
});
