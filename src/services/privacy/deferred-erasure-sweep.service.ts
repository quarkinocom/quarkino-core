import { logger } from "../../lib/logger.js";
import { notify } from "../notifications/notify.js";
import { dischargeDueErasures, type DischargeResult } from "./deferred-erasure.service.js";

/**
 * The scheduled run of the postponed erasures (B8, GDPR Art. 17).
 *
 * It was a command an operator ran (`npm run privacy:discharge-erasures`), and
 * an obligation that comes due and is never executed is the failure the pending
 * record exists to prevent: "not yet" quietly became "never". The worker
 * (`deferred-erasure.worker.ts`) now runs this on a schedule, and the command
 * calls the same function.
 *
 * What it adds to {@link dischargeDueErasures}, which already keeps one failing
 * request from stopping the others and leaves it pending for the next run, is
 * the alert: a request that is due and could not be carried out is told to the
 * operators (`ops.erasure_sweep.stuck`), once a day while it lasts, because a
 * log line is not where somebody looks for a legal deadline that has passed.
 * Idempotent: a discharged request is not due again.
 */
export async function runDeferredErasureSweep(now: Date = new Date()): Promise<DischargeResult> {
  const result = await dischargeDueErasures(now);
  if (result.due > 0) {
    logger.info(
      { due: result.due, discharged: result.discharged },
      "deferred erasure sweep carried out the erasures that were due",
    );
  }
  const stuck = result.due - result.discharged;
  if (stuck > 0) {
    await notify(
      "ops.erasure_sweep.stuck",
      { stuck: String(stuck), due: String(result.due), discharged: String(result.discharged) },
      // One message a calendar day while it lasts: the next run meets the same
      // request, and an alert every six hours is one that gets muted.
      { dedupeKey: `erasure-sweep-stuck:${now.toISOString().slice(0, 10)}` },
    );
  }
  return result;
}
