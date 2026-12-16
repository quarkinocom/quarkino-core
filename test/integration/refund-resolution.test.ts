import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { resolveRefundAttempt } =
  await import("../../src/services/order/refund-resolution.service.js");

/**
 * Resolving a stuck refund attempt — the properties the wire cannot show
 * (M68 T68.2, #678 AC 6 and AC 7).
 *
 * 🔴 THE CONCURRENCY CASE RACES THE SERVICE, NOT TWO REQUESTS.
 *
 * Two `app.inject` calls serialise long before they reach the decision — the
 * trap M51 hit on its idempotency test, which passed three runs out of three
 * against a deliberate check-then-insert. What carries the property here is
 * `resolveRefundAttempt` itself: each call opens its own transaction and takes
 * the order's row lock, so two of them genuinely contend.
 *
 * 🔴 AND THE ASSERTION IS THE MONEY, NOT A ROW COUNT.
 *
 * "The claim is released once" is a statement about `Order.refundedCents`. A
 * count of resolved rows would pass against an implementation that released
 * twice and updated one row twice, which is precisely the shape #573 was.
 */

const unique = () => Math.random().toString(36).slice(2, 10);

/** A €100 settled order holding a €40 claim, exactly as an ERROR attempt leaves it. */
async function heldOrder() {
  return prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `DEMO-RR-${unique()}`,
      email: "buyer@example.com",
      subtotalCents: 10000,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      paymentStatus: "PAID",
      paymentProviderKey: "stripe",
      paymentIntentId: `pi_${unique()}`,
      refundedCents: 4000,
    },
  });
}

async function erroredAttempt(orderId: string) {
  return prisma.orderRefundAttempt.create({
    data: {
      orderId,
      outcome: "ERROR",
      amountMinor: 4000,
      currencyCode: "EUR",
      refundedBeforeMinor: 0,
      providerKey: "stripe",
      providerRef: `pi_${unique()}`,
      idempotencyKey: `refund:order:${orderId}:0:4000`,
    },
    select: { id: true },
  });
}

const actor = {
  actorId: "admin_1",
  organizationId: ROOT_ORGANIZATION_ID,
  orgScope: "own_org" as const,
};

const refundedCentsOf = (orderId: string) =>
  prisma.order.findUniqueOrThrow({ where: { id: orderId } }).then((o) => o.refundedCents);

