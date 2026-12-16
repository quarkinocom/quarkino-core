import { isPolicyRefusal, safeFetch, type SafeFetchResult } from "../../../lib/http/safe-fetch.js";
import {
  ProviderError,
  type DescribeImageInput,
  type DescribeImageResult,
  type ProviderContext,
  type ProviderErrorClass,
  type VisionProvider,
} from "./types.js";

/**
 * A vision vendor reached over HTTP with a documented JSON contract
 * (M61 T61.8) — the translation and generation adapters' sibling, configured
 * the same way.
 *
 * ```
 * POST <endpoint>
 * Authorization: Bearer <credentials.apiKey>
 * { "image": "<base64>", "mimeType": "image/webp", "locale": "en",
 *   "instructions": "…" }
 * → { "altText": "A wool coat on a rail", "usage": { "units": 1, "unitKind": "images" } }
 * ```
 *
 * An EMPTY `altText` is a valid answer, not a failure (AC 8): a decorative
 * image's correct description is none, and a contract that could not express
 * that would force the vendor to invent one. What IS a failure is a response
 * with no `altText` string at all.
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

export const httpJsonVisionProvider: VisionProvider = {
  key: "http_json",
  label: "HTTP JSON vision endpoint",
  credentialFields: ["apiKey"],

  async describeImage(
    input: DescribeImageInput,
    context: ProviderContext,
  ): Promise<DescribeImageResult> {
    const endpoint = stringSetting(context.settings, "endpoint");
    if (!endpoint) {
      throw new ProviderError("invalid_request", "vision endpoint is not configured");
    }
    const apiKey = context.credentials.apiKey;
    if (!apiKey) {
      throw new ProviderError("unauthorised", "vision credential is not configured");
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
          image: input.imageBase64,
          mimeType: input.mimeType,
          locale: input.locale,
          instructions: input.instructions,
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
          `vision endpoint refused by policy (${cause.reason})`,
          cause,
        );
      }
      throw new ProviderError("transient", "vision endpoint did not answer", cause);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderError(classify(response.status), "vision endpoint refused the request");
    }

    let body: unknown;
    try {
      body = JSON.parse(response.body ?? "");
    } catch (cause) {
      throw new ProviderError("provider_error", "vision endpoint returned no usable JSON", cause);
    }
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    if (typeof record.altText !== "string") {
      throw new ProviderError("provider_error", "vision endpoint returned no altText string");
    }
    const usage =
      record.usage && typeof record.usage === "object"
        ? (record.usage as Record<string, unknown>)
        : {};
    return {
      altText: record.altText,
      usage: {
        // Billed per image (AC 4): the vendor may report its own figure (a
        // multi-frame charge, say), and one image is the floor when it does not.
        units:
          typeof usage.units === "number" && Number.isFinite(usage.units) && usage.units > 0
            ? Math.round(usage.units)
            : 1,
        unitKind: "images",
      },
    };
  },
};
