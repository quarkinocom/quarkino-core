import { randomUUID } from "node:crypto";
import { OutboundRefusedError } from "../../lib/http/safe-fetch.js";
import { logger } from "../../lib/logger.js";
import { findAutomationProviderById } from "../../repositories/automation/automation.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { getEnabledLocales } from "../i18n/locale-settings.js";
import { toResolved, type ResolvedProvider } from "./provider-config.service.js";
import {
  getGenerationProvider,
  getTranslationProvider,
  getVisionProvider,
} from "./providers/index.js";
import { missingSettings, numberSetting, settingProblems } from "./providers/setting-fields.js";
import { ProviderError, type ProviderContext, type ProviderUsage } from "./providers/types.js";
import { automationIsEnabled } from "./start-guard.js";
import { checkRateLimits, recordModelUsage, type ProviderPurpose } from "./usage.service.js";

/**
 * Trying a model vendor's account (#367): the twin of a notification channel's
 * `verify`, for an address, a key and a model name that nothing else proves
 * until an editor's translation fails.
 *
 * ## It asks the adapter's own question
 *
 * The smallest input of the row's purpose, through the same method a job calls:
 * one word to translate, one word to write, one small picture to describe. So
 * it works for every adapter, a module's included, and it proves what a call to
 * a "who am I" address would not: that THIS model answers THIS kind of question
 * in a form the adapter can read. A model that cannot see pictures fails here.
 *
 * ## It is not `invokeProvider`
 *
 * That runs the purpose's route: enabled rows only, falling over to the next.
 * This is one row, on or off, and its result says nothing about the vendor's
 * availability: an operator trying three wrong keys must not put a working
 * vendor on cooldown, nor one good try take a failing one off it. The controls
 * that are about money hold all the same: the kill switch, the hourly
 * allowance and the ledger.
 */

export const VERIFY_BLOCKS = [
  "no_provider",
  "credentials_missing",
  "settings_missing",
  "feature_off",
  "rate_limited",
] as const;
export type VerifyBlock = (typeof VERIFY_BLOCKS)[number];

/** The channel's five, and three that a metered model has of its own. */
export const VERIFY_REASONS = [
  "auth",
  "connection",
  "timeout",
  "refused",
  "rate_limited",
  "unavailable",
  "unusable_answer",
  "unknown",
] as const;
export type VerifyReason = (typeof VERIFY_REASONS)[number];

export interface ProviderVerifyResult {
  ok: boolean;
  /** Whether this try was charged for, as far as the vendor said. */
  billed: boolean;
  /** What stopped it before the vendor was called; null when it was called. */
  blockedBy: VerifyBlock | null;
  /** What went wrong at the vendor; null when nothing did, or it was not called. */
  reason: VerifyReason | null;
  /** A message KEY, resolved by the controller. Never the vendor's words. */
  error: string | null;
  correlationId: string | null;
}

/** A person is waiting, and so is their proxy: a minute-long job's patience is not theirs. */
const VERIFY_TIMEOUT_MS = 30_000;

/** 32 by 32 pixels of one red: a picture some models refuse to look at is a smaller one. */
const TEST_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mM4oKBAU8QwasGoBaMWjFowasGoBaMW" +
  "jFowasGoBaMWDBULAPgNAD2ECd5fAAAAAElFTkSuQmCC";

const TEST_INSTRUCTIONS = "This is a test of the connection.";

/** The smallest question of a purpose. `answered` is whether the reply held anything to use. */
async function ask(
  purpose: ProviderPurpose,
  key: string,
  context: ProviderContext,
): Promise<{ answered: boolean; usage: ProviderUsage }> {
  switch (purpose) {
    case "translation": {
      // Into a language this instance uses: a vendor may serve only some.
      const target = (await getEnabledLocales()).find((locale) => !locale.startsWith("en"));
      const { items, usage } = await getTranslationProvider(key)!.translate(
        {
          sourceLocale: "en",
          targetLocale: target ?? "fr",
          items: [{ key: "test", text: "Hello", format: "text" }],
        },
        context,
      );
      return { answered: typeof items[0]?.text === "string", usage };
    }
    case "assist": {
      const { suggestions, usage } = await getGenerationProvider(key)!.generate(
        {
          actionKey: "connection_test",
          instructions: `${TEST_INSTRUCTIONS} Write the word OK.`,
          input: { word: "OK" },
          locale: "en",
          maxSuggestions: 1,
        },
        context,
      );
      return { answered: suggestions.length > 0, usage };
    }
    case "vision": {
      const { usage } = await getVisionProvider(key)!.describeImage(
        {
          imageBase64: TEST_IMAGE,
          mimeType: "image/png",
          locale: "en",
          instructions: `${TEST_INSTRUCTIONS} Name the colour of the image in one word.`,
        },
        context,
      );
      // An empty description is an answer, as it is for a decorative image.
      return { answered: true, usage };
    }
  }
}

