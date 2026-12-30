import { composeFirstParty } from "../helpers/composition.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { claimOrderRefund, refundOrderPayment, refundIdempotencyKey, REFUND_IN_FLIGHT_MS } =
  await import("../../src/services/order/refund-claim.js");
const { resolveRefundAttempt } =
  await import("../../src/services/order/refund-resolution.service.js");

import type {
  PaymentProvider,
  PaymentRefundInput,
} from "../../src/services/payments/providers/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

// An order's creation states a domain event, which is read from the composed units (M76 T76.3): this
// file builds no app.
await composeFirstParty();

/**
 * Concurrent card refunds (#573).
 *
 * 🔴 WHAT THESE TESTS ASSERT, AND WHY IT IS NOT THE DATABASE.
 *
 * In the failure case the database is CONSISTENT. Two €60 refunds on a €100
 * order both read `refundedCents = 0`, both call the gateway, and both write
 * 60 — so the order says €60 and looks perfectly reasonable while €120 has
 * left. Reading the order proves nothing. The gateway is where the truth is, so
 * every assertion below counts calls to a fake provider.
 *
 * 🔴 AND WHY THEY RACE `refundOrderPayment` RATHER THAN `transitionOrder`.
 *
 * Two concurrent `transitionOrder` calls serialise on the connection pool long
 * before they reach the decision, and pass against ANY implementation including
 * the broken one — the trap M48 hit on T48.3b and M42 on #662. So the smallest
 * unit that carries the property is raced directly, with both callers handed
 * the same order id, and only the lock decides.
 *
 * ## What each guard is worth, established by breaking it
 *
 * Recorded because a green suite credits nothing on its own, and because the
 * obvious reading of two of these is wrong:
 *
 *   - remove `FOR UPDATE` from `claimOrderRefund` → the two racing tests fail,
 *     "€120 must never leave a €100 order". It is load-bearing.
 *   - restore the PRE-FIX shape — the deciding read taken outside the
 *     transaction AND the absolute assignment — → three tests fail, including
 *     "expected 2500 to be 5500". That is the lost write.
 *   - restore the absolute assignment ALONE, keeping the locked re-read →
 *     ⚠️ NOTHING FAILS, and that is a fact about the arithmetic rather than a
 *     gap here: under the lock `order.refundedCents + amount` IS the increment.
 *     The absolute assignment was only ever a lost write in combination with
 *     the stale read. `{ increment }` stays because it states the intent at the
 *     point of the read-modify-write and does not depend on the re-read staying
 *     where it is — but it is NOT what makes exactly-once true, and this note
 *     says so rather than letting a future reader infer otherwise.
 */
