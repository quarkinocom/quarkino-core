import { paginationMetaProperties } from "../common.schemas.js";
import { ascendingListQueryProperties } from "../list.schemas.js";
import { POLICY_KINDS } from "../../services/media/upload-policy.js";
import { namedSchema } from "../named-schema.js";

/**
 * Request/response schemas for upload policies (M36 T36.1d).
 *
 * The BOUNDS are declared here as well as in `upload-policy.ts`, and the two
 * are not redundant. This one gives a caller a 400 with a field name before the
 * body is parsed into anything; that one is the boundary a row would still have
 * to pass if it arrived through a seed, a migration or a future presigned
 * confirm step. A schema is a courtesy; the validator is the rule.
 */

const KEY_PATTERN = "^[a-z][a-z0-9_]{0,60}$";
/** A whole number of bytes (D36.5) — never a float megabyte. */
const bytesSchema = { type: "integer", minimum: 0, maximum: 10_737_418_240 } as const;
const countSchema = { type: "integer", minimum: 0, maximum: 1000 } as const;

const mimeListSchema = {
  type: "array",
  maxItems: 200,
  uniqueItems: true,
  items: { type: "string", minLength: 1, maxLength: 255 },
} as const;

const extensionListSchema = {
  type: "array",
  maxItems: 200,
  uniqueItems: true,
  items: { type: "string", minLength: 1, maxLength: 17 },
} as const;

const kindListSchema = {
  type: "array",
  maxItems: POLICY_KINDS.length,
  uniqueItems: true,
  items: { type: "string", enum: [...POLICY_KINDS] },
} as const;

const kindMaxBytesSchema = {
  type: "object",
  additionalProperties: bytesSchema,
  propertyNames: { enum: [...POLICY_KINDS] },
} as const;

const renditionSetSchema = {
  type: "object",
  additionalProperties: namedSchema("RenditionSpec", {
    type: "object",
    additionalProperties: false,
    properties: {
      width: { type: "integer", minimum: 1, maximum: 8000 },
      height: { type: "integer", minimum: 1, maximum: 8000 },
      fit: {
        type: "string",
        enum: ["cover", "contain"],
        description:
          "How a width AND a height fill the box. `cover` (the default, and what a rendition with " +
          "a height has always done) fills it and crops the overflow around the asset's focal " +
          "point; `contain` fits the whole image inside it, aspect kept, nothing cropped or " +
          "padded, so one side may be shorter than the box. With no height the two are the same.",
      },
      format: {
        type: "string",
        enum: ["webp", "avif", "jpeg", "png"],
        description:
          "The encoding. `webp` is the default, and what every rendition was before this was " +
          "settable. Not allowed with `fromVideoAtSec`.",
      },
      quality: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        description:
          "How hard it is compressed; lower is lighter. Absent, the encoding's own: 75 for `webp`, " +
          "55 for `avif`, 82 for `jpeg`. Not allowed with `png`, which keeps every pixel, nor with " +
          "`fromVideoAtSec`.",
      },
      fromVideoAtSec: { type: "integer", minimum: 0, maximum: 3600 },
    },
  }),
} as const;

const writableProperties = {
  name: { type: "string", minLength: 1, maxLength: 200 },
  description: { type: ["string", "null"], maxLength: 2000 },
  minFiles: countSchema,
  maxFiles: countSchema,
  minBytes: bytesSchema,
  maxBytes: bytesSchema,
  kindMaxBytes: kindMaxBytesSchema,
  allowedMimeTypes: mimeListSchema,
  allowedExtensions: extensionListSchema,
  allowedKinds: kindListSchema,
  isPrivate: { type: "boolean" },
  /**
   * Which configured storage target this policy's objects go to (M60 T60.9).
   * Null is the default. The NAME is validated against the environment's
   * configured targets in `normalizeUploadPolicy` rather than by a pattern
   * here, because "is this a plausible name" is not the question — "does this
   * place exist" is.
   */
  storageTarget: { type: ["string", "null"], maxLength: 31 },
  renditionSet: renditionSetSchema,
} as const;

export const createUploadPolicyBodySchema = {
  type: "object",
  required: ["key", "name", "maxBytes"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: KEY_PATTERN, maxLength: 61 },
    ...writableProperties,
  },
} as const;

/**
 * `key` is absent, and its absence is the feature (AC5 of T36.1a).
 *
 * It is the address every field configuration points at. Renaming it would
 * silently re-point them all at nothing, and `additionalProperties: false`
 * turns an attempt into a 400 rather than a quiet no-op.
 */
export const updateUploadPolicyBodySchema = {
  type: "object",
  minProperties: 1,
  additionalProperties: false,
  properties: writableProperties,
} as const;

