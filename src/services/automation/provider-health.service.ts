import { logger } from "../../lib/logger.js";
import {
  breakerAllowsAttempt,
  breakerOnFailure,
  breakerStatus,
  type BreakerStatus,
} from "../../lib/breaker.js";
import {
  bumpProviderSuccess,
  findProviderHealth,
  upsertProviderHealth,
} from "../../repositories/automation/automation.repository.js";
import { notify } from "../notifications/notify.js";
import { getAutomationLimits } from "./settings.js";
import { AUTOMATION_UNAVAILABLE_CLASSES, type ProviderErrorClass } from "./providers/types.js";

/**
 * The automation provider's circuit breaker (M61 T61.3, #460).
 *
 * M41's channel breaker, reused: the state machine is the SHARED
 * `lib/breaker.ts` (extracted from `channel-health.service.ts` for exactly
 * this task), the row is this domain's own (`AutomationProviderHealth`), and
 * the rules are M41's rules —
 *
 *  1. Only an UNAVAILABLE-classed failure counts. A refusal (rate limit,
 *     refused content, bad credential) says something about the request or
 *     the configuration, and counting it would let a batch of bad requests
 *     take a healthy vendor out of rotation.
 *  2. Recovery is by PROBE: past the cooldown the next call goes through, and
 *     its success is what closes the breaker.
 *  3. The ops alert fires once, on the closed→open transition — the point is
 *     to be told a provider is down, not to be told by every call that
 *     discovers it.
 *
 * 🔒 One deliberate difference from M41 (recorded in the T61.3 reuse table):
 * nothing here accepts or stores provider TEXT. M41's row keeps a redacted
 * `lastError` string for its operator surface; M45's rule for this domain is
 * stricter — the class, never the vendor's words — so this service takes a
 * {@link ProviderErrorClass} and nothing else.
 */

/** May this provider be attempted right now? False only while OPEN. */
export async function providerIsAvailable(providerId: string, now = new Date()): Promise<boolean> {
  const row = await findProviderHealth(providerId);
  return breakerAllowsAttempt(row?.cooldownUntil ?? null, now);
}

/** The operator-facing state, for the usage/ops read (T61.1 AC 4's neighbour). */
export async function providerBreakerStatus(
  providerId: string,
  now = new Date(),
): Promise<BreakerStatus> {
  const row = await findProviderHealth(providerId);
  return breakerStatus(row?.cooldownUntil ?? null, now);
}

/** A call got through: reset the outage streak and close the breaker. */
export async function recordProviderSuccess(providerId: string): Promise<void> {
  try {
    await bumpProviderSuccess(providerId);
  } catch (err) {
    logger.error({ err, providerId }, "automation provider health success write failed");
  }
}

/**
 * A call failed. Only an UNAVAILABLE class moves the breaker.
 *
 * Returns whether the breaker OPENED on this failure, so the caller can act
 * on the transition. The alert itself is fired here — once, deduped on the
 * opening — because every caller would otherwise have to remember to.
 */
export async function recordProviderFailure(
  provider: { id: string; key: string; name?: string },
  /** The classified failure — never the provider's words. */
  errorClass: string,
  now = new Date(),
): Promise<{ opened: boolean }> {
  try {
    const limits = await getAutomationLimits();
    const row = await findProviderHealth(provider.id);
    const decision = breakerOnFailure({
      current: row ?? null,
      isOutage: AUTOMATION_UNAVAILABLE_CLASSES.has(errorClass as ProviderErrorClass),
      threshold: limits.breakerThreshold,
      cooldownSeconds: limits.breakerCooldownSeconds,
      now,
    });

    await upsertProviderHealth(provider.id, {
      consecutiveOutages: decision.consecutiveOutages,
      failureCount: (row?.failureCount ?? 0) + 1,
      lastFailureAt: now,
      // The CLASS — never the provider's words (M45's rule, re-asserted on
      // this new path because a fallback is a new place to leak them).
      lastErrorClass: String(errorClass).slice(0, 100),
      ...(decision.opened
        ? { openedAt: decision.openedAt!, cooldownUntil: decision.cooldownUntil! }
        : {}),
    });

    if (decision.opened) {
      await notify(
        "automation.provider_down",
        { providerKey: provider.key, errorClass: String(errorClass) },
        {
          dedupeKey: `automation-provider-down:${provider.id}:${row?.openedAt?.toISOString() ?? now.toISOString()}`,
        },
      );
    }
    return { opened: decision.opened };
  } catch (err) {
    logger.error({ err, providerId: provider.id }, "automation provider health write failed");
    return { opened: false };
  }
}
