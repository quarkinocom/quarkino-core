import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
const mockStripe = vi.hoisted(() => ({
  refundPaymentIntent: vi.fn().mockResolvedValue({ id: "re_1" }),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { defineOrderEffectForTest } =
  await import("../../src/services/order/workflow/effect-registry.js");
const { effectHasSucceeded } = await import("../../src/services/order/workflow/effect-ledger.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The order effect ledger (#285, M50 T50.4).
 *
 * The precedent answers "has this order's stock been consumed" with a boolean.
 * A boolean records only WHETHER — never when, with what outcome, how many
 * times, or whether the thing was SKIPPED because its precondition did not hold
 * rather than never attempted. Every case here is one of those distinctions.
 *
 * 🔴 AC 7 IS THE ONE THE ISSUE RESTS ON, AND IT HAS A SUBTLETY.
 *
 * "The ledger row is written in the same transaction as the effect's own write"
 * is claimable only for SUCCEEDED `EFFECT` rows. A FAILED one cannot be written
 * on `tx`: the throw rolls the transaction back and would take the row with it,
 * and there is nothing left to be atomic with because the effect's own write
 * rolled back too. Both halves are asserted below — the success row vanishes
 * with a rollback, the failure row survives it.
 */
describe("the order effect ledger (#285)", () => {
  const SYSTEM = { kind: "system", reason: "test" } as const;
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  async function makeOrder(over: Record<string, unknown> = {}) {
    seq += 1;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${seq}`,
        slug: `ledger-piece-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
    return prisma.order.create({
      data: {
        orderNumber: `DEMO-EL-${seq}`,
        email: "buyer@x.com",
        subtotalCents: 120000,
        totalCents: 120000,
        netCents: 98361,
        vatCents: 21639,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: { create: [{ productEntryId: piece.id, title: "Piece", unitPriceCents: 120000 }] },
        ...over,
      },
      include: { lines: true },
    });
  }

  /**
   * The runs for ONE order, in order. Scoped to the order rather than counted
   * globally: `order_effect_runs` is written by every transition in the suite,
   * and a global count is the wrong instrument for "X did not happen" whenever
   * anything else writes the table. Naming one order makes it exact.
   */
  const runsFor = (orderId: string) =>
    prisma.orderEffectRun.findMany({ where: { orderId }, orderBy: { startedAt: "asc" } });

  /** Point a transition's effect list at exactly these keys. */
  async function setEffects(
    transitionKey: string,
    lists: { pre?: string[]; effect?: string[]; post?: string[] },
  ) {
    await prisma.orderTransition.update({
      where: { key: transitionKey },
      data: {
        ...(lists.pre ? { preEffectKeys: lists.pre } : {}),
        ...(lists.effect ? { effectKeys: lists.effect } : {}),
        ...(lists.post ? { postEffectKeys: lists.post } : {}),
      },
    });
    bustWorkflowCache();
  }

  // --- AC1 -------------------------------------------------------------------

  it("writes one row per effect the edge names, even when all of them succeed", async () => {
    for (const n of [1, 2, 3]) {
      defineOrderEffectForTest({
        key: `effect.noop_${n}`,
        kind: "effect",
        description: "Does nothing, successfully.",
        run: () => Promise.resolve(),
      });
    }
    await setEffects("hand_to_courier", {
      effect: ["effect.noop_1", "effect.noop_2", "effect.noop_3"],
      post: [],
    });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    const runs = await runsFor(order.id);
    expect(runs.map((r) => r.effectKey)).toEqual([
      "effect.noop_1",
      "effect.noop_2",
      "effect.noop_3",
    ]);
    expect(runs.every((r) => r.outcome === "SUCCEEDED")).toBe(true);
    expect(runs.every((r) => r.kind === "EFFECT")).toBe(true);
    expect(runs.every((r) => r.transitionKey === "hand_to_courier")).toBe(true);
  });

  // --- AC2 -------------------------------------------------------------------

  it("records FAILED with the error's own message, and does not change what a failure does", async () => {
    defineOrderEffectForTest({
      key: "effect.explode_ledger",
      kind: "effect",
      description: "Always throws.",
      run: () => Promise.reject(new Error("boom from the effect")),
    });
    await setEffects("hand_to_courier", {
      effect: ["effect.snapshot_tracking", "effect.explode_ledger"],
      post: [],
    });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expect(transitionOrder(order.id, "handed_to_courier", SYSTEM)).rejects.toThrow(
      "boom from the effect",
    );

    // The transition's existing behaviour is untouched: nothing moved.
    const after = await prisma.order.findUnique({ where: { id: order.id } });
    expect(after?.stateKey).toBe("paid");

    const runs = await runsFor(order.id);
    // 🔴 AC 7's other half. The SUCCEEDED row for the effect that ran first was
    // written on `tx` and went back with the rollback — a rolled-back effect
    // can never have a row. The FAILED row was written after the unwind and
    // survives, because there is no write left for it to be atomic with.
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      effectKey: "effect.explode_ledger",
      outcome: "FAILED",
      kind: "EFFECT",
      detail: "boom from the effect",
    });
  });

  // --- AC7: the property the whole issue rests on ---------------------------

  /**
   * The sabotage for this one, and the precondition that makes it possible.
   *
   * Break it by writing the SUCCEEDED row on `prisma` instead of `tx` in
   * `transition.service.ts`. Done here it fails with an `AssertionError` naming
   * the property, and the other cases in this file stay green.
   *
   * ⚠️ **That break is only testable because `effect.first_ok` takes no lock on
   * the order.** Where the enclosing transaction holds the row an insert's
   * foreign key needs — as `claimOrderRefund`'s `SELECT … FOR UPDATE` does for
   * `order_refund_attempts` — moving the write outside the transaction is not a
   * sabotage at all. It is a deadlock: every case fails with `P2028` before a
   * single assertion runs, which reads like a verified guard and proves nothing.
   * Check what the transaction locks before trusting that break.
   */
  it("takes a SUCCEEDED effect's row back with the transaction that rolled back", async () => {
    defineOrderEffectForTest({
      key: "effect.first_ok",
      kind: "effect",
      description: "Succeeds, and is then undone by its neighbour.",
      run: () => Promise.resolve(),
    });
    defineOrderEffectForTest({
      key: "effect.then_throw",
      kind: "effect",
      description: "Throws after the one before it succeeded.",
      run: () => Promise.reject(new Error("second leg failed")),
    });
    await setEffects("hand_to_courier", {
      effect: ["effect.first_ok", "effect.then_throw"],
      post: [],
    });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expect(transitionOrder(order.id, "handed_to_courier", SYSTEM)).rejects.toThrow();

    const runs = await runsFor(order.id);
    // `effect.first_ok` genuinely ran and genuinely succeeded — and its work was
    // undone, so claiming it ran would be a lie the ledger tells about a state
    // the database never reached. Exactly one row, and it is the failure.
    expect(runs.map((r) => `${r.effectKey}:${r.outcome}`)).toEqual(["effect.then_throw:FAILED"]);
  });

  it("keeps a SUCCEEDED row when the transaction commits", async () => {
    defineOrderEffectForTest({
      key: "effect.commits_fine",
      kind: "effect",
      description: "Succeeds and is committed.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", { effect: ["effect.commits_fine"], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    const runs = await runsFor(order.id);
    expect(runs.map((r) => `${r.effectKey}:${r.outcome}`)).toEqual([
      "effect.commits_fine:SUCCEEDED",
    ]);
    // The state change and the row committed together.
    const after = await prisma.order.findUnique({ where: { id: order.id } });
    expect(after?.stateKey).toBe("handed_to_courier");
  });

  // --- AC3: a skip is not a success -----------------------------------------

  it("records SKIPPED with its reason, distinguishable from a success in one query", async () => {
    defineOrderEffectForTest({
      key: "effect.skippable",
      kind: "effect",
      description: "Would run, but the caller said the work was already done.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", { effect: ["effect.skippable"], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM, {
      skipEffectKeys: ["effect.skippable"],
    });

    const [run] = await runsFor(order.id);
    expect(run!.outcome).toBe("SKIPPED");
    expect(run!.detail).toMatch(/skipEffectKeys/);

    // One query separates the two, which is the whole of AC 3.
    const succeeded = await prisma.orderEffectRun.count({
      where: { orderId: order.id, outcome: "SUCCEEDED" },
    });
    expect(succeeded).toBe(0);
  });

  // --- AC4: attempts, not a deduplicated summary ----------------------------

  it("writes two truthful rows when an idempotent effect runs twice", async () => {
    let ran = 0;
    defineOrderEffectForTest({
      key: "effect.idempotent",
      kind: "effect",
      description: "Safe to run repeatedly.",
      run: () => {
        ran += 1;
        return Promise.resolve();
      },
    });
    await setEffects("hand_to_courier", { effect: ["effect.idempotent"], post: [] });
    await setEffects("ship", { effect: ["effect.idempotent"], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM);
    await transitionOrder(order.id, "shipped", SYSTEM);

    expect(ran).toBe(2);
    const runs = await runsFor(order.id);
    // Two rows, and they name DIFFERENT transitions — a deduplicated summary
    // would collapse them and lose which move caused which run.
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => r.transitionKey)).toEqual(["hand_to_courier", "ship"]);
  });

  // --- AC5: one query, in order ---------------------------------------------

  it("answers 'which effects have run, in what order, with what outcome' in one query", async () => {
    defineOrderEffectForTest({
      key: "pre.ledger_pre",
      kind: "pre",
      description: "The outside world, before anything is written.",
      run: () => Promise.resolve(),
    });
    defineOrderEffectForTest({
      key: "effect.ledger_effect",
      kind: "effect",
      description: "Inside the transaction.",
      run: () => Promise.resolve(),
    });
    defineOrderEffectForTest({
      key: "post.ledger_post",
      kind: "post",
      description: "After the commit.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", {
      pre: ["pre.ledger_pre"],
      effect: ["effect.ledger_effect"],
      post: ["post.ledger_post"],
    });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    const runs = await runsFor(order.id);
    expect(runs.map((r) => [r.kind, r.effectKey, r.outcome])).toEqual([
      ["PRE", "pre.ledger_pre", "SUCCEEDED"],
      ["EFFECT", "effect.ledger_effect", "SUCCEEDED"],
      ["POST", "post.ledger_post", "SUCCEEDED"],
    ]);
  });

  // --- AC6: the question the booleans existed to answer ---------------------

  it("answers 'has this order's stock been consumed' from the ledger, both ways", async () => {
    defineOrderEffectForTest({
      key: "effect.consume_stock_probe",
      kind: "effect",
      description: "Stands in for stock consumption.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", { effect: ["effect.consume_stock_probe"], post: [] });

    const consumed = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const untouched = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(consumed.id, "handed_to_courier", SYSTEM);

    // Asserted against an order whose stock genuinely was consumed AND one
    // whose was not — a query that answers one correctly is not evidence.
    expect(await effectHasSucceeded(consumed.id, "effect.consume_stock_probe")).toBe(true);
    expect(await effectHasSucceeded(untouched.id, "effect.consume_stock_probe")).toBe(false);
  });

  it("does not count a SKIPPED run as the work having been done", async () => {
    defineOrderEffectForTest({
      key: "effect.consume_skipped",
      kind: "effect",
      description: "Stands in for stock consumption, skipped.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", { effect: ["effect.consume_skipped"], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM, {
      skipEffectKeys: ["effect.consume_skipped"],
    });

    // The distinction a boolean could not make: a row exists, and the answer is
    // still no.
    expect(await runsFor(order.id)).toHaveLength(1);
    expect(await effectHasSucceeded(order.id, "effect.consume_skipped")).toBe(false);
  });

  // --- a guard is a decision, not an effect ---------------------------------

  it("writes no row for a guard, whether it passes or refuses", async () => {
    defineOrderEffectForTest({
      key: "guard.always_refuse",
      kind: "guard",
      description: "Refuses, with a reason.",
      run: () => Promise.resolve({ ok: false, reasonKey: "order.transition_refused" }),
    });
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { guardKeys: ["guard.always_refuse"], effectKeys: [], postEffectKeys: [] },
    });
    bustWorkflowCache();

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expect(transitionOrder(order.id, "handed_to_courier", SYSTEM)).rejects.toMatchObject({
      statusCode: 422,
    });

    // A guard has no side effect to record, and recording it would make AC 5's
    // "which effects have run" answer the wrong question.
    expect(await runsFor(order.id)).toHaveLength(0);
  });

  // --- post-effects: recorded, and still unable to undo the commit ----------

  it("records a failed post-effect and leaves the state change standing", async () => {
    defineOrderEffectForTest({
      key: "post.explodes",
      kind: "post",
      description: "Throws after the commit.",
      run: () => Promise.reject(new Error("queue is down")),
    });
    await setEffects("hand_to_courier", { effect: [], post: ["post.explodes"] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const result = await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    expect(result.order.stateKey).toBe("handed_to_courier");
    expect(result.postEffectFailures).toEqual(["post.explodes"]);

    const [run] = await runsFor(order.id);
    expect(run).toMatchObject({ kind: "POST", outcome: "FAILED", detail: "queue is down" });
  });

  it("records a failed pre-effect, and nothing is written by the transition", async () => {
    defineOrderEffectForTest({
      key: "pre.explodes",
      kind: "pre",
      description: "Throws before the transaction opens.",
      run: () => Promise.reject(new Error("gateway refused")),
    });
    await setEffects("hand_to_courier", { pre: ["pre.explodes"], effect: [], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expect(transitionOrder(order.id, "handed_to_courier", SYSTEM)).rejects.toThrow(
      "gateway refused",
    );

    const after = await prisma.order.findUnique({ where: { id: order.id } });
    expect(after?.stateKey).toBe("paid");
    // The row survives even though the transition did not — a `pre` row is
    // written on the request client precisely because there is no transaction
    // for it to die with.
    const [run] = await runsFor(order.id);
    expect(run).toMatchObject({ kind: "PRE", outcome: "FAILED", detail: "gateway refused" });
  });

  // --- AC8, from the other side ---------------------------------------------

  it("records a newly registered effect with no work at its call site", async () => {
    // The headline claim of #285: an effect author writes a handler and nothing
    // else, and the run is recorded. This effect's body does not mention the
    // ledger; `effect-ledger-structure.test.ts` proves none of them do.
    defineOrderEffectForTest({
      key: "effect.brand_new",
      kind: "effect",
      description: "A handler written with no knowledge of the ledger.",
      run: () => Promise.resolve(),
    });
    await setEffects("hand_to_courier", { effect: ["effect.brand_new"], post: [] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    expect((await runsFor(order.id)).map((r) => r.effectKey)).toEqual(["effect.brand_new"]);
  });

  it("writes no row for an effect key that names nothing", async () => {
    await setEffects("hand_to_courier", { effect: [], post: ["post.does_not_exist"] });

    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const result = await transitionOrder(order.id, "handed_to_courier", SYSTEM);

    // An unknown key is a configuration error. Recording it as a FAILED RUN
    // would claim something ran; the existing logged-failure behaviour stands.
    expect(result.postEffectFailures).toEqual(["post.does_not_exist"]);
    expect(await runsFor(order.id)).toHaveLength(0);
  });
});
