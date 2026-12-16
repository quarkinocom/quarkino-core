import { MAX_SAVED_SEARCH_NAME } from "../../services/content/saved-search.service.js";
import { OPEN_REASON, openResponse } from "../common.schemas.js";

/** A visitor's kept search (M66 T66.4, #433). */

export const savedSearchIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * 🔴 `filters` is an OBJECT, never a string.
 *
 * A stored query string is a stored parser — re-interpreted by whatever the
 * code does today, which is how a saved search silently starts meaning
 * something else. The keys are validated against the filter registry by the
 * service, at save and again at every run, so the schema's job here is only to
 * refuse the wrong SHAPE.
 */
export const savedSearchBodySchema = {
  type: "object",
  required: ["name", "typeKey", "filters"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: MAX_SAVED_SEARCH_NAME },
    typeKey: { type: "string", minLength: 1, maxLength: 64 },
    filters: openResponse(OPEN_REASON.filters),
  },
  additionalProperties: false,
} as const;

const savedSearchProperties = {
  id: { type: "string" },
  name: { type: "string" },
  typeKey: { type: "string" },
  filters: openResponse(OPEN_REASON.filters),
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
} as const;

export const savedSearchSchema = {
  type: "object",
  properties: { data: { type: "object", properties: savedSearchProperties } },
} as const;

/**
 * Bounded by `MAX_SAVED_SEARCHES_PER_USER`, so there is no page two.
 *
 * The limit is what makes this list finite rather than a cursor: a visitor who
 * has reached it is told so at the point of saving, which is more useful than
 * being offered another page of their own searches.
 */
export const savedSearchListSchema = {
  type: "object",
  required: ["data", "limit"],
  properties: {
    data: { type: "array", items: { type: "object", properties: savedSearchProperties } },
    limit: {
      type: "integer",
      description: "How many searches one visitor may keep.",
    },
  },
} as const;

/**
 * Running a saved search pages like any other listing.
 *
 * No filter contract of its own, and that is the design: the narrowing lives
 * INSIDE the saved search, validated against the content filter registry. A
 * second vocabulary here would be a way to modify a stored question at the
 * moment of running it, which is exactly what "re-authorised at execution"
 * must not become.
 */
export const savedSearchRunQuerySchema = {
  type: "object",
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;
