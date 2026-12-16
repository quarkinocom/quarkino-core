import { CostingMethod } from "../../generated/prisma/enums.js";

/**
 * What the goods that left actually cost (M67 T67.1 AC 2 + AC 4, #247).
 *
 * ## Pure, and deliberately so
 *
 * This module takes rows and returns numbers. No database, no clock, no
 * currency lookup — because AC 2 asks for a test that asserts **the specific
 * number** each method produces from the same movements, and that is the test
 * which distinguishes a costing implementation from a plausible one. A function
 * that had to be set up with fixtures would get one such test; this one gets a
 * table of them.
 *
 * ## One column, one currency
 *
 * Every amount here is `unitCostBaseMinor` — the instance's base currency,
 * always. The original amount and its currency are recorded on the row and are
 * for the invoice and the supplier; they are never summed. That is what makes
 * #686's shape structurally impossible rather than merely avoided: **100 in one
 * currency and 100 in another cannot produce 200 because the other currency is
 * not in the arithmetic at all** (AC 4). It is also why FIFO's layers are
 * ordered and consumed in the base currency — "the oldest layer" has no meaning
 * across two currencies (AC 4a).
 *
 * ## An uncosted movement is excluded and COUNTED, never valued at zero
 *
 * Zero is the most flattering possible wrong answer: it produces a margin of
 * 100%, which looks like success and is therefore the figure least likely to be
 * questioned. So units received without a cost enter the pool as **uncosted**,
 * an outbound that consumes them contributes nothing to COGS, and the count of
 * such units comes back as part of the answer (AC 6). A caller reports coverage
 * beside the figure; a margin whose coverage is 40% is not a margin, and the
 * only way to know that is to be told.
 */

/** One ledger row, reduced to what costing reasons about. */
export interface CostedMovement {
  /** Signed: positive receives, negative issues. */
  quantity: number;
  /** In the BASE currency's minor units. Null means the cost was never recorded. */
  unitCostBaseMinor: number | null;
  occurredAt: Date;
}

export interface CogsResult {
  /** The cost of everything that left, in base-currency minor units. */
  cogsBaseMinor: number;
  /** Units that left and had a cost behind them. */
  costedUnits: number;
  /** Units that left whose cost was never recorded. Excluded from `cogsBaseMinor`. */
  uncostedUnits: number;
  /**
   * Units that left with nothing in the pool to consume — stock issued that was
   * never received through the ledger. Distinct from uncosted: those units'
   * cost is unknown, these units' EXISTENCE is unexplained, and folding them
   * together would hide a ledger gap inside a costing gap.
   */
  unexplainedUnits: number;
  /** `costedUnits / (costedUnits + uncostedUnits)`, or null when nothing left. */
  coverage: number | null;
}

/**
 * The period a figure is ABOUT, which is not the period the arithmetic reads.
 *
 * 🔴 Cost of goods sold in March depends on every receipt since the shop
 * opened: under FIFO the layer March consumes may have arrived in January, and
 * under weighted average the running average when March began is the whole of
 * January and February. So the caller passes the full history up to the
 * window's end, and only issues INSIDE the window are added to the figure.
 *
 * Slicing the movements to the window first is the plausible wrong version. It
 * produces a smaller, faster, confidently wrong number — every issue in March
 * whose layer arrived earlier becomes `unexplainedUnits`, and a report that
 * shows coverage would suddenly show a great deal of it.
 */
export interface CogsWindow {
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}

/** One receipt still holding units, in arrival order. */
interface Layer {
  units: number;
  /** Null for a receipt whose cost nobody recorded. */
  unitCostBaseMinor: number | null;
}

const empty = (): CogsResult => ({
  cogsBaseMinor: 0,
  costedUnits: 0,
  uncostedUnits: 0,
  unexplainedUnits: 0,
  coverage: null,
});

const withCoverage = (result: CogsResult): CogsResult => {
  const left = result.costedUnits + result.uncostedUnits;
  return { ...result, coverage: left === 0 ? null : result.costedUnits / left };
};

/**
 * Run the ledger through the declared method.
 *
 * Rows are sorted by `occurredAt` — **when it happened**, not when it was
 * recorded, which is exactly why the ledger keeps the two apart. A movement
 * entered late still costs at its own place in the sequence, and under FIFO
 * that is the difference between the right layer and a later one.
 */