describe("resolving a stuck refund attempt (#678)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("🔒 AC 6 — two operators resolving the same attempt release the claim ONCE", async () => {
    const order = await heldOrder();
    const attempt = await erroredAttempt(order.id);

    // 🔴 THE RACE IS STAGED, NOT HOPED FOR.
    //
    // Two bare calls to this service do NOT reliably overlap: the first is
    // created first and is usually through its deciding read before the second
    // has started. Measured, not assumed — against the guard removed, that
    // version failed once in three runs and passed twice, which is a test that
    // reports a broken lock as working two times out of three.
    //
    // So a third transaction takes the order's row lock and holds it. Both
    // resolutions then block on the SAME row before either has decided
    // anything, and releasing the holder starts them from one line. Under the
    // real implementation the winner keeps the lock until it commits, so the
    // loser's deciding read happens AFTER the winner's write and sees a
    // terminal row. Under a version that decides outside the lock, both read
    // `ERROR` while the holder is still in the way and both release.
    let releaseHolder!: () => void;
    const holderReady = new Promise<void>((ready) => {
      const held = new Promise<void>((release) => {
        releaseHolder = release;
      });
      void prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
          ready();
          await held;
        },
        { timeout: 20_000 },
      );
    });
    await holderReady;

    const both = Promise.allSettled([
      resolveRefundAttempt({
        ...actor,
        attemptId: attempt.id,
        outcome: "FAILED",
        note: "Statement shows no refund — first operator.",
      }),
      resolveRefundAttempt({
        ...actor,
        actorId: "admin_2",
        attemptId: attempt.id,
        outcome: "FAILED",
        note: "Statement shows no refund — second operator.",
      }),
    ]);

    // Both are now queued behind the held row. Give them time to reach it, then
    // let go — the barrier is what makes this a structural assertion rather
    // than a timing one.
    await new Promise((r) => setTimeout(r, 250));
    releaseHolder();

    const settled = await both;

    // Exactly one wins. Asserted as a premise before the money, so a run where
    // BOTH failed — which would leave the money correct for the wrong reason —
    // cannot read as a pass.
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(1);

    // The property itself: the claim came back once, not twice. €40 of €40.
    expect(await refundedCentsOf(order.id)).toBe(0);

    // And the loser was refused by the rule that names WHY, rather than by a
    // unique-constraint accident or a lost update that happened to be harmless.
    // The KEY, not the message: the catalogue is resolved at the HTTP layer, so
    // at this level the key is the only thing that says which rule refused —
    // and two rules rejecting the same input for different reasons are
    // indistinguishable to a status code. The endpoint test asserts the
    // resolved bytes; this asserts the decision.
    const rejected = settled.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as { messageKey?: string }).messageKey).toBe(
      "refund_resolution.already_terminal",
    );
  });

  it("🔒 AC 7 — the D50.15 invariant still holds after a resolution", async () => {
    // `Σ SUCCEEDED + Σ held == refundedCents`. Both resolutions have to keep it,
    // and they keep it in opposite ways: FAILED removes the row from `held` AND
    // takes the money out, SUCCEEDED moves the row from `held` to `SUCCEEDED`
    // and leaves the money alone. Either one done wrong breaks the equation, so
    // this is the single assertion that catches both mistakes.
    for (const outcome of ["SUCCEEDED", "FAILED"] as const) {
      const order = await heldOrder();
      const attempt = await erroredAttempt(order.id);

      await resolveRefundAttempt({
        ...actor,
        attemptId: attempt.id,
        outcome,
        note: `Provider statement checked; settled as ${outcome}.`,
      });

      const succeeded = await prisma.orderRefundAttempt.aggregate({
        where: { orderId: order.id, outcome: "SUCCEEDED" },
        _sum: { amountMinor: true },
      });
      const held = await prisma.orderRefundAttempt.aggregate({
        where: { orderId: order.id, outcome: { in: ["PENDING", "ERROR"] } },
        _sum: { amountMinor: true },
      });
      expect(
        (succeeded._sum.amountMinor ?? 0) + (held._sum.amountMinor ?? 0),
        `the invariant broke resolving as ${outcome}`,
      ).toBe(await refundedCentsOf(order.id));
    }
  });

  it("🔴 no row ever carries both answeredAt and resolvedAt", async () => {
    // The distinction stated as a property of the TABLE rather than of one row.
    // `answeredAt` means the gateway told us and `resolvedAt` means a person
    // decided; a row with both would be a sentence that contradicts itself, and
    // any later aggregate over "what the gateway answered" would quietly
    // include a human's reconstruction.
    const order = await heldOrder();
    const first = await erroredAttempt(order.id);
    const second = await prisma.orderRefundAttempt.create({
      data: {
        orderId: order.id,
        outcome: "SUCCEEDED",
        amountMinor: 1000,
        currencyCode: "EUR",
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: `pi_${unique()}`,
        idempotencyKey: `refund:order:${order.id}:0:1000`,
        // A row the GATEWAY answered, so the corpus below holds one of each
        // kind rather than only the one this test creates.
        answeredAt: new Date(),
        refundRef: "re_from_gateway",
        refundRefSource: "GATEWAY",
      },
      select: { id: true },
    });

    await resolveRefundAttempt({
      ...actor,
      attemptId: first.id,
      outcome: "FAILED",
      note: "Provider confirms nothing left.",
    });

    const rows = await prisma.orderRefundAttempt.findMany({ where: { orderId: order.id } });
    // The corpus, asserted before the verdict: one row answered by the gateway
    // and one resolved by a person really exist. Without this, "no row has
    // both" is satisfied by a table where neither column is ever set.
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.answeredAt !== null).map((r) => r.id)).toEqual([second.id]);
    expect(rows.filter((r) => r.resolvedAt !== null).map((r) => r.id)).toEqual([first.id]);

    for (const row of rows) {
      expect(row.answeredAt !== null && row.resolvedAt !== null, `row ${row.id} claims both`).toBe(
        false,
      );
    }
  });
});
