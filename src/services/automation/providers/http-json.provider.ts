import { httpJsonSettingFields, stringSetting } from "./setting-fields.js";
import {
  type ProviderContext,
  type TranslateBatchInput,
  type TranslateBatchResult,
  type TranslationProvider,
} from "./types.js";
import { postForJson } from "./vendor-http.js";

/**
 * A translation vendor reached over HTTP with a documented JSON contract
 * (M45 T45.2a).
 *
 * Most translation vendors are one POST with an API key, differing only in the
 * field names. Rather than a class per vendor, this adapter declares the
 * contract it speaks and an instance points it at an endpoint — which is what
 * makes D45.4's open item ("the domestic provider's details arrive later")
 * land as a configuration row rather than as a milestone.
 *
 * ## The request
 *
 * ```
 * POST <endpoint>
 * Authorization: Bearer <credentials.apiKey>
 * { "sourceLocale": "en", "targetLocale": "fa", "model": "<settings.model>",
 *   "guidance": "…", "items": [{ "key": "title", "text": "…", "format": "text" }] }
 * ```
 *
 * ## The response
 *
 * ```
 * { "items": [{ "key": "title", "text": "…" } | { "key": "title", "error": "…" }],
 *   "usage": { "units": 128, "unitKind": "characters" } }
 * ```
 *
 * A vendor that does not speak this speaks it through six lines of adapter in
 * front of it, which is a smaller thing to own than a second provider class.
 */

const DEFAULT_TIMEOUT_MS = 20_000;

export const httpJsonTranslationProvider: TranslationProvider = {
  key: "http_json",
  label: "HTTP JSON translation endpoint",
  labelKey: "automation.adapter.http_json",
  credentialFields: ["apiKey"],
  settingFields: httpJsonSettingFields(DEFAULT_TIMEOUT_MS),

  async translate(
    input: TranslateBatchInput,
    context: ProviderContext,
  ): Promise<TranslateBatchResult> {
    const body = await postForJson({
      what: "translation",
      url: stringSetting(context.settings, "endpoint"),
      context,
      defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      payload: {
        sourceLocale: input.sourceLocale,
        targetLocale: input.targetLocale,
        ...(stringSetting(context.settings, "model")
          ? { model: stringSetting(context.settings, "model") }
          : {}),
        ...(input.guidance ? { guidance: input.guidance } : {}),
        items: input.items.map((item) => ({
          key: item.key,
          text: item.text,
          format: item.format,
        })),
      },
    });
    return readBody(body, input);
  },
};

/**
 * Read the vendor's answer, keeping only what the contract declares.
 *
 * An item the vendor did not answer is a per-item failure rather than a missing
 * key: a translation job that quietly wrote nothing for a field would be the
 * silent-loss failure this milestone keeps refusing, one layer out.
 */
function readBody(body: unknown, input: TranslateBatchInput): TranslateBatchResult {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const answered = new Map<string, { text: string | null; errorClass?: string }>();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.key !== "string") continue;
    answered.set(item.key, {
      text: typeof item.text === "string" ? item.text : null,
      ...(typeof item.text === "string" ? {} : { errorClass: "provider_error" }),
    });
  }

  const usageRecord =
    record.usage && typeof record.usage === "object"
      ? (record.usage as Record<string, unknown>)
      : {};
  const units =
    typeof usageRecord.units === "number" && Number.isFinite(usageRecord.units)
      ? Math.max(0, Math.round(usageRecord.units))
      : // A vendor that does not report usage is billed on what we SENT, which
        // under-counts rather than over-counts and is at least a real figure.
        input.items.reduce((sum, item) => sum + item.text.length, 0);

  return {
    items: input.items.map((item) => {
      const found = answered.get(item.key);
      if (!found) return { key: item.key, text: null, errorClass: "provider_error" };
      return found.errorClass
        ? { key: item.key, text: found.text, errorClass: found.errorClass }
        : { key: item.key, text: found.text };
    }),
    usage: {
      units,
      unitKind: usageRecord.unitKind === "tokens" ? "tokens" : "characters",
    },
  };
}
