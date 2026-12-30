import { isFeatureEnabled } from "../features/feature-flags.service.js";
import {
  countUsageForActor,
  countUsageSince,
} from "../../repositories/automation/automation.repository.js";
import { AppError, BadRequestError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import { getAutomationLimits } from "./settings.js";

/**
 * What a run that will spend model calls is asked BEFORE it starts (F-333,
 * F-334).
 *
 * `invokeProvider` asks the same two questions at every call, and that stays
 * the real gate. Asked only there, a run that could never work was accepted
 * with a 202 and found out later: a switched-off feature became a FAILED job,
 * and a run needing more calls than the operator's hourly allowance stopped
 * half way. The person at the request is the one who can act on either, so they
 * are told at the request.
 */

/** The kill switch, for a caller that reports it rather than refusing. */
export function automationIsEnabled(): Promise<boolean> {
  return isFeatureEnabled("content_automation");
}

/** The kill switch, answered as `invokeProvider` answers it (400 `automation.disabled`). */
export async function assertAutomationEnabled(): Promise<void> {
  if (!(await automationIsEnabled())) {
    throw new BadRequestError({ messageKey: "automation.disabled" });
  }
}

/**
 * Refuse a run needing more calls than this operator (and the instance) may
 * still make this hour: 422 naming how many it needs and how many remain.
 *
 * A limit of 0 is "no limit", as in `checkRateLimits`. This is a pre-flight on
 * the ledger as it stands: other calls made meanwhile are still counted by
 * `invokeProvider` per call.
 */
export async function assertCallsWithinAllowance(
  actorId: string | null,
  calls: number,
  field: string,
): Promise<void> {
  if (calls <= 0) return;
  const limits = await getAutomationLimits();
  const hourAgo = new Date(Date.now() - 60 * 60_000);
  const remaining: number[] = [];
  if (actorId && limits.actorCallsPerHour > 0) {
    const used = await countUsageForActor(actorId, hourAgo);
    remaining.push(Math.max(0, limits.actorCallsPerHour - used));
  }
  if (limits.instanceCallsPerHour > 0) {
    const used = await countUsageSince(hourAgo);
    remaining.push(Math.max(0, limits.instanceCallsPerHour - used));
  }
  if (remaining.length === 0) return;
  const left = Math.min(...remaining);
  if (calls <= left) return;
  throw new AppError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    "This run needs more model calls than the hourly allowance has left.",
    { fields: { [field]: "automation.run_exceeds_hourly_limit" }, needed: calls, remaining: left },
    "automation.run_exceeds_hourly_limit",
    { needed: calls, remaining: left },
  );
}
