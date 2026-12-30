import { composeFirstParty } from "../helpers/composition.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { claimOrderRefund, refundOrderPayment, classifyRefundFailure } =
  await import("../../src/services/order/refund-claim.js");

import type {
  PaymentProvider,
  PaymentRefundInput,
  RefundReference,
} from "../../src/services/payments/providers/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

// An order's creation states a domain event, which is read from the composed units (M76 T76.3): this
// file builds no app.
await composeFirstParty();

/**
 * Refund attempts leave a trace (#667, M50 T50.3).
 *
 * #573 and #665 were both money defects that the data could not speak about.
 * `Order.refundedCents` is a running total: it says how MUCH and never how many
 * times, when, through which gateway, or what the gateway said. This file
 * asserts the record that would have spoken.
 *
 * 🔴 THE THREE OUTCOMES ARE NOT INTERCHANGEABLE, AND THAT IS THE POINT.
 *
 * `SUCCEEDED` — the gateway said yes. `FAILED` — the gateway said no, so the
 * money certainly did not move and the claim is given back. `ERROR` — we never
 * heard, so we do NOT know, and the claim is deliberately NOT given back:
 * releasing a claim whose money may already be in flight is how the same refund
 * gets paid twice. A ledger that collapsed the last two would be describing the
 * crash window as a refusal, which is the fiction #573 lived inside.
 *
 * 🔴 AND THE CONCURRENCY CASE RACES `refundOrderPayment`, NOT `transitionOrder`.
 *
 * Two transitions serialise on the connection pool long before they reach the
 * decision and pass against any implementation — the trap M48 hit on T48.3b and
 * M42 on #662. The smallest unit that carries the property is the one raced.
 */
