import { isPolicyRefusal, safeFetch, type SafeFetchResult } from "../../../lib/http/safe-fetch.js";
import {
  ProviderError,
  type ProviderContext,
  type ProviderErrorClass,
  type TranslateBatchInput,
  type TranslateBatchResult,
  type TranslationProvider,
} from "./types.js";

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

/** The vendor's HTTP status, classified. Its MESSAGE is never read. */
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

function numberSetting(settings: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = settings[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export const httpJsonTranslationProvider: TranslationProvider = {
  key: "http_json",
  label: "HTTP JSON translation endpoint",
  credentialFields: ["apiKey"],

  async translate(
    input: TranslateBatchInput,
    context: ProviderContext,
  ): Promise<TranslateBatchResult> {
    const endpoint = stringSetting(context.settings, "endpoint");
    if (!endpoint) {
      // A misconfiguration, classified rather than thrown as a bare Error: it
      // must reach the job's per-field failure record like any other refusal.
      throw new ProviderError("invalid_request", "translation endpoint is not configured");
    }
    const apiKey = context.credentials.apiKey;
    if (!apiKey) {
      throw new ProviderError("unauthorised", "translation credential is not configured");
    }

    const timeoutMs = numberSetting(context.settings, "timeoutMs") ?? DEFAULT_TIMEOUT_MS;

    /**
     * 🔒 Through the outbound boundary (#757).
     *
     * `endpoint` is operator-supplied, so without this an automation could be
     * pointed at the cloud metadata service and would fetch it from inside the
     * network perimeter. There is **no opt-out here** — unlike the revalidation
     * webhook, an automation endpoint on a private network is not a supported
     * deployment, so the boundary is unconditional.
     *
     * `readBody` is opted into deliberately: this caller genuinely needs the
     * vendor's answer, and the response is bounded by `MAX_RESPONSE_BYTES` and
     * truncated rather than streamed.
     */
    let response: SafeFetchResult;
    try {
      response = await safeFetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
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
          `translation endpoint refused by policy (${cause.reason})`,
          cause,
        );
      }
      // A refused connection, a DNS failure or a timeout. Transient by
      // definition, and the cause is kept off the message.
      throw new ProviderError("transient", "translation endpoint did not answer", cause);
    }

    if (response.status < 200 || response.status >= 300) {
      throw new ProviderError(classify(response.status), `translation endpoint refused the batch`);
    }

    let body: unknown;
    try {
      body = JSON.parse(response.body ?? "");
    } catch (cause) {
      throw new ProviderError(
        "provider_error",
        "translation endpoint returned no usable JSON",
        cause,
      );
    }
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
