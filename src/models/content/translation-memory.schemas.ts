import { paginationMetaProperties, paginationQuerySchema } from "../common.schemas.js";

/**
 * The translation-memory read surface (M61 T61.1, #451).
 *
 * Two reads and no writes: units enter the memory only through an approval —
 * a human edit of a machine field, or (T61.7) a review — never through an
 * endpoint that pastes one in. An import surface would be a way to approve a
 * thousand translations nobody read.
 */

export const memoryUnitSchema = {
  type: "object",
  required: [
    "id",
    "sourceLocale",
    "targetLocale",
    "context",
    "sourceText",
    "targetText",
    "approvedVia",
    "updatedAt",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    sourceLocale: { type: "string" },
    targetLocale: { type: "string" },
    context: {
      type: "string",
      description:
        "`<contentType.key>:<root field key>` — the field kind this unit translates. The same " +
        "source word can translate differently in different kinds of field, which is why the " +
        "memory never matches across contexts.",
    },
    sourceText: { type: "string" },
    targetText: { type: "string" },
    approvedVia: {
      type: "string",
      description: "How this unit was approved — `human_edit` today, `review` with T61.7.",
    },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const memoryListQuerySchema = paginationQuerySchema;

export const memoryListResponseSchema = {
  type: "object",
  required: ["units", "total", "page", "pageSize"],
  additionalProperties: false,
  properties: {
    units: { type: "array", items: memoryUnitSchema },
    ...paginationMetaProperties,
  },
} as const;

export const memorySavingsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    days: {
      type: "integer",
      minimum: 1,
      maximum: 365,
      default: 30,
      description: "The window, ending now.",
    },
  },
} as const;

export const memorySavingsResponseSchema = {
  type: "object",
  required: ["windowDays", "serves", "unitsServed", "avoidedByCurrency"],
  additionalProperties: false,
  properties: {
    windowDays: { type: "integer" },
    serves: {
      type: "integer",
      description: "How many sisters had at least one field served from memory in the window.",
    },
    unitsServed: {
      type: "integer",
      description: "Source characters served from memory instead of bought.",
    },
    avoidedByCurrency: {
      type: "array",
      description:
        "What those serves would have cost, per currency, frozen at each serve's own moment — " +
        "summed from the ledger's MEMORY_HIT rows, never recomputed at today's price.",
      items: {
        type: "object",
        required: ["currencyCode", "avoidedCostMinor"],
        additionalProperties: false,
        properties: {
          currencyCode: { type: "string" },
          avoidedCostMinor: { type: "integer" },
        },
      },
    },
  },
} as const;
