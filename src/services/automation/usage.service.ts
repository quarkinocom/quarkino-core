import { logger } from "../../lib/logger.js";
import {
  countUsageForActor,
  countUsageSince,
  createModelUsage,
  spendByCurrencySince,
} from "../../repositories/automation/automation.repository.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { notify } from "../notifications/notify.js";
import { convertSpend } from "../currency/spend-conversion.js";
import { describeUnconvertible } from "../../lib/money/spend.js";
import { getAutomationLimits } from "./settings.js";
import type { ProviderUsage } from "./providers/types.js";

/**
 * The usage ledger, and the two alerts that stand in for a spend ceiling
 * (M45 T45.2a, T45.3d, D45.4).
 *
 * The precedent is the argument for the whole file: Quark's AI module is a
 * table of THREADS with no cost field anywhere. A metered external dependency
 * with no usage accounting is how a bill arrives unexplained, and the accounting
 * is built before the first call rather than after the first surprise.
 *
 * ONE ledger for translation, assist and vision, because the monthly figure an
 * alert is measured against has to be the whole spend. Two would be two half
 * answers.
 */

/**
 * What a configured provider serves: the route an `AutomationProvider` row is
 * on, and the registry its adapter is looked up in. The admin surface offers
 * these and no other.
 */
export const PROVIDER_PURPOSES = ["translation", "assist", "vision"] as const;
export type ProviderPurpose = (typeof PROVIDER_PURPOSES)[number];

/**
 * What the ledger is recording — the purposes that share it.
 *
 * Every provider purpose, and the ones that spend through another's route:
 * `conversation_translation` is the helpdesk translating a message (D-011 §8).
 * It is a translation, served by the providers configured for `translation`,
 * and recorded under its own name so the month's figure says what the helpdesk
 * cost apart from the catalogue.
 */
export const USAGE_PURPOSES = [...PROVIDER_PURPOSES, "conversation_translation"] as const;
export type UsagePurpose = (typeof USAGE_PURPOSES)[number];

/** The route a purpose spends through: its own, or the provider purpose it is a use of. */
export function routeOf(purpose: UsagePurpose): ProviderPurpose {
  return purpose === "conversation_translation" ? "translation" : purpose;
}

/**
 * How a call ended. A refusal costs nothing and is still recorded.
 *
 * `MEMORY_HIT` (M61 T61.1, D61.2) is a serve from the translation memory: no
 * vendor was called, `costMinor` is 0, and the money NOT spent is frozen in
 * `avoidedCostMinor`. A distinct outcome rather than an `OK` with zero cost,
 * because "we bought this" and "we did not have to" must never be summed,
 * averaged or rate-limited together.
 */
export const USAGE_OUTCOMES = ["OK", "FAILED", "REFUSED", "MEMORY_HIT"] as const;
export type UsageOutcome = (typeof USAGE_OUTCOMES)[number];

export interface RecordUsageInput {
  purpose: UsagePurpose;
  providerId?: string | null;
  providerKey: string;
  actionKey?: string | null;
  actorId?: string | null;
  /** `ADMIN`, `SYSTEM` — who is answerable. A job with no operator says so. */
  actorKind: string;
  targetType?: string | null;
  targetId?: string | null;
  usage?: ProviderUsage;
  outcome: UsageOutcome;
  errorClass?: string | null;
  organizationId?: string;
  /** Minor units per MILLION units of the provider's own unit, from its settings. */
  pricePerMillionMinor?: number;
  /**
   * What a MEMORY_HIT would have cost at serve time (T61.1 AC 3-4). Frozen
   * here for the same reason `costMinor` is: a saving recomputed at read time
   * changes whenever the price does, and stops being a record.
   */
  avoidedCostMinor?: number;
  /**
   * sha256/16 of each answer the call produced (T61.4 AC 6) — what a later
   * verdict verifies its "original" against, with no answer text stored.
   */
  answerDigests?: string[];
}

/**
 * The cost of a call, in minor units.
 *
 * Rounded UP: under-reporting a bill is the direction that surprises somebody,
 * and a fraction of a minor unit is not a thing the vendor will forget to
 * charge for.
 */
export function costOf(units: number, pricePerMillionMinor: number): number {
  if (!Number.isFinite(units) || units <= 0) return 0;
  if (!Number.isFinite(pricePerMillionMinor) || pricePerMillionMinor <= 0) return 0;
  return Math.ceil((units * pricePerMillionMinor) / 1_000_000);
}

/**
 * Record one invocation, then check both alert conditions.
 *
 * Never throws. A ledger write that failed the operation it was describing
 * would make the accounting a reason not to have accounting — the same
 * best-effort rule the audit and notification paths already follow. It logs
 * instead, because a ledger silently missing rows is worse than a noisy one.
 *
 * Returns the row's id (or null when the write failed), so a caller can hand
 * it to the operator whose later verdict must land on THIS row (T61.4 AC 1).
 */
