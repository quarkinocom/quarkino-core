import { cursorPageSchema, cursorQueryProperties } from "../../../../src/utils/cursor.js";

/**
 * The JSON Schemas of the module's routes.
 *
 * Every body, query and params object is closed (`additionalProperties:
 * false`) and every string and number is bounded: the gate refuses a route
 * that accepts an input with no limit. A response lists what it answers, and
 * anything not listed is not sent.
 */

const lookupProperties = {
  id: { type: "string" },
  query: { type: "string" },
  status: { type: "string", enum: ["PENDING", "DONE", "FAILED", "STOPPED"] },
  priceMinor: { type: "integer" },
  currencyCode: { type: "string" },
  answer: { type: ["string", "null"] },
  costMinor: { type: ["integer", "null"] },
  stream: {
    type: ["object", "null"],
    required: ["topic"],
    additionalProperties: false,
    properties: { topic: { type: "string" } },
  },
  createdAt: { type: "string", format: "date-time" },
  completedAt: { type: ["string", "null"], format: "date-time" },
} as const;

const lookup = {
  type: "object",
  required: ["id", "query", "status", "priceMinor", "currencyCode", "createdAt"],
  additionalProperties: false,
  properties: lookupProperties,
} as const;

export const priceResponseSchema = {
  type: "object",
  required: ["priceMinor", "currencyCode"],
  additionalProperties: false,
  properties: { priceMinor: { type: "integer" }, currencyCode: { type: "string" } },
} as const;

export const runLookupBodySchema = {
  type: "object",
  required: ["query"],
  additionalProperties: false,
  properties: { query: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

export const lookupResponseSchema = {
  type: "object",
  required: ["lookup"],
  additionalProperties: false,
  properties: { lookup },
} as const;

/** What starting a streamed lookup answers: the row, and where its answer is read. */
export const streamedLookupResponseSchema = {
  type: "object",
  required: ["lookup", "stream"],
  additionalProperties: false,
  properties: {
    lookup,
    stream: {
      type: "object",
      required: ["topic", "cursor"],
      additionalProperties: false,
      properties: { topic: { type: "string" }, cursor: { type: "string" } },
    },
  },
} as const;

export const lookupParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const lookupListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...cursorQueryProperties },
} as const;

export const myLookupsResponseSchema = cursorPageSchema(lookup);

export const allLookupsResponseSchema = cursorPageSchema({
  type: "object",
  required: [...lookup.required, "userId"],
  additionalProperties: false,
  properties: { ...lookupProperties, userId: { type: "string" } },
} as const);
