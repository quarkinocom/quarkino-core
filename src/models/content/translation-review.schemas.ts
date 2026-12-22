import { expectedVersionSchema, paginationQuerySchema } from "../common.schemas.js";

/**
 * The translation-review surface (M61 T61.7, #453).
 *
 * Reads and two verbs, no bodies of consequence: the reviewer's EDIT goes
 * through the ordinary entry update (validated exactly as typing is), and the
 * approve/reject carry no payload at all — the verdict is DERIVED server-side
 * from what survived, never claimed by the client (T61.4's rule, upheld).
 */

export const reviewQueueQuerySchema = paginationQuerySchema;

export const reviewQueueResponseSchema = {
  type: "object",
  required: ["entries", "total", "page", "pageSize"],
  additionalProperties: false,
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        required: [
          "id",
          "title",
          "locale",
          "machineFields",
          "providerKeys",
          "updatedAt",
          "rejectedAt",
          "rejectionReason",
        ],
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          locale: { type: "string" },
          machineFields: { type: "integer" },
          providerKeys: { type: "array", items: { type: "string" } },
          updatedAt: { type: "string" },
          rejectedAt: {
            type: ["string", "null"],
            description: "When a reviewer refused this draft; null while nobody has (F-336).",
          },
          rejectionReason: { type: ["string", "null"] },
        },
      },
    },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const reviewDetailResponseSchema = {
  type: "object",
  required: [
    "entryId",
    "locale",
    "title",
    "status",
    "version",
    "rejectedAt",
    "rejectionReason",
    "fields",
  ],
  additionalProperties: false,
  properties: {
    entryId: { type: "string" },
    locale: { type: "string" },
    title: { type: "string" },
    status: { type: "string" },
    version: {
      type: "string",
      format: "date-time",
      description: "The draft as read. Send it back with the approval (F-335).",
    },
    rejectedAt: { type: ["string", "null"] },
    rejectionReason: { type: ["string", "null"] },
    fields: {
      type: "array",
      items: {
        type: "object",
        required: [
          "fieldPath",
          "sourceLocale",
          "sourceText",
          "machineText",
          "providerKey",
          "sourceChanged",
        ],
        additionalProperties: false,
        properties: {
          fieldPath: { type: "string" },
          sourceLocale: { type: "string" },
          sourceText: { type: ["string", "null"] },
          machineText: { type: ["string", "null"] },
          providerKey: { type: "string" },
          sourceChanged: {
            type: "boolean",
            description: "The source moved since this field was made (T45.2e staleness).",
          },
        },
      },
    },
  },
} as const;

export const reviewApproveResponseSchema = {
  type: "object",
  required: ["approved", "learned"],
  additionalProperties: false,
  properties: {
    approved: { type: "integer", description: "Machine fields released by this approval." },
    learned: {
      type: "integer",
      description: "Units taught to the translation memory (approvedVia `review`).",
    },
  },
} as const;

export const reviewRejectResponseSchema = {
  type: "object",
  required: ["rejected"],
  additionalProperties: false,
  properties: {
    rejected: { type: "integer" },
  },
} as const;

/** The approval's optional body: the version of the draft the reviewer read (F-335). */
export const reviewApproveBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { version: expectedVersionSchema },
} as const;

/** The rejection's optional body: why (F-336). */
export const reviewRejectBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reason: { type: "string", maxLength: 500, description: "Why the machine text was refused." },
  },
} as const;