function reasonOf(error: unknown): VerifyReason {
  if (!(error instanceof ProviderError)) return "unknown";
  switch (error.errorClass) {
    case "unauthorised":
      return "auth";
    case "rate_limited":
      return "rate_limited";
    case "invalid_request":
    case "unsupported_locale":
      return "refused";
    case "provider_error":
      return "unusable_answer";
    case "transient":
      if (!(error.cause instanceof OutboundRefusedError)) return "unavailable";
      return error.cause.reason === "outbound.timeout" ? "timeout" : "connection";
  }
}

const blocked = (by: VerifyBlock): ProviderVerifyResult => ({
  ok: false,
  billed: false,
  blockedBy: by,
  reason: null,
  error: `automation.verify_blocked_${by}`,
  correlationId: null,
});

/** What the row itself lacks, before anything is asked of anybody. */
function incomplete({ adapter, context }: ResolvedProvider): VerifyBlock | null {
  // The DECRYPTED credentials: one this instance can no longer read is missing.
  if (adapter.credentialFields.some((field) => !context.credentials[field])) {
    return "credentials_missing";
  }
  const fields = adapter.settingFields ?? [];
  const unfit =
    missingSettings(fields, context.settings).length > 0 ||
    Object.keys(settingProblems(fields, context.settings)).length > 0;
  return unfit ? "settings_missing" : null;
}

export async function verifyProviderForAdmin(
  id: string,
  actorId: string,
): Promise<{ key: string; result: ProviderVerifyResult }> {
  const row = await findAutomationProviderById(id);
  if (!row) throw new NotFoundError({ messageKey: "automation.provider_not_found" });
  return { key: row.key, result: await verify(row, actorId) };
}

async function verify(
  row: NonNullable<Awaited<ReturnType<typeof findAutomationProviderById>>>,
  actorId: string,
): Promise<ProviderVerifyResult> {
  const purpose = row.purpose as ProviderPurpose;
  const provider = toResolved(row, purpose);
  if (!provider) return blocked("no_provider");
  const lacking = incomplete(provider);
  if (lacking) return blocked(lacking);

  // No action key: the quality figures are per action, and nobody was offered
  // this answer. The target says what the money was for.
  const record = {
    purpose,
    providerId: provider.id,
    providerKey: provider.providerKey,
    actorId,
    actorKind: "ADMIN",
    targetType: "automation_provider",
    targetId: provider.id,
    pricePerMillionMinor: provider.pricePerMillionMinor,
  };

  if (!(await automationIsEnabled())) {
    await recordModelUsage({ ...record, outcome: "REFUSED", errorClass: "feature_disabled" });
    return blocked("feature_off");
  }
  const metered = provider.adapter.metered !== false;
  if (metered) {
    const allowance = await checkRateLimits(actorId);
    if (!allowance.allowed) {
      const errorClass = `rate_limited_${allowance.reason}`;
      await recordModelUsage({ ...record, outcome: "REFUSED", errorClass });
      return blocked("rate_limited");
    }
  }

  const { credentials, settings } = provider.context;
  const patience = numberSetting(settings, "timeoutMs") ?? VERIFY_TIMEOUT_MS;
  const context = {
    credentials,
    settings: { ...settings, timeoutMs: Math.min(patience, VERIFY_TIMEOUT_MS) },
  };
  try {
    const { answered, usage } = await ask(purpose, provider.providerKey, context);
    if (!answered) {
      throw new ProviderError("provider_error", "the answer held nothing", undefined, usage);
    }
    if (metered) await recordModelUsage({ ...record, usage, outcome: "OK" });
    return {
      ok: true,
      billed: metered,
      blockedBy: null,
      reason: null,
      error: null,
      correlationId: null,
    };
  } catch (error) {
    const errorClass = error instanceof ProviderError ? error.errorClass : "provider_error";
    const usage = error instanceof ProviderError ? error.usage : undefined;
    if (metered) {
      await recordModelUsage({
        ...record,
        outcome: "FAILED",
        errorClass,
        ...(usage ? { usage } : {}),
      });
    }
    const reason = reasonOf(error);
    const correlationId = randomUUID();
    // 🔒 Its class and its name, not the error: a module's adapter may throw
    // whatever its vendor said, and that can carry a key back.
    logger.warn(
      {
        correlationId,
        reason,
        errorClass,
        errorName: error instanceof Error ? error.name : typeof error,
        providerId: provider.id,
        providerKey: provider.providerKey,
      },
      "a model vendor's account did not pass its test",
    );
    return {
      ok: false,
      billed: metered && usage !== undefined,
      blockedBy: null,
      reason,
      error: `automation.verify_failed_${reason}`,
      correlationId,
    };
  }
}
