import { isPolicyRefusal, safeFetch, type SafeFetchResult } from "../../../lib/http/safe-fetch.js";
import {
  ProviderError,
  type GenerateInput,
  type GenerateResult,
  type GenerationProvider,
  type ProviderContext,
  type ProviderErrorClass,
} from "./types.js";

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

function classify(status: number): ProviderErrorClass {
  if (status === 401 || status === 403) return "unauthorised";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 422) return "invalid_request";
  if (status >= 500) return "transient";
  return "provider_error";
}

function stringSetting(settings: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = settings[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export const httpJsonGenerationProvider: GenerationProvider = {
  key: "http_json",
  label: "HTTP JSON generation endpoint",
  credentialFields: ["apiKey"],

  async generate(input: GenerateInput, context: ProviderContext): Promise<GenerateResult> {
    const endpoint = stringSetting(context.settings, "endpoint");
    if (!endpoint) {
      throw new ProviderError("invalid_request", "generation endpoint is not configured");
    }
    const apiKey = context.credentials.apiKey;
    if (!apiKey) {
      throw new ProviderError("unauthorised", "generation credential is not configured");
    }
    const timeoutRaw = context.settings.timeoutMs;
    const timeoutMs =
      typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw)
        ? timeoutRaw
        : DEFAULT_TIMEOUT_MS;

    let response: SafeFetchResult;
    try {
      response = await safeFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          action: input.actionKey,
          instructions: input.instructions,
          locale: input.locale,
          maxSuggestions: input.maxSuggestions,
          input: input.input,
          ...(stringSetting(context.settings, "model")
            ? { model: stringSetting(context.settings, "model") }
            : {}),
        }),
        timeoutMs,
        readBody: true,
      });
    } catch (cause) {
      if (isPolicyRefusal(cause)) {
        // 🔴 `isPolicyRefusal`, not `instanceof OutboundRefusedError`. The
        // boundary raises the same type for "I will not go there" and "it did
        // not answer", and only the first is permanent: retrying a policy
        // refusal is waste, while a vendor that timed out is the ordinary
        // transient failure the line below already handles. Conflating them
        // would tell an operator their endpoint was refused when it was merely
        // down — and stop the job retrying.
        throw new ProviderError(
          "invalid_request",
          `generation endpoint refused by policy (${cause.reason})`,
          cause,
        );
      }
      throw new ProviderError("transient", "generation endpoint did not answer", cause);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderError(classify(response.status), "generation endpoint refused the request");
    }

    let body: unknown;
    try {
      body = JSON.parse(response.body ?? "");
    } catch (cause) {
      throw new ProviderError(
        "provider_error",
        "generation endpoint returned no usable JSON",
        cause,
      );
    }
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