export const uploadPolicySchema = namedSchema("UploadPolicy", {
  type: "object",
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    displayTitle: { type: "string" },
    description: { type: ["string", "null"] },
    minFiles: { type: "integer" },
    maxFiles: { type: "integer" },
    minBytes: { type: "integer" },
    maxBytes: { type: "integer" },
    kindMaxBytes: { type: "object", additionalProperties: { type: "integer" } },
    allowedMimeTypes: { type: "array", items: { type: "string" } },
    allowedExtensions: { type: "array", items: { type: "string" } },
    allowedKinds: { type: "array", items: { type: "string" } },
    isPrivate: { type: "boolean" },
    storageTarget: { type: ["string", "null"] },
    isSystem: { type: "boolean" },
    renditionSet: renditionSetSchema,
    assetCount: {
      type: "integer",
      description:
        "How many files record this policy, in the whole instance. On the list and the single " +
        "read; a write's answer leaves it out, and so does an answer to an operator of one " +
        "organisation.",
    },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
} as const);

/** The single read: with how the last rebuild of its renditions stands (#349). */
export const uploadPolicyReadResponseSchema = {
  type: "object",
  properties: {
    policy: {
      ...uploadPolicySchema,
      properties: {
        ...uploadPolicySchema.properties,
        regeneration: {
          type: ["object", "null"],
          description:
            "The last rebuild of the policy's renditions, as the queue remembers it: a finished " +
            "one for a day, a failed one for seven. Null when it remembers none. Left out of an " +
            "answer to an operator of one organisation, and when the queue does not answer.",
          required: ["status", "requestedAt", "startedAt", "finishedAt", "counts"],
          properties: {
            status: { type: "string", enum: ["queued", "running", "done", "failed"] },
            requestedAt: { type: "string", format: "date-time" },
            startedAt: { type: ["string", "null"], format: "date-time" },
            finishedAt: { type: ["string", "null"], format: "date-time" },
            counts: {
              type: ["object", "null"],
              description:
                "Files rebuilt, files that already had what the policy declares, and files that " +
                "could not be rebuilt. Null until the rebuild is done.",
              required: ["processed", "skipped", "failed"],
              properties: {
                processed: { type: "integer" },
                skipped: { type: "integer" },
                failed: { type: "integer" },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const uploadPolicyResponseSchema = {
  type: "object",
  properties: { policy: uploadPolicySchema },
} as const;

export const uploadPolicyListResponseSchema = {
  type: "object",
  properties: {
    policies: { type: "array", items: uploadPolicySchema },
    ...paginationMetaProperties,
  },
} as const;

export const listUploadPoliciesQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...ascendingListQueryProperties },
} as const;

export const uploadPolicyIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/** What a queued regeneration answers with — an acknowledgement, not a result. */
export const regenerationAcceptedSchema = {
  type: "object",
  properties: { policyId: { type: "string" }, assetCount: { type: "integer" } },
} as const;

/**
 * What a caller describes when asking whether a file would be accepted
 * (M56 T56.3, #213).
 *
 * The three things a browser knows about a selected file before sending it.
 * Every one is validated rather than coerced: a negative or fractional size
 * would otherwise be compared against a ceiling and silently answer yes.
 */
export const simulateUploadBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["declaredMime", "originalName", "sizeBytes"],
  properties: {
    declaredMime: { type: "string", minLength: 3, maxLength: 255, pattern: "^[^/\\s]+/[^/\\s]+$" },
    originalName: { type: "string", minLength: 1, maxLength: 512 },
    // Bounded at the largest integer JSON carries exactly. The simulation
    // exists to be told a claimed size is TOO LARGE, so refusing to consider a
    // big number would make the largest files the ones it cannot answer about
    // — but every file that could exist is orders of magnitude below this, so
    // the bound costs nothing and a value above it is not a size, it is a
    // number that would lose precision on the way in.
    sizeBytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
} as const;

/** The answer, and what it could NOT decide. */
export const simulateUploadResponseSchema = {
  type: "object",
  required: ["accepted", "refusal", "checksNotEvaluated"],
  properties: {
    accepted: { type: "boolean" },
    refusal: {
      type: ["object", "null"],
      required: ["key", "message"],
      properties: { key: { type: "string" }, message: { type: "string" } },
    },
    // Never empty: a simulation runs on a description, so the byte checks
    // cannot run. An `accepted: true` that did not say so would be read as a
    // guarantee.
    checksNotEvaluated: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "message"],
        properties: { key: { type: "string" }, message: { type: "string" } },
      },
    },
  },
} as const;