describe("concurrent card refunds (#573)", () => {
  /** What actually reached the gateway. The count that matters. */
  let refunds: PaymentRefundInput[] = [];
  /** Set by a test that wants the gateway to refuse. */
  let refundError: Error | null = null;
  /**
   * Whether the order's row was lockable at the MOMENT the gateway was called —
   * read inside the fake, so it records what was true during the call rather
   * than what a poll outside happened to observe (T48.4b's technique).
   */
  let orderLockableDuringRefund: boolean | null = null;
  let orderIdUnderTest = "";
  /** What the next call waits for at the gateway, where a test holds it there. */
  let hold: (() => Promise<void>) | null = null;

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: async (input) => {
      refunds.push(input);
      await hold?.();
      orderLockableDuringRefund = await orderRowIsLockable(orderIdUnderTest);
      if (refundError) throw refundError;
      return { kind: "gateway" as const, ref: `re_${refunds.length}` };
    },
  };

  /**
   * Can another session take the order's row lock right now?
   *
   * `NOWAIT` turns "somebody is holding it" into an immediate error instead of a
   * wait, which is what makes this a structural assertion rather than a timing
   * one: it answers the question at the instant it is asked.
   */
  async function orderRowIsLockable(orderId: string): Promise<boolean> {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE NOWAIT`;
      });
      return true;
    } catch {
      return false;
    }
  }

  beforeEach(async () => {
    await resetDatabase();
    refunds = [];
    refundError = null;
    orderLockableDuringRefund = null;
    addTestPaymentProvider(fake);
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /** A €100 card order, settled, with the fake gateway behind it. */
  async function paidOrder(overrides: { walletAppliedCents?: number } = {}) {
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
      lines: [{ productEntryId: null, title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
    });
    const updated = await prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: "PAID",
        paymentProviderKey: "fake",
        paymentIntentId: `pi_${order.id}`,
        paidAt: new Date(),
        ...(overrides.walletAppliedCents !== undefined
          ? { walletAppliedCents: overrides.walletAppliedCents }
          : {}),
      },
    });
    orderIdUnderTest = updated.id;
    return updated;
  }

  /** Runs `meanwhile` while `first`'s call is at the gateway, then lets it be answered. */
  async function whileAtTheGateway<T>(
    first: () => Promise<unknown>,
    meanwhile: () => Promise<T>,
  ): Promise<T> {
    let arrived!: () => void;
    const atTheGateway = new Promise<void>((resolve) => (arrived = resolve));
    let answer!: () => void;
    const mayAnswer = new Promise<void>((resolve) => (answer = resolve));
    hold = async () => {
      hold = null;
      arrived();
      await mayAnswer;
    };
    const running = first();
    await atTheGateway;
    try {
      return await meanwhile();
    } finally {
      answer();
      await running;
    }
  }

  const decide = (attemptId: string, outcome: "SUCCEEDED" | "FAILED") =>
    resolveRefundAttempt({
      attemptId,
      outcome,
      note: "read on the statement",
      actorId: "operator",
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });

  const refundedCentsOf = (orderId: string) =>
    prisma.order.findUniqueOrThrow({ where: { id: orderId } }).then((o) => o.refundedCents);

  // --- AC1: two refunds that together exceed the balance --------------------

  it("calls the gateway exactly once when two full refunds race", async () => {
    const order = await paidOrder();

    const results = await Promise.allSettled([
      refundOrderPayment(order.id),
      refundOrderPayment(order.id),
    ]);

    // The assertion that can see the defect. An implementation that paid twice
    // and recorded once leaves the order saying €100 either way.
    expect(refunds, "€100 must leave a €100 order once, whatever the callers do").toHaveLength(1);
    expect(refunds[0]!.amountMinor).toBe(10000);
    expect(results.filter((r) => r.status === "fulfilled" && r.value !== null)).toHaveLength(1);
    expect(await refundedCentsOf(order.id)).toBe(10000);
  });

  it("never pays out more than was captured when two partial refunds overlap", async () => {
    // The brief's own scenario: €100 captured, two €60 refunds at the same
    // moment. Before the fix both were allowed €60 and €120 left the building.
    const order = await paidOrder();

    const second = await whileAtTheGateway(
      () => refundOrderPayment(order.id, 6000),
      () => refundOrderPayment(order.id, 6000).catch((error: unknown) => error),
    );
    // The second caller waits for the first one's answer (#254)…
    expect(second).toMatchObject({ messageKey: "refund_resolution.attempt_in_flight" });
    expect(refunds.map((r) => r.amountMinor)).toEqual([6000]);
    // …and is then CLAMPED to the €40 that is left.
    await refundOrderPayment(order.id, 6000);
    expect(refunds.map((r) => r.amountMinor)).toEqual([6000, 4000]);
    expect(await refundedCentsOf(order.id)).toBe(10000);
  });

  // --- AC2: the fix must not refuse legitimate concurrent refunds -----------

  it("makes both refunds when two partials overlap, the second once the first is answered", async () => {
    const order = await paidOrder();

    const second = await whileAtTheGateway(
      () => refundOrderPayment(order.id, 3000),
      () => refundOrderPayment(order.id, 2500).catch((error: unknown) => error),
    );
    expect(second).toMatchObject({ messageKey: "refund_resolution.attempt_in_flight" });
    await refundOrderPayment(order.id, 2500);

    expect(refunds, "two refunds that fit must both be paid").toHaveLength(2);
    expect(refunds.reduce((sum, r) => sum + (r.amountMinor ?? 0), 0)).toBe(5500);
    // 🔒 THE SUM, NOT THE LAST WRITE — and this line is what carries AC5.
    // Restore the pre-fix shape (the deciding read taken outside the
    // transaction, `refundedCents` assigned absolutely from it) and this is
    // 2500: the first refund's €30 vanishes from the books while the money is
    // gone, and the order becomes refundable again for money it no longer has.
    expect(await refundedCentsOf(order.id)).toBe(5500);
  });

  it("bounds a refund by the CARD portion, never by the order total", async () => {
    // €40 of a €100 order was paid with store credit, so only €60 was ever
    // captured by the gateway (M29 T29.17c). The wallet part goes back through
    // `effect.refund_to_wallet`, not through here.
    const order = await paidOrder({ walletAppliedCents: 4000 });

    await refundOrderPayment(order.id);

    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amountMinor).toBe(6000);
    expect(await refundedCentsOf(order.id)).toBe(6000);
  });

  // --- AC5: the lost write --------------------------------------------------

  it("increments the refunded total, so two sequential partials both count", async () => {
    const order = await paidOrder();

    await refundOrderPayment(order.id, 3000);
    await refundOrderPayment(order.id, 2500);

    // Sequentially this holds under either write, and that is worth saying:
    // the lost write is a CONCURRENT failure, and the test above — two partials
    // racing — is the one that carries it. Established by breaking each half in
    // turn, not by reading the code (see the file header).
    expect(await refundedCentsOf(order.id)).toBe(5500);
    expect(refunds).toHaveLength(2);

    // …and the balance is genuinely spent: a third full refund takes only €45.
    await refundOrderPayment(order.id);
    expect(refunds[2]!.amountMinor).toBe(4500);
    expect(await refundedCentsOf(order.id)).toBe(10000);
  });

  it("refuses a further refund once the balance is spent, without calling the gateway", async () => {
    const order = await paidOrder();
    await refundOrderPayment(order.id);
    expect(refunds).toHaveLength(1);

    const again = await refundOrderPayment(order.id);
    expect(again).toBeNull();
    expect(refunds, "nothing left to refund means nothing reaches the gateway").toHaveLength(1);
  });

  // --- AC4: the idempotency key --------------------------------------------

  it("sends the claim's own key to the gateway, and the same key on a retry", async () => {
    const order = await paidOrder();

    // A gateway that refuses. The claim is released, so the balance is not
    // eaten by a call that (as far as we were told) moved no money.
    refundError = new Error("gateway timeout");
    await expect(refundOrderPayment(order.id, 6000)).rejects.toThrow("gateway timeout");
    expect(await refundedCentsOf(order.id), "a refused refund gives the claim back").toBe(0);

    refundError = null;
    await refundOrderPayment(order.id, 6000);

    const expected = refundIdempotencyKey(order.id, 0, 6000);
    expect(refunds).toHaveLength(2);
    // 🔒 THE SAME KEY BOTH TIMES. This is the only thing covering the case the
    // two-phase shape cannot: a call that actually reached the gateway and
    // failed on the way back. Derived from the claim's CONTENT — the order, the
    // balance it was taken against, and the amount — so the retry re-derives it
    // rather than minting a new one that would dedupe nothing.
    expect(refunds[0]!.idempotencyKey).toBe(expected);
    expect(refunds[1]!.idempotencyKey).toBe(expected);
    expect(await refundedCentsOf(order.id)).toBe(6000);
  });

  it("does not pay the same money twice after a crash between the claim and the call", async () => {
    const order = await paidOrder();

    // The crash: the claim committed and the process died before the gateway
    // was called. Nothing ran to release it — that is what a crash means.
    const claim = await claimOrderRefund(order.id, 6000);
    expect(claim).not.toBeNull();
    expect(await refundedCentsOf(order.id)).toBe(6000);
    expect(refunds, "the crash is BEFORE the call").toHaveLength(0);

    // 🔒 The retry sends nothing while nobody knows what the first call did
    // (#254): it went on with the €40 that was left, or with nothing, and the
    // order then read as refunded.
    await expect(refundOrderPayment(order.id)).rejects.toMatchObject({
      messageKey: "refund_resolution.attempt_in_flight",
    });
    // Once no process can still answer it, only a person's decision opens it.
    await prisma.orderRefundAttempt.updateMany({
      where: { orderId: order.id },
      data: { claimedAt: new Date(Date.now() - REFUND_IN_FLIGHT_MS - 1000) },
    });
    await expect(refundOrderPayment(order.id)).rejects.toMatchObject({
      messageKey: "refund_resolution.attempt_unanswered",
    });
    expect(refunds).toHaveLength(0);
    expect(await refundedCentsOf(order.id)).toBe(6000);

    await decide(claim!.parts[0]!.attemptId, "FAILED");
    await refundOrderPayment(order.id);
    expect(refunds.map((r) => r.amountMinor)).toEqual([10000]);
    expect(await refundedCentsOf(order.id)).toBe(10000);
  });

  // --- #254: an answer that comes after a person decided ---------------------

  it.each([
    ["a refusal", new Error("declined")],
    ["a yes", null],
  ])("🔴 %s that comes after a person decided releases and rewrites nothing", async (_, answer) => {
    const order = await paidOrder();
    refundError = answer;
    await whileAtTheGateway(
      () => refundOrderPayment(order.id, 6000).catch(() => null),
      async () => {
        const row = await prisma.orderRefundAttempt.findFirstOrThrow({
          where: { orderId: order.id },
        });
        // Not while the call may still be answered…
        await expect(decide(row.id, "FAILED")).rejects.toMatchObject({
          messageKey: "refund_resolution.attempt_in_flight",
        });
        expect(await refundedCentsOf(order.id)).toBe(6000);
        // …and here it is answered later than any call can be.
        await prisma.orderRefundAttempt.update({
          where: { id: row.id },
          data: { claimedAt: new Date(Date.now() - REFUND_IN_FLIGHT_MS - 1000) },
        });
        await decide(row.id, "FAILED");
      },
    );
    const row = await prisma.orderRefundAttempt.findFirstOrThrow({ where: { orderId: order.id } });
    expect([row.outcome, row.answeredAt, row.resolutionNote]).toEqual([
      "FAILED",
      null,
      "read on the statement",
    ]);
    expect(await refundedCentsOf(order.id), "given back once, by the person").toBe(0);
  });

  // --- AC6: no transaction is held open across the gateway call -------------

  it("holds no lock on the order while the gateway call is in flight", async () => {
    const order = await paidOrder();

    await refundOrderPayment(order.id);

    // 🔒 STRUCTURAL, and read INSIDE the fake so it is about ORDER rather than
    // timing. A row that another session can lock `NOWAIT` at the instant of
    // the call is a row nobody is holding — so the claim transaction had
    // committed before the gateway was reached. Calling the gateway inside the
    // transaction would pin this order for the gateway's entire latency, and a
    // provider timeout would become a stuck transaction holding it; that trade
    // is worse than the bug this file is about.
    expect(
      orderLockableDuringRefund,
      "the order's row must be free while the gateway is being called",
    ).toBe(true);
  });

  it("blocks a second claim while the first is still deciding", async () => {
    const order = await paidOrder();

    // The claim itself DOES take the lock — this is the other half of the
    // statement above, and without it the assertion could be satisfied by an
    // implementation that never locks at all.
    let release: () => void = () => {};
    const mayRelease = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;

    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
      held = true;
      await mayRelease;
    });
    while (!held) await new Promise((resolve) => setImmediate(resolve));

    const blocked = refundOrderPayment(order.id);
    await waitForABlockedSession();
    expect(refunds, "the gateway must not be reached while the row is held").toHaveLength(0);

    release();
    await holder;
    await blocked;
    expect(refunds).toHaveLength(1);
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

  it("does nothing at all for an unsettled payment", async () => {
    const order = await paidOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PENDING" },
    });

    expect(await refundOrderPayment(order.id)).toBeNull();
    expect(refunds).toHaveLength(0);
    expect(await refundedCentsOf(order.id)).toBe(0);
  });
});