export function computeCogs(
  movements: readonly CostedMovement[],
  method: CostingMethod,
  window?: CogsWindow,
): CogsResult {
  const ordered = [...movements].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const counts = (movement: CostedMovement): boolean =>
    !window || (movement.occurredAt >= window.from && movement.occurredAt < window.to);
  return withCoverage(
    method === CostingMethod.FIFO ? runFifo(ordered, counts) : runWeightedAverage(ordered, counts),
  );
}

/**
 * Oldest layer first.
 *
 * A queue of receipts, each consumed in arrival order. This is the method a
 * shop selling serial-tracked or perishable goods chooses deliberately, and the
 * one whose answer moves when prices move.
 */
function runFifo(
  ordered: readonly CostedMovement[],
  counts: (movement: CostedMovement) => boolean,
): CogsResult {
  const layers: Layer[] = [];
  const result = empty();

  for (const movement of ordered) {
    if (movement.quantity > 0) {
      layers.push({ units: movement.quantity, unitCostBaseMinor: movement.unitCostBaseMinor });
      continue;
    }
    // Layers are consumed whether or not this issue is inside the window: the
    // shelf does not care which period a report is about.
    const inWindow = counts(movement);
    let remaining = -movement.quantity;
    while (remaining > 0 && layers.length > 0) {
      const layer = layers[0]!;
      const taken = Math.min(remaining, layer.units);
      if (inWindow) {
        if (layer.unitCostBaseMinor === null) {
          result.uncostedUnits += taken;
        } else {
          result.cogsBaseMinor += taken * layer.unitCostBaseMinor;
          result.costedUnits += taken;
        }
      }
      layer.units -= taken;
      remaining -= taken;
      if (layer.units === 0) layers.shift();
    }
    // Nothing left to consume. The units went out anyway — the ledger says so —
    // and pretending they cost the last known price would be inventing a layer.
    if (inWindow) result.unexplainedUnits += remaining;
  }
  return result;
}

/**
 * The running average of everything received.
 *
 * The default, because it is the safest answer for somebody who has not yet
 * decided: no layer has to be tracked and one price movement does not swing the
 * figure. Buy at 100 and at 120, sell one, and the answer is 110.
 *
 * 🔴 The average is recomputed on every receipt and **is not re-derived from
 * the whole history** when stock is issued. That is the method, not a
 * shortcut: the cost of what left is the average that stood when it left, so an
 * expensive purchase in December must not retroactively raise what November's
 * sales cost. Recomputing over the full history is the plausible wrong
 * implementation, and it passes any test whose movements all precede its sales.
 *
 * Uncosted receipts are held apart rather than averaged in as zero — averaging
 * an unknown as nothing drags the whole average down and there is no way to see
 * that it happened.
 */
function runWeightedAverage(
  ordered: readonly CostedMovement[],
  counts: (movement: CostedMovement) => boolean,
): CogsResult {
  const result = empty();
  let costedUnitsHeld = 0;
  let costedValueHeld = 0;
  let uncostedUnitsHeld = 0;

  for (const movement of ordered) {
    if (movement.quantity > 0) {
      if (movement.unitCostBaseMinor === null) {
        uncostedUnitsHeld += movement.quantity;
      } else {
        costedUnitsHeld += movement.quantity;
        costedValueHeld += movement.quantity * movement.unitCostBaseMinor;
      }
      continue;
    }
    const inWindow = counts(movement);
    let remaining = -movement.quantity;
    // The costed pool goes first: an average exists for it, and consuming the
    // uncosted units before it would report better coverage than the shop has.
    const fromCosted = Math.min(remaining, costedUnitsHeld);
    if (fromCosted > 0) {
      const average = costedValueHeld / costedUnitsHeld;
      const charged = Math.round(average * fromCosted);
      if (inWindow) {
        result.cogsBaseMinor += charged;
        result.costedUnits += fromCosted;
      }
      costedValueHeld -= charged;
      costedUnitsHeld -= fromCosted;
      remaining -= fromCosted;
    }
    const fromUncosted = Math.min(remaining, uncostedUnitsHeld);
    if (fromUncosted > 0) {
      if (inWindow) result.uncostedUnits += fromUncosted;
      uncostedUnitsHeld -= fromUncosted;
      remaining -= fromUncosted;
    }
    if (inWindow) result.unexplainedUnits += remaining;
  }
  return result;
}
