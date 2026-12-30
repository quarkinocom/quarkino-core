import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { BadRequestError, RateLimitedError } from "../../utils/app-error.js";
import { resolveProvidersFor, type ResolvedProvider } from "./provider-config.service.js";
import {
  checkRateLimits,
  recordModelUsage,
  routeOf,
  type UsagePurpose,
  type RecordUsageInput,
} from "./usage.service.js";
import {
  AUTOMATION_UNAVAILABLE_CLASSES,
  ProviderError,
  type ProviderErrorClass,
  type ProviderUsage,
} from "./providers/types.js";
import {
  providerIsAvailable,
  recordProviderFailure,
  recordProviderSuccess,
} from "./provider-health.service.js";

/**
 * The one path to an external model (M45 T45.2a, T45.3d).
 *
 * Everything that spends money goes through here, so the controls exist once
 * rather than in every caller. There are three of them, and D45.4 is explicit
 * that they are not a spend ceiling under another name:
 *
 *   1. **The kill switch** — the `content_automation` feature. Off means no
 *      call reaches a provider, immediately and for every purpose.
 *   2. **The rate limits** — per actor and instance-wide. The instance-wide one
 *      is not redundant: without it, twenty operators each inside their own
 *      allowance are twenty times the allowance, and with no ceiling behind
 *      that there is nothing else in the way.
 *   3. **The ledger** — every invocation recorded, including the ones refused
 *      here, because "we declined to spend this" is as much a fact about the
 *      month as "we spent it".
 *
 * The checks run BEFORE the call, in that order, and the cheapest first: a kill
 * switch that was consulted after the request went out would not be a kill
 * switch.
 */

/** What the caller is asking for, and who is answerable for it. */
export interface InvocationContext {
  purpose: UsagePurpose;
  /** The assist action, or undefined for a translation. */
  actionKey?: string;
  actorId: string | null;
  actorKind: string;
  targetType?: string;
  targetId?: string;
  organizationId?: string;
}

export interface InvocationResult<T> {
  value: T;
  provider: ResolvedProvider;
  /**
   * The OK ledger row's id (T61.4) — the handle a later operator verdict lands
   * on. Null when the ledger write itself failed (the call still succeeded).
   */
  usageId: string | null;
}

/** The ledger row a refusal writes, so the refusal is as visible as the spend. */
async function recordRefusal(
  context: InvocationContext,
  providerKey: string,
  errorClass: string,
): Promise<void> {
  const input: RecordUsageInput = {
    purpose: context.purpose,
    providerKey,
    actionKey: context.actionKey ?? null,
    actorId: context.actorId,
    actorKind: context.actorKind,
    targetType: context.targetType ?? null,
    targetId: context.targetId ?? null,
    outcome: "REFUSED",
    errorClass,
    ...(context.organizationId ? { organizationId: context.organizationId } : {}),
  };
  await recordModelUsage(input);
}

/**
 * Run `call` against the configured provider for this purpose, recording what
 * it cost.
 *
 * `call` returns its own result plus the usage the provider reported, so the
 * ledger is written from the vendor's own figure rather than from a guess. A
 * provider that reports nothing is billed on what was sent, which under-counts
 * and is at least a real number.
 */