export async function recordModelUsage(input: RecordUsageInput): Promise<string | null> {
  const limits = await getAutomationLimits();
  const units = input.usage?.units ?? 0;
  const costMinor = costOf(units, input.pricePerMillionMinor ?? 0);

  let usageId: string;
  try {
    const row = await createModelUsage({
      organizationId: input.organizationId ?? ROOT_ORGANIZATION_ID,
      purpose: input.purpose,
      providerId: input.providerId ?? null,
      providerKey: input.providerKey,
      actionKey: input.actionKey ?? null,
      actorId: input.actorId ?? null,
      actorKind: input.actorKind,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      units,
      unitKind: input.usage?.unitKind ?? "characters",
      costMinor,
      avoidedCostMinor: input.avoidedCostMinor ?? 0,
      currencyCode: limits.usageCurrency,
      outcome: input.outcome,
      errorClass: input.errorClass ?? null,
      answerDigests: input.answerDigests ?? [],
    });
    usageId = row.id;
  } catch (err) {
    logger.error({ err }, "model usage ledger write failed");
    return null;
  }

  // A refusal or a memory serve cost nothing and reached no vendor, so it
  // moves neither alert.
  if (input.outcome === "REFUSED" || input.outcome === "MEMORY_HIT") return usageId;
  await checkAlerts(limits);
  return usageId;
}

/** The first instant of the current calendar month, UTC. */
export function startOfMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * The two alerts (D45.4).
 *
 * Best-effort and deduped per period, so a busy hour does not turn one warning
 * into a hundred. Both go through the notification engine rather than a bespoke
 * path — an ops signal nobody configured a channel for is not an ops signal.
 */
async function checkAlerts(limits: Awaited<ReturnType<typeof getAutomationLimits>>): Promise<void> {
  const now = new Date();
  try {
    if (limits.spendAlertMinor > 0) {
      // 🔴 CONVERTED, not summed (M68 T68.3). #686 named the notification alert;
      // this is the identical defect in the identical control, and `ModelUsage`
      // carries a NON-nullable currency, so every row has one and a bare sum
      // crossed all of them. Fixing one and leaving the other would have been
      // half a fix with a milestone boundary drawn round it.
      const spend = await spendBasis(now, limits.usageCurrency);
      if (spend.convertedMinor >= limits.spendAlertMinor) {
        await notify(
          "automation.spend_threshold",
          {
            spentMinor: String(spend.convertedMinor),
            thresholdMinor: String(limits.spendAlertMinor),
            currency: limits.usageCurrency,
            unconvertible: describeUnconvertible(spend.unconvertible),
          },
          // Once per calendar month. The threshold does not un-cross itself.
          { dedupeKey: `automation-spend:${now.getUTCFullYear()}-${now.getUTCMonth()}` },
        );
      }
    }

    // The alert that catches a runaway loop WHILE it is happening. With no
    // ceiling, the monthly threshold above notices one only after it has
    // finished being expensive, so this is not a second version of it.
    const windowStart = new Date(now.getTime() - limits.rateAlertWindowMinutes * 60_000);
    const calls = await countUsageSince(windowStart);
    if (calls >= limits.rateAlertCalls) {
      await notify(
        "automation.rate_anomaly",
        {
          calls: String(calls),
          windowMinutes: String(limits.rateAlertWindowMinutes),
          threshold: String(limits.rateAlertCalls),
        },
        // Per window, not per call: the point is to be told once that something
        // is running away, not to be told by the thing that is running away.
        {
          dedupeKey: `automation-rate:${Math.floor(
            now.getTime() / (limits.rateAlertWindowMinutes * 60_000),
          )}`,
        },
      );
    }
  } catch (err) {
    logger.error({ err }, "automation usage alerting failed");
  }
}

export interface RateVerdict {
  allowed: boolean;
  /** Which limit refused it — for the keyed error and for the ledger row. */
  reason?: "actor" | "instance";
}

/**
 * The rate limits (T45.3d, D45.4).
 *
 * Two of them, and the instance-wide one is not redundant: a per-actor limit
 * with no global companion leaves nothing between twenty operators and twenty
 * times the allowance, and with no spend ceiling in the design that gap has
 * nothing behind it.
 */
export async function checkRateLimits(
  actorId: string | null,
  opts: { actionKey?: string } = {},
): Promise<RateVerdict> {
  const limits = await getAutomationLimits();
  const hourAgo = new Date(Date.now() - 60 * 60_000);

  if (limits.instanceCallsPerHour > 0) {
    const instanceCalls = await countUsageSince(hourAgo);
    if (instanceCalls >= limits.instanceCallsPerHour) return { allowed: false, reason: "instance" };
  }
  if (actorId && limits.actorCallsPerHour > 0) {
    const actorCalls = await countUsageForActor(actorId, hourAgo, opts);
    if (actorCalls >= limits.actorCallsPerHour) return { allowed: false, reason: "actor" };
  }
  return { allowed: true };
}

/**
 * The ONE place this ledger's spend becomes money (M68 T68.3, #686).
 *
 * The alert and the ops widget both read it. They could each have assembled the
 * grouped query and the converter themselves — they did, briefly — and then one
 * of them could have been given a different bound or a different instant with
 * nothing to say so. A test that compares the two numbers cannot see a second
 * implementation while it still agrees; the protection is that there is only
 * one. Its notification twin is `notifications/spend-basis.ts`.
 */
export async function spendBasis(now: Date, usageCurrency: string) {
  return convertSpend(await spendByCurrencySince(startOfMonth(now)), usageCurrency, now);
}

/**
 * This calendar month's spend, in the instance's spend currency — what the ops
 * widget reads.
 *
 * Converted, like the alert (M68 T68.3). A widget showing a number that is not
 * money in any currency is the same defect the alert had, one screen over, and
 * the two must not disagree.
 */
export async function spendThisMonth(now: Date = new Date()): Promise<number> {
  const limits = await getAutomationLimits();
  const spend = await spendBasis(now, limits.usageCurrency);
  return spend.convertedMinor;
}
