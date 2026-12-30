import { httpJsonSettingFields, stringSetting } from "./setting-fields.js";
import {
  ProviderError,
  type DescribeImageInput,
  type DescribeImageResult,
  type ProviderContext,
  type VisionProvider,
} from "./types.js";
import { postForJson } from "./vendor-http.js";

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

export const httpJsonVisionProvider: VisionProvider = {
  key: "http_json",
  label: "HTTP JSON vision endpoint",
  labelKey: "automation.adapter.http_json",
  credentialFields: ["apiKey"],
  settingFields: httpJsonSettingFields(DEFAULT_TIMEOUT_MS),

  async describeImage(
    input: DescribeImageInput,
    context: ProviderContext,
  ): Promise<DescribeImageResult> {
    const body = await postForJson({
      what: "vision",
      url: stringSetting(context.settings, "endpoint"),
      context,
      defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      payload: {
        image: input.imageBase64,
        mimeType: input.mimeType,
        locale: input.locale,
        instructions: input.instructions,
        ...(stringSetting(context.settings, "model")
          ? { model: stringSetting(context.settings, "model") }
          : {}),
      },
    });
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
