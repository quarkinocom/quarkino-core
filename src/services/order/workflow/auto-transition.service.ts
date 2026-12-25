import { logger } from "../../../lib/logger.js";
import { findOrdersDueForAutoTransition } from "../../../repositories/order/order-workflow.repository.js";
import { transitionOrder } from "./transition.service.js";
import { loadOrderWorkflow } from "./workflow.service.js";

/**
 * Timed transitions (M29 T29.13) — Quark's `REPAY_TIME_LIMIT`, generalised.
 *
 * A transition with `autoAfterMinutes` fires by itself once an order has sat in
 * its `from` state that long. The classic use is auto-cancelling an unpaid
 * order so its pieces go back on sale.
 *
 * Idempotence comes from the state machine itself, not from a ledger: the sweep
 * only ever selects orders that are STILL in the `from` state, and the first
 * transition moves them out of it. A second run — or a second worker — finds
 * nothing. That is stronger than a dedupe key, because it stays true even if a
 * run dies half-way through the batch.
 */

/** How many orders one sweep will move per transition, so a backlog cannot monopolise it. */
const BATCH_LIMIT = 50;

/**
 * How many orders one sweep will LOOK at per transition. The ones whose guard
 * refuses stay where they are, and stay oldest, so a sweep that only looked at
 * the oldest 50 was starved by 50 of them: it pages past what refused instead
 * (F-512), and this bounds the reading when a great many refuse.
 */
const SCAN_LIMIT = 2000;

export interface AutoTransitionSweepResult {
  moved: number;
  failed: number;
}

export async function runDueAutoTransitions(): Promise<AutoTransitionSweepResult> {
  const workflow = await loadOrderWorkflow();
  const timed = workflow.transitions.filter(
    (transition) => transition.autoAfterMinutes !== null && transition.autoAfterMinutes > 0,
  );
  if (timed.length === 0) return { moved: 0, failed: 0 };

  let moved = 0;
  let failed = 0;

  for (const transition of timed) {
    const minutes = transition.autoAfterMinutes ?? 0;
    let movedHere = 0;
    let scanned = 0;
    let after: string | undefined;
    const now = new Date();
    while (movedHere < BATCH_LIMIT && scanned < SCAN_LIMIT) {
      const due = await findOrdersDueForAutoTransition(
        transition.fromKey,
        minutes,
        BATCH_LIMIT,
        after,
        now,
      );
      if (due.length === 0) break;
      after = due[due.length - 1]!.id;
      scanned += due.length;
      for (const order of due) {
        if (movedHere >= BATCH_LIMIT) break;
        try {
          await transitionOrder(
            order.id,
            transition.toKey,
            { kind: "system", reason: `auto:${transition.key}` },
            {
              // A timed cancellation is the shop's own decision, so it satisfies
              // the explicit-confirmation guard a customer would have to pass.
              confirm: true,
              messageKey: "order.event.auto_transition",
              params: { label: transition.label, minutes },
            },
          );
          moved += 1;
          movedHere += 1;
        } catch (error) {
          // A guard that refuses (the order was paid in the meantime) is a normal
          // outcome, not an incident — it is logged at debug and the sweep moves on.
          failed += 1;
          logger.debug(
            {
              orderId: order.id,
              transition: transition.key,
              error: error instanceof Error ? error.message : String(error),
            },
            "auto-transition skipped",
          );
        }
      }
    }
  }

  return { moved, failed };
}