export async function invokeProvider<T>(
  context: InvocationContext,
  call: (
    provider: ResolvedProvider,
  ) => Promise<{ value: T; usage: ProviderUsage; answerDigests?: string[] }>,
): Promise<InvocationResult<T>> {
  if (!(await isFeatureEnabled("content_automation"))) {
    await recordRefusal(context, "none", "feature_disabled");
    throw new BadRequestError({ messageKey: "automation.disabled" });
  }

  // The ordered route for this purpose (M61 T61.3, #460): position 0 is the
  // primary, the rest are its fallbacks — M41's route shape, reused.
  // A purpose that is a use of another's route (`conversation_translation`)
  // spends through that route, and is recorded under its own name.
  const providers = await resolveProvidersFor(routeOf(context.purpose));
  if (providers.length === 0) {
    await recordRefusal(context, "none", "not_configured");
    throw new BadRequestError({
      messageKey: "automation.not_configured",
      params: { purpose: context.purpose },
    });
  }

  // Once per invocation, not per attempt: the allowance is about the CALLER's
  // action, and a failover must not consume two slots for one question.
  const verdict = await checkRateLimits(
    context.actorId,
    context.actionKey ? { actionKey: context.actionKey } : {},
  );
  if (!verdict.allowed) {
    await recordRefusal(context, providers[0]!.providerKey, `rate_limited_${verdict.reason}`);
    throw new RateLimitedError({ messageKey: "automation.rate_limited" });
  }

  let lastError: unknown;
  let attempted = 0;

  for (const provider of providers) {
    // An open breaker is skipped WITHOUT paying (AC 4). The skip writes no
    // ledger row per call: the FAILED rows that opened it and the one-time
    // alert already account for the outage, and a row per skipped call while
    // a breaker is open would drown the ledger in what it already knows.
    if (!(await providerIsAvailable(provider.id))) continue;
    attempted += 1;

    try {
      const { value, usage, answerDigests } = await call(provider);
      const usageId = await recordModelUsage({
        purpose: context.purpose,
        providerId: provider.id,
        providerKey: provider.providerKey,
        actionKey: context.actionKey ?? null,
        actorId: context.actorId,
        actorKind: context.actorKind,
        targetType: context.targetType ?? null,
        targetId: context.targetId ?? null,
        usage,
        outcome: "OK",
        pricePerMillionMinor: provider.pricePerMillionMinor,
        ...(answerDigests ? { answerDigests } : {}),
        ...(context.organizationId ? { organizationId: context.organizationId } : {}),
      });
      await recordProviderSuccess(provider.id);
      return { value, provider, usageId };
    } catch (error) {
      // EVERY attempt is in the ledger — the failed one with its class, so a
      // failover's true cost is visible (AC 3). A failover that hid the losing
      // attempt would hide a doubled spend, which is exactly what the
      // no-ceiling policy cannot tolerate. The class, never the provider's own
      // words, which can carry a credential back inside an error string.
      const errorClass: string =
        error instanceof ProviderError ? error.errorClass : "provider_error";
      await recordModelUsage({
        purpose: context.purpose,
        providerId: provider.id,
        providerKey: provider.providerKey,
        actionKey: context.actionKey ?? null,
        actorId: context.actorId,
        actorKind: context.actorKind,
        targetType: context.targetType ?? null,
        targetId: context.targetId ?? null,
        outcome: "FAILED",
        errorClass,
        // An answer that was charged for and could not be used is still spend.
        ...(error instanceof ProviderError && error.usage
          ? { usage: error.usage, pricePerMillionMinor: provider.pricePerMillionMinor }
          : {}),
        ...(context.organizationId ? { organizationId: context.organizationId } : {}),
      });
      await recordProviderFailure({ id: provider.id, key: provider.key }, errorClass);
      lastError = error;

      // D61.3: only a class that means THIS PROVIDER IS UNAVAILABLE tries the
      // next one. A refusal — rate limit, refused content, bad credential — is
      // the answer, and handing it to a second provider pays twice for it.
      if (!AUTOMATION_UNAVAILABLE_CLASSES.has(errorClass as ProviderErrorClass)) {
        throw error;
      }
    }
  }

  if (attempted === 0) {
    // Every provider's breaker is open: the whole invocation was declined
    // without spending, and the ledger records the decline as it records
    // every other one.
    await recordRefusal(context, "none", "breaker_open");
    throw new ProviderError("transient", "all providers for this purpose are cooling down");
  }

  // Every available provider was tried and the last failure was an
  // availability one. The error is the same shape a single-provider failure
  // always had (AC 6) — a caller's handling does not change because a
  // fallback exists.
  throw lastError;
}