describe("order refund attempts (#667)", () => {
  let refunds: PaymentRefundInput[] = [];
  let refundError: Error | null = null;
  /**
   * What the gateway says it called the refund (#677).
   *
   * A variable rather than a constant because the two branches of
   * `RefundReference` are the whole of AC 4: a gateway that names its refund
   * and one that declares it issues none must produce rows a reader can tell
   * apart, and neither may look like an attempt that has not answered yet.
   */
  let refundReference: RefundReference = { kind: "gateway", ref: "re_fake" };

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
    refund: (input) => {
      refunds.push(input);
      if (refundError) return Promise.reject(refundError);
      return Promise.resolve(refundReference);
    },
  };

  beforeEach(async () => {
    await resetDatabase();
    refunds = [];
    refundError = null;
    refundReference = { kind: "gateway", ref: "re_fake" };
    addTestPaymentProvider(fake);
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /** A €100 card order, settled, with the fake gateway behind it. */
  async function paidOrder() {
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
    return prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: "PAID",
        paymentProviderKey: "fake",
        paymentIntentId: `pi_${order.id}`,
        paidAt: new Date(),
      },
    });
  }

  /**
   * The attempts for ONE order, oldest first.
   *
   * Scoped to the order rather than counted globally: `orders` and its
   * satellites are written by plenty of things, and a global count is the wrong
   * instrument for "X did not happen" whenever anything else writes the table.
   * Here the query names one order, which makes it exact.
   */
  const attemptsFor = (orderId: string) =>
    prisma.orderRefundAttempt.findMany({ where: { orderId }, orderBy: { claimedAt: "asc" } });

  const refundedCentsOf = (orderId: string) =>
    prisma.order.findUniqueOrThrow({ where: { id: orderId } }).then((o) => o.refundedCents);

  // --- AC1: written inside the claim, before the gateway --------------------

  it("writes a PENDING row in the same transaction as the increment, before any call", async () => {
    const order = await paidOrder();

    // `claimOrderRefund` is the transaction. Stopping here — before any gateway
    // call exists — is what proves the row is written by the CLAIM and not by
    // the answer.
    const claim = await claimOrderRefund(order.id);
    expect(claim).not.toBeNull();

    const [attempt, ...rest] = await attemptsFor(order.id);
    expect(rest).toHaveLength(0);
    expect(attempt).toMatchObject({
      outcome: "PENDING",
      amountMinor: 10000,
      currencyCode: "EUR",
      refundedBeforeMinor: 0,
      providerKey: "fake",
      answeredAt: null,
      failureReason: null,
    });
    // The increment and the row are the same transaction, so they agree.
    expect(await refundedCentsOf(order.id)).toBe(10000);
    // And nothing has been sent.
    expect(refunds).toHaveLength(0);
  });

  it("writes no row at all when there is nothing to refund", async () => {
    const order = await paidOrder();
    await prisma.order.update({ where: { id: order.id }, data: { paymentStatus: "PENDING" } });

    expect(await claimOrderRefund(order.id)).toBeNull();
    // An unsettled payment is not a refund attempt. A row here would make the
    // AC9 invariant permanently unsatisfiable.
    expect(await attemptsFor(order.id)).toHaveLength(0);
  });

  // --- AC2: the gateway says yes --------------------------------------------

  it("moves the row to SUCCEEDED with the provider key, its reference and the key used", async () => {
    const order = await paidOrder();
    const claim = await refundOrderPayment(order.id);

    const [attempt] = await attemptsFor(order.id);
    expect(attempt).toMatchObject({
      outcome: "SUCCEEDED",
      providerKey: "fake",
      providerRef: `pi_${order.id}`,
      idempotencyKey: claim!.parts[0]!.idempotencyKey,
      failureReason: null,
    });
    expect(attempt!.answeredAt).toBeInstanceOf(Date);
    // The key the row records is the key the GATEWAY was given, not one the row
    // invented. Asserted against what actually arrived.
    expect(refunds[0]!.idempotencyKey).toBe(attempt!.idempotencyKey);
  });

  // --- AC3: the gateway says no ---------------------------------------------

  it("moves the row to FAILED with the gateway's own words, and releases the claim", async () => {
    const order = await paidOrder();
    refundError = new Error("charge_already_refunded");

    await expect(refundOrderPayment(order.id)).rejects.toThrow("charge_already_refunded");

    const [attempt] = await attemptsFor(order.id);
    // The release and the row are asserted TOGETHER, as AC3 requires: either
    // alone would pass against an implementation that did the other wrong.
    expect(attempt).toMatchObject({ outcome: "FAILED", failureReason: "charge_already_refunded" });
    expect(await refundedCentsOf(order.id)).toBe(0);
  });

  it("records the refusal verbatim rather than paraphrasing it", async () => {
    const order = await paidOrder();
    refundError = new Error("insufficient_funds: your Stripe balance is too low");

    await expect(refundOrderPayment(order.id)).rejects.toThrow();

    const [attempt] = await attemptsFor(order.id);
    // "Why was this declined" is a question only the gateway can answer, and
    // rewording it loses exactly what support needs.
    expect(attempt!.failureReason).toBe("insufficient_funds: your Stripe balance is too low");
  });

  // --- AC4: nobody answered --------------------------------------------------

  it("leaves an indeterminate refund discoverable, and does NOT release the claim", async () => {
    const order = await paidOrder();
    // What `fetch` rejecting looks like: a TypeError carrying a system code.
    // The request may have arrived and been acted on; we never saw the reply.
    const timeout = new TypeError("fetch failed");
    (timeout as { cause?: unknown }).cause = { code: "UND_ERR_CONNECT_TIMEOUT" };
    refundError = timeout;

    await expect(refundOrderPayment(order.id)).rejects.toThrow("fetch failed");

    const [attempt] = await attemptsFor(order.id);
    expect(attempt!.outcome).toBe("ERROR");
    // 🔒 The claim STANDS. Giving it back would let the next refund allocate
    // money that may already be on its way — the #573 payout, reached by a
    // different road.
    expect(await refundedCentsOf(order.id)).toBe(10000);

    // "A claimed amount with no answer must be visible as an attempt, not only
    // as a number" — one query, and this is it.
    const unanswered = await prisma.orderRefundAttempt.findMany({
      where: { orderId: order.id, outcome: { in: ["PENDING", "ERROR"] } },
    });
    expect(unanswered).toHaveLength(1);
  });

  it("🔴 refuses a second press while a refund was sent and never answered (F-099)", async () => {
    // The unanswered claim stands, so a second press found nothing left to
    // claim, answered "nothing to refund", and the transition it ran in moved
    // the order to refunded — on nobody's knowledge that money had moved.
    const order = await paidOrder();
    const timeout = new TypeError("fetch failed");
    (timeout as { cause?: unknown }).cause = { code: "UND_ERR_CONNECT_TIMEOUT" };
    refundError = timeout;
    await expect(refundOrderPayment(order.id)).rejects.toThrow("fetch failed");

    refundError = null;
    await expect(refundOrderPayment(order.id)).rejects.toMatchObject({
      messageKey: "refund_resolution.attempt_unanswered",
    });
    expect(refunds, "the gateway is asked once").toHaveLength(1);
    expect(await attemptsFor(order.id)).toHaveLength(1);
  });

  it("🔴 an unanswered attempt is not stamped as answered (F-100)", async () => {
    // `answeredAt` means the gateway told us and `resolvedAt` that a person
    // decided; the schema calls both at once impossible, and an ERROR row
    // carried `answeredAt` from the moment it failed.
    const order = await paidOrder();
    const timeout = new TypeError("fetch failed");
    (timeout as { cause?: unknown }).cause = { code: "UND_ERR_CONNECT_TIMEOUT" };
    refundError = timeout;
    await expect(refundOrderPayment(order.id)).rejects.toThrow("fetch failed");
    const [unanswered] = await attemptsFor(order.id);
    expect([unanswered!.outcome, unanswered!.answeredAt]).toEqual(["ERROR", null]);

    // A refusal and a success are answers, and keep their stamp.
    const refused = await paidOrder();
    refundError = new Error("card_declined");
    await expect(refundOrderPayment(refused.id)).rejects.toThrow("card_declined");
    const paid = await paidOrder();
    refundError = null;
    await refundOrderPayment(paid.id);
    for (const id of [refused.id, paid.id]) {
      const [row] = await attemptsFor(id);
      expect(row!.answeredAt, row!.outcome).not.toBeNull();
    }
  });

  it("leaves the row PENDING when the process dies between the commit and the answer", async () => {
    const order = await paidOrder();
    // A crash is not an exception — nothing runs after it. Claiming and never
    // answering is exactly what the surviving database looks like.
    await claimOrderRefund(order.id);

    const [attempt] = await attemptsFor(order.id);
    expect(attempt!.outcome).toBe("PENDING");
    expect(attempt!.answeredAt).toBeNull();
    expect(await refundedCentsOf(order.id)).toBe(10000);
  });

  it("distinguishes a refusal from a silence, and treats our own errors as neither moved", () => {
    const network = new TypeError("fetch failed");
    (network as { cause?: unknown }).cause = { code: "ECONNRESET" };
    expect(classifyRefundFailure(network)).toBe("ERROR");
    // A plain Error is how a non-OK gateway response surfaces: it ANSWERED.
    expect(classifyRefundFailure(new Error("card_declined"))).toBe("FAILED");
  });

  // --- AC5: the #573 scenario ------------------------------------------------

  it("writes a row per refund that was sent when two race, and none for the one that waits", async () => {
    const order = await paidOrder();

    await Promise.all([
      refundOrderPayment(order.id, 6000).catch(() => null),
      refundOrderPayment(order.id, 6000).catch(() => null),
    ]);

    // The one that came while the other was at the gateway was refused (#254),
    // unless the first was already answered; pressed again, it gets what is left.
    if ((await refundedCentsOf(order.id)) < 10000) await refundOrderPayment(order.id, 6000);

    // €100 order, two €60 claims: the permitted total is claimed and no more.
    expect(await refundedCentsOf(order.id)).toBe(10000);
    // One row per caller. The second caller allocated €40 against what was
    // left, and its row says €40 — a ledger that recorded the REQUEST rather
    // than the CLAIM would say €60 twice and disagree with the order.
    const rows = await attemptsFor(order.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.amountMinor).sort((a, b) => a - b)).toEqual([4000, 6000]);
    expect(rows.every((r) => r.outcome === "SUCCEEDED")).toBe(true);
    expect(refunds).toHaveLength(2);
  });

  // --- AC6: one query answers the operator's question ------------------------

  it("answers 'how many times did we try, and what did the gateway say' in one query", async () => {
    const order = await paidOrder();

    refundError = new Error("declined");
    await expect(refundOrderPayment(order.id, 2000)).rejects.toThrow();
    refundError = null;
    await refundOrderPayment(order.id, 2000);
    await refundOrderPayment(order.id, 3000);

    const history = await attemptsFor(order.id);
    expect(history.map((row) => [row.outcome, row.amountMinor, row.failureReason])).toEqual([
      ["FAILED", 2000, "declined"],
      ["SUCCEEDED", 2000, null],
      ["SUCCEEDED", 3000, null],
    ]);
  });

  // --- AC7: the ledger must not double-count ---------------------------------

  it("re-presents an OPEN attempt rather than writing a second row for the key", async () => {
    const order = await paidOrder();

    // An ERROR holds its claim, so the attempt stays OPEN. Presenting the same
    // key again is the same claim, not a new try — AC7's real case, and the
    // one where a duplicate row WOULD double-count.
    const timeout = new TypeError("fetch failed");
    (timeout as { cause?: unknown }).cause = { code: "ETIMEDOUT" };
    refundError = timeout;
    await expect(refundOrderPayment(order.id, 2500)).rejects.toThrow();

    const [first] = await attemptsFor(order.id);

    // Re-present the identical key by hand — the claim path cannot reach it
    // again on its own, because the ERROR left `refundedCents` incremented and
    // the key is derived from that.
    await prisma.$transaction(async (tx) => {
      const open = await tx.orderRefundAttempt.findFirst({
        where: { idempotencyKey: first!.idempotencyKey, outcome: { not: "FAILED" } },
      });
      expect(open!.id).toBe(first!.id);
    });
    expect(await attemptsFor(order.id)).toHaveLength(1);
  });

  it("writes a SECOND row when a refused refund is retried, keeping the failure (AC6 over AC7)", async () => {
    const order = await paidOrder();

    // The key is derived from the claim's CONTENT — order, refunded-before,
    // amount — and a FAILED refund releases its claim, so the retry re-derives
    // the IDENTICAL key. See D50.14: that retry is a second attempt, not a
    // re-presentation, and collapsing the two would erase the refusal.
    refundError = new Error("declined");
    await expect(refundOrderPayment(order.id, 2500)).rejects.toThrow();
    refundError = null;
    const retried = await refundOrderPayment(order.id, 2500);

    const rows = await attemptsFor(order.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.outcome)).toEqual(["FAILED", "SUCCEEDED"]);
    // Same key on both, which is what makes the GATEWAY dedupe a call that had
    // in fact arrived (#573) — the ledger splitting them does not change what
    // was sent.
    expect(rows.every((r) => r.idempotencyKey === retried!.parts[0]!.idempotencyKey)).toBe(true);
    // And the successful row does not inherit the refusal.
    expect(rows[1]!.failureReason).toBeNull();
    // The invariant still holds: FAILED contributes nothing.
    expect(await refundedCentsOf(order.id)).toBe(2500);
  });

  it("refuses a second OPEN attempt for one key in the DATABASE, not just under the lock", async () => {
    const order = await paidOrder();
    await refundOrderPayment(order.id, 1000);
    const [first] = await attemptsFor(order.id);

    // Written around the service entirely — no lock taken, no claim path. The
    // service's `FOR UPDATE` is a convention that holds only while every future
    // caller remembers it; `order_refund_attempts_one_open_per_key` is the
    // constraint, on the `reservations_one_active_per_unit` precedent.
    await expect(
      prisma.orderRefundAttempt.create({
        data: {
          orderId: order.id,
          outcome: "PENDING",
          amountMinor: 1000,
          currencyCode: "EUR",
          refundedBeforeMinor: 0,
          providerKey: "fake",
          providerRef: `pi_${order.id}`,
          idempotencyKey: first!.idempotencyKey,
        },
      }),
      // P2002 SPECIFICALLY, not "it threw". A bare `toThrow()` here would be
      // satisfied by a foreign-key error, a bad enum or a typo in the fixture —
      // the failure family that has cost this lane two sabotages already. The
      // claim is that the UNIQUE INDEX refused it, so the code is the claim.
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("permits a second attempt for a key whose first one FAILED", async () => {
    const order = await paidOrder();
    refundError = new Error("declined");
    await expect(refundOrderPayment(order.id, 1000)).rejects.toThrow();
    const [failed] = await attemptsFor(order.id);
    expect(failed!.outcome).toBe("FAILED");

    // The partial index is partial for this reason: a FAILED attempt is CLOSED,
    // and constraining it would erase the refusal from the history (D50.14).
    await expect(
      prisma.orderRefundAttempt.create({
        data: {
          orderId: order.id,
          outcome: "PENDING",
          amountMinor: 1000,
          currencyCode: "EUR",
          refundedBeforeMinor: 0,
          providerKey: "fake",
          providerRef: `pi_${order.id}`,
          idempotencyKey: failed!.idempotencyKey,
        },
      }),
    ).resolves.toBeDefined();
    expect(await attemptsFor(order.id)).toHaveLength(2);
  });

  // --- AC8 🔒: what the row may never carry ----------------------------------

  it("carries no card data, no PAN fragment and no gateway credential", async () => {
    const order = await paidOrder();
    await refundOrderPayment(order.id);

    // Read the LIVE table's columns rather than listing the ones expected —
    // only the schema is entitled to make a claim about the schema, and a
    // hand-written list would keep passing after somebody adds a column.
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'order_refund_attempts'
    `;
    const names = columns.map((c) => c.column_name);
    expect(names.length).toBeGreaterThan(5);

    const forbidden = /card|pan|cvv|cvc|secret|token|expiry|exp_month|exp_year|number|iban|bic/i;
    const offending = names.filter(
      (name) => forbidden.test(name) && name !== "provider_ref" && name !== "idempotency_key",
    );
    expect(
      offending,
      "a refund attempt records what happened, never the instrument it happened to",
    ).toEqual([]);

    // And the two that survive the name filter hold references, not secrets.
    const [row] = await attemptsFor(order.id);
    expect(row!.providerRef).toBe(`pi_${order.id}`);
    expect(row!.idempotencyKey).toMatch(/^refund:order:/);
  });

  // --- AC9 🔒: the invariant --------------------------------------------------

  it("keeps Σ SUCCEEDED == refundedCents for every order in a seeded corpus", async () => {
    // An INVARIANT over a corpus, not a unit test of one case (#667 AC9). #573
    // and #665 were both readable in the data; what neither had was an
    // assertion that would speak. This is that assertion.
    //
    // 🔴 IT IS A SPECIFICATION, NOT A DETECTOR, AND THE DIFFERENCE IS LOAD-BEARING.
    //
    // A TOTAL is a weak instrument for catching a broken mechanism: two
    // implementations that disagree about which rows exist can still sum to the
    // same number, and a suite that banks a sabotage on a total agreeing has
    // proved nothing. That is true here too — nothing about this milestone was
    // ever verified by watching this sum.
    //
    // What it IS is the thing #665 lacked: €160 came out of a €100 order,
    // sequentially, with no concurrency at all, because nothing anywhere said
    // the ledger and the running total must agree. So the total is the
    // requirement, and it is asserted per ORDER over a corpus that deliberately
    // includes a refusal and a never-refunded order. What guards the MECHANISM
    // is elsewhere: the per-row assertions above, and the partial unique index,
    // proved load-bearing by dropping it in a throwaway probe.
    const orders = await Promise.all([paidOrder(), paidOrder(), paidOrder(), paidOrder()]);

    await refundOrderPayment(orders[0]!.id); // one full refund
    await refundOrderPayment(orders[1]!.id, 2500); // two partials
    await refundOrderPayment(orders[1]!.id, 1500);
    refundError = new Error("declined"); // a refusal, released
    await expect(refundOrderPayment(orders[2]!.id, 4000)).rejects.toThrow();
    refundError = null;
    // orders[3] is never refunded at all — the zero case belongs in the corpus.

    for (const order of orders) {
      const succeeded = await prisma.orderRefundAttempt.aggregate({
        where: { orderId: order.id, outcome: "SUCCEEDED" },
        _sum: { amountMinor: true },
      });
      expect(
        succeeded._sum.amountMinor ?? 0,
        `order ${order.orderNumber}: the ledger and the running total disagree`,
      ).toBe(await refundedCentsOf(order.id));
    }
  });

  it("keeps the invariant when a refund is left indeterminate", async () => {
    // The one case where the two legitimately diverge in MEANING and must still
    // agree in NUMBER: an ERROR holds its claim, so `refundedCents` carries an
    // amount no SUCCEEDED row accounts for. The invariant is therefore stated
    // over SUCCEEDED + the outstanding claims, and this pins that reading —
    // otherwise a future reader "fixes" the invariant by releasing ERROR
    // claims, which is the dangerous direction.
    const order = await paidOrder();
    const timeout = new TypeError("fetch failed");
    (timeout as { cause?: unknown }).cause = { code: "ETIMEDOUT" };
    refundError = timeout;
    await expect(refundOrderPayment(order.id, 3000)).rejects.toThrow();

    const succeeded = await prisma.orderRefundAttempt.aggregate({
      where: { orderId: order.id, outcome: "SUCCEEDED" },
      _sum: { amountMinor: true },
    });
    const held = await prisma.orderRefundAttempt.aggregate({
      where: { orderId: order.id, outcome: { in: ["PENDING", "ERROR"] } },
      _sum: { amountMinor: true },
    });
    expect((succeeded._sum.amountMinor ?? 0) + (held._sum.amountMinor ?? 0)).toBe(
      await refundedCentsOf(order.id),
    );
  });

  // --- #677: the gateway's own reference for the refund ---------------------

  describe("the gateway reference (M68 T68.1, #677)", () => {
    /**
     * 🔴 THE PAIR IS THE POINT, AND ONLY THE PAIR.
     *
     * `refundRef` alone is a nullable string, and a nullable string cannot hold
     * three facts. These cases exist to keep them apart:
     *
     *   - null / null      — the call has not answered yet;
     *   - GATEWAY / set    — the gateway named its refund;
     *   - NONE / null      — this gateway issues none, and said so.
     *
     * The DoD names the first-and-third distinction as the one most likely to
     * be lost, because both rows LOOK empty. Reading `refundRef` alone they are
     * indistinguishable; that is the whole reason for the second column.
     */

    it("records the gateway's reference on a success", async () => {
      const order = await paidOrder();
      refundReference = { kind: "gateway", ref: "re_from_the_gateway" };

      await refundOrderPayment(order.id);

      const [attempt] = await attemptsFor(order.id);
      expect(attempt).toMatchObject({
        outcome: "SUCCEEDED",
        refundRef: "re_from_the_gateway",
        refundRefSource: "GATEWAY",
      });
    });

    it("a provider that issues no reference says so, and is not an empty string", async () => {
      const order = await paidOrder();
      refundReference = { kind: "none", reason: "an offline refund is a bank action" };

      await refundOrderPayment(order.id);

      const [attempt] = await attemptsFor(order.id);
      expect(attempt!.outcome).toBe("SUCCEEDED");
      expect(attempt!.refundRef).toBeNull();
      // NOT null, and NOT "". `NONE` is a recorded fact about the gateway; an
      // empty string would be a reference nobody can use that reads like one
      // somebody wrote down (#677 AC3).
      expect(attempt!.refundRefSource).toBe("NONE");
    });

    it("🔒 AC4 — an unanswered call leaves BOTH null, distinguishable from a gateway that issues none", async () => {
      const order = await paidOrder();
      const timeout = new TypeError("fetch failed");
      (timeout as { cause?: unknown }).cause = { code: "ETIMEDOUT" };
      refundError = timeout;

      await expect(refundOrderPayment(order.id)).rejects.toThrow();

      const [attempt] = await attemptsFor(order.id);
      expect(attempt!.outcome).toBe("ERROR");
      expect(attempt!.refundRef).toBeNull();
      // The load-bearing assertion of this file's #677 half. An ERROR row must
      // never carry `NONE`: "we never heard back" and "there was nothing to
      // hear" are different facts, and #678 exists entirely because nobody
      // knows which happened to this row.
      expect(attempt!.refundRefSource).toBeNull();
    });

    it("a refusal leaves both null too — the gateway answered, but named nothing", async () => {
      const order = await paidOrder();
      refundError = new Error("card declined");

      await expect(refundOrderPayment(order.id)).rejects.toThrow();

      const [attempt] = await attemptsFor(order.id);
      expect(attempt).toMatchObject({ outcome: "FAILED", refundRef: null, refundRefSource: null });
    });

    it("🔒 AC5 — the migration invents nothing for a row written before it", async () => {
      // A row shaped exactly as M50's writer left it: no reference, because the
      // port could not report one. Backfilling from `providerRef` would have
      // put a PAYMENT id in a refund column and made every historical row look
      // reconciled — which is worse than the gap, because it cannot be seen.
      const order = await paidOrder();
      const legacy = await prisma.orderRefundAttempt.create({
        data: {
          orderId: order.id,
          outcome: "SUCCEEDED",
          amountMinor: 2500,
          currencyCode: "EUR",
          refundedBeforeMinor: 0,
          providerKey: "fake",
          providerRef: `pi_${order.id}`,
          idempotencyKey: `refund:order:${order.id}:0:2500`,
          answeredAt: new Date(),
        },
      });

      const row = await prisma.orderRefundAttempt.findUniqueOrThrow({ where: { id: legacy.id } });
      expect(row.refundRef).toBeNull();
      expect(row.refundRefSource).toBeNull();
      expect(row.refundRef).not.toBe(row.providerRef);
    });
  });
});
