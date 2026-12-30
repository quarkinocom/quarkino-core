import { httpJsonSettingFields, stringSetting } from "./setting-fields.js";
import {
  type GenerateInput,
  type GenerateResult,
  type GenerationProvider,
  type ProviderContext,
} from "./types.js";
import { postForJson } from "./vendor-http.js";

/**
 * A generation vendor reached over HTTP with a documented JSON contract
 * (M45 T45.3a) — the translation adapter's twin, and configured the same way.
 *
 * ```
 * POST <endpoint>
 * Authorization: Bearer <credentials.apiKey>
 * { "action": "draft_description", "instructions": "…", "locale": "en",
 *   "maxSuggestions": 3, "input": { "title": "…", "material": "…" } }
 * → { "suggestions": ["…"], "usage": { "units": 812, "unitKind": "tokens" } }
 * ```
 *
 * Note what is NOT in the request: no entry id, no free-form prompt from a
 * caller, and nothing the action did not declare. The payload is built by
 * `assist/input.ts` and this adapter only posts it.
 */

const DEFAULT_TIMEOUT_MS = 30_000;

export const httpJsonGenerationProvider: GenerationProvider = {
  key: "http_json",
  label: "HTTP JSON generation endpoint",
  labelKey: "automation.adapter.http_json",
  credentialFields: ["apiKey"],
  settingFields: httpJsonSettingFields(DEFAULT_TIMEOUT_MS),

  async generate(input: GenerateInput, context: ProviderContext): Promise<GenerateResult> {
    const body = await postForJson({
      what: "generation",
      url: stringSetting(context.settings, "endpoint"),
      context,
      defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      payload: {
        action: input.actionKey,
        instructions: input.instructions,
        locale: input.locale,
        maxSuggestions: input.maxSuggestions,
        input: input.input,
        ...(stringSetting(context.settings, "model")
          ? { model: stringSetting(context.settings, "model") }
          : {}),
      },
    });
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const suggestions = Array.isArray(record.suggestions)
      ? record.suggestions.filter((item): item is string => typeof item === "string")
      : [];
    const usage =
      record.usage && typeof record.usage === "object"
        ? (record.usage as Record<string, unknown>)
        : {};
    return {
      suggestions: suggestions.slice(0, input.maxSuggestions),
      usage: {
        units:
          typeof usage.units === "number" && Number.isFinite(usage.units)
            ? Math.max(0, Math.round(usage.units))
            : Object.values(input.input).reduce((sum, value) => sum + value.length, 0),
        unitKind: usage.unitKind === "characters" ? "characters" : "tokens",
      },
    };
  },
};
