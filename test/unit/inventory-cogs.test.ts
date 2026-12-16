import { describe, expect, it } from "vitest";
import { computeCogs, type CostedMovement } from "../../src/services/inventory/cogs.js";
import { CostingMethod } from "../../src/generated/prisma/enums.js";

/**
 * The number each costing method actually produces (M67 T67.1 AC 2, #247).
 *
 * ## Why the assertions are exact
 *
 * AC 2 asks for the **specific number**, and that is the whole point: a test
 * that asserts "a cost came back" passes against every one of the three
 * standard methods and against an implementation that returns the last price it
 * saw. Buy at 100 and at 120, sell one — FIFO says 100, weighted average says
 * 110 — and only a test naming 110 can tell those two apart.
 *
 * The arithmetic is deliberately in base-currency minor units and nothing else.
 * The original amount and its currency live on the row for the invoice; they
 * are never summed, which is what makes #686's shape unreachable here rather
 * than merely avoided.
 */

const at = (day: number) => new Date(Date.UTC(2026, 0, day));

const received = (
  day: number,
  quantity: number,
  unitCostBaseMinor: number | null,
): CostedMovement => ({
  quantity,
  unitCostBaseMinor,
  occurredAt: at(day),
});

const issued = (day: number, quantity: number): CostedMovement => ({
  quantity: -quantity,
  unitCostBaseMinor: null,
  occurredAt: at(day),
});

describe("computeCogs — the two methods disagree, and the test says how", () => {
  /** The breakdown's own example, and the one that distinguishes the methods. */
  const buyAt100Then120SellOne: CostedMovement[] = [
    received(1, 1, 100),
    received(2, 1, 120),
    issued(3, 1),
  ];

  it("FIFO charges the OLDEST layer — 100, not 110 and not 120", () => {
    const result = computeCogs(buyAt100Then120SellOne, CostingMethod.FIFO);
    expect(result.cogsBaseMinor).toBe(100);
    expect(result.costedUnits).toBe(1);
    expect(result.coverage).toBe(1);
  });

  it("WEIGHTED_AVERAGE charges the running average — 110", () => {
    const result = computeCogs(buyAt100Then120SellOne, CostingMethod.WEIGHTED_AVERAGE);
    expect(result.cogsBaseMinor).toBe(110);
    expect(result.costedUnits).toBe(1);
  });

  it("🔴 the average is the one that STOOD when the stock left, not one recomputed later", () => {
    // The plausible wrong implementation: average the whole history, then charge
    // every issue at it. It agrees with the right one on every case where all
    // the buying precedes all the selling — which is most fixtures — and
    // disagrees here, where an expensive purchase lands AFTER the sale.
    //
    // Right: the sale on day 2 costs 100, because 100 was the average then.
    // Wrong: (100 + 300) / 2 = 200.
    const result = computeCogs(
      [received(1, 1, 100), issued(2, 1), received(3, 1, 300)],
      CostingMethod.WEIGHTED_AVERAGE,
    );
    expect(result.cogsBaseMinor).toBe(100);
  });

  it("FIFO consumes across layers when one is not enough", () => {
    // Two at 100, three at 130, sell four: 2×100 + 2×130 = 460.
    const result = computeCogs(
      [received(1, 2, 100), received(2, 3, 130), issued(3, 4)],
      CostingMethod.FIFO,
    );
    expect(result.cogsBaseMinor).toBe(460);
    expect(result.costedUnits).toBe(4);
  });

  it("orders by when it HAPPENED, not by the order the rows arrive in", () => {
    // The ledger keeps `occurredAt` apart from `createdAt` precisely because a
    // movement can be entered late. Under FIFO that is the difference between
    // the right layer and a later one, so the rows are shuffled here.
    const result = computeCogs(
      [issued(3, 1), received(2, 1, 120), received(1, 1, 100)],
      CostingMethod.FIFO,
    );
    expect(result.cogsBaseMinor).toBe(100);
  });

  it("🔴 excludes an uncosted unit and COUNTS it — never values it at zero", () => {
    // Zero would make this sale look like 100% margin, which is the most
    // flattering possible wrong answer and therefore the least questioned.
    const result = computeCogs([received(1, 1, null), issued(2, 1)], CostingMethod.FIFO);
    expect(result.cogsBaseMinor).toBe(0);
    expect(result.costedUnits).toBe(0);
    expect(result.uncostedUnits).toBe(1);
    // The figure a caller must show beside the margin: none of what left is costed.
    expect(result.coverage).toBe(0);
  });

  it("reports partial coverage as a fraction, so a margin can be judged", () => {
    const result = computeCogs(
      [received(1, 1, 100), received(2, 3, null), issued(3, 4)],
      CostingMethod.FIFO,
    );
    expect(result.cogsBaseMinor).toBe(100);
    expect(result.costedUnits).toBe(1);
    expect(result.uncostedUnits).toBe(3);
    expect(result.coverage).toBe(0.25);
  });

  it("weighted average holds uncosted stock apart instead of averaging it in as zero", () => {
    // Averaging an unknown as nothing drags the average down invisibly: one at
    // 100 and one uncosted would report 50 a unit, and nothing would say so.
    const result = computeCogs(
      [received(1, 1, 100), received(2, 1, null), issued(3, 1)],
      CostingMethod.WEIGHTED_AVERAGE,
    );
    expect(result.cogsBaseMinor).toBe(100);
    expect(result.uncostedUnits).toBe(0);
  });

  it("names stock that left with nothing to consume, separately from uncosted stock", () => {
    // Two different gaps. This unit's EXISTENCE is unexplained — nothing ever
    // received it — while an uncosted unit's existence is known and its price
    // is not. Folding them together hides a ledger hole inside a costing hole.
    for (const method of [CostingMethod.FIFO, CostingMethod.WEIGHTED_AVERAGE]) {
      const result = computeCogs([issued(1, 2)], method);
      expect(result.unexplainedUnits).toBe(2);
      expect(result.cogsBaseMinor).toBe(0);
      expect(result.coverage).toBeNull();
    }
  });

  it("reports no coverage at all when nothing left the shelf", () => {
    const result = computeCogs([received(1, 5, 100)], CostingMethod.FIFO);
    expect(result.coverage).toBeNull();
    expect(result.cogsBaseMinor).toBe(0);
  });

  it("🔴 100 in one currency and 100 in another cannot make 200 — #686's exact shape", () => {
    // The defect this milestone was warned about, expressed as the only way it
    // could still occur: two costs whose ORIGINAL amounts are both 100 but whose
    // base equivalents differ. The engine sees only the base column, so the
    // answer is 100 + 250, never 100 + 100.
    const result = computeCogs(
      [received(1, 1, 100), received(2, 1, 250), issued(3, 2)],
      CostingMethod.FIFO,
    );
    expect(result.cogsBaseMinor).toBe(350);
    expect(result.cogsBaseMinor).not.toBe(200);
  });
});
