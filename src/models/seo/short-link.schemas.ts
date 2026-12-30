import { actorSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the admin short-link API (M47 T47.2a). */

export const shortLinkResponseSchema = namedSchema("ShortLink", {
  type: "object",
  required: ["id", "key", "targetType", "enabled", "clickCount", "isManual"],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    targetType: { type: "string", enum: ["URL", "ENTRY"] },
    targetUrl: { type: ["string", "null"] },
    targetEntryId: { type: ["string", "null"], maxLength: 64 },
    isManual: { type: "boolean" },
    expiresAt: { type: ["string", "null"], format: "date-time" },
    enabled: { type: "boolean" },
    clickCount: { type: "integer" },
    note: { type: ["string", "null"] },
    createdById: { type: ["string", "null"] },
    /** Who made it (#545). Null when a content type minted it automatically. */
    actor: actorSchema,
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * What the short-link list can be sorted and bounded by.
 *
 * `clickCount` is the column an operator actually sorts by — a campaign link
 * nobody followed is the thing worth seeing.
 */
export const shortLinkListContract = defineListContract({
  model: "ShortLink",
  sortable: {
    key: "key",
    clickCount: "clickCount",
    createdAt: "createdAt",
    expiresAt: "expiresAt",
  },
  defaultSort: ["-createdAt"],
  dateRanges: ["createdAt", "expiresAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const shortLinkListQuerySchema = {
  type: "object",
  properties: {
    ...shortLinkListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    enabled: { type: "boolean" },
    search: { type: "string", maxLength: 64 },
  },
  additionalProperties: false,
} as const;

export const shortLinkListResponseSchema = {
  type: "object",
  required: ["shortLinks", "total", "page", "pageSize"],
  properties: {
    shortLinks: { type: "array", items: shortLinkResponseSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const createShortLinkBodySchema = {
  type: "object",
  properties: {
    /**
     * Omit to have one generated at the right length for the target. An
     * operator-chosen key is only accepted for a PUBLIC target — the entropy
     * rule must not be one form field away from being switched off.
     */
    key: { type: "string", minLength: 3, maxLength: 64 },
    targetType: { type: "string", enum: ["URL", "ENTRY"] },
    targetUrl: { type: ["string", "null"], maxLength: 2048 },
    targetEntryId: { type: ["string", "null"], maxLength: 64 },
    expiresAt: { type: ["string", "null"], format: "date-time" },
    enabled: { type: "boolean", default: true },
    note: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
} as const;

export const updateShortLinkBodySchema = {
  type: "object",
  properties: {
    targetType: { type: "string", enum: ["URL", "ENTRY"] },
    targetUrl: { type: ["string", "null"], maxLength: 2048 },
    targetEntryId: { type: ["string", "null"], maxLength: 64 },
    expiresAt: { type: ["string", "null"], format: "date-time" },
    enabled: { type: "boolean" },
    note: { type: ["string", "null"], maxLength: 1000 },
  },
  additionalProperties: false,
  minProperties: 1,
} as const;

export const shortLinkIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const shortLinkKeyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

/**
 * The click series (T47.2b AC5).
 *
 * Days and counts. There is deliberately nothing per-visitor in this shape,
 * because there is nothing per-visitor in the table behind it.
 */
export const shortLinkClicksResponseSchema = {
  type: "object",
  required: ["shortLinkId", "key", "total", "lifetimeTotal", "series"],
  properties: {
    shortLinkId: { type: "string" },
    key: { type: "string" },
    /**
     * 🔴 The WINDOW's sum (#1011). It used to be the lifetime count while
     * `series` was filtered, so an empty October answered `{ total: 15, series:
     * [] }` and a client writing "15 clicks in October" over an empty chart was
     * reading the contract as published.
     */
    total: {
      type: "integer",
      description:
        "Clicks inside the requested window — the sum of `series`. With no `from`/`to` it is " +
        "every click the link has had.",
    },
    lifetimeTotal: {
      type: "integer",
      description:
        "Every click the link has ever had, whatever the window. The figure `total` used to " +
        "carry, under a name that says which it is.",
    },
    series: {
      type: "array",
      items: {
        type: "object",
        required: ["day", "count"],
        properties: {
          day: { type: "string" },
          count: { type: "integer" },
        },
      },
    },
  },
} as const;

/**
 * The QR code's three knobs, plus the one that is a decision (M65 T65.4).
 *
 * Bounded in the schema as well as in `short-link-qr.ts`, for the reason the
 * redirect status code is bounded in three places: the schema gives the
 * operator a 4xx naming the field, and the service is what every other caller
 * goes through. Print and packaging have real requirements, so the levels are
 * choosable rather than fixed — but within a range, because a module size of
 * ten thousand is a denial of service written as a query parameter.
 */
export const shortLinkQrQuerySchema = {
  type: "object",
  properties: {
    /** SVG units per module. The whole code is `(modules + 2 * margin) * size` a side. */
    size: { type: "integer", minimum: 1, maximum: 64, default: 8 },
    /**
     * The quiet zone, in modules. Four is the spec's minimum and the default; a
     * layout with its own white space may ask for less, including none.
     */
    margin: { type: "integer", minimum: 0, maximum: 16, default: 4 },
    /** Error correction: L 7%, M 15%, Q 25%, H 30% of the code recoverable. */
    ecc: { type: "string", enum: ["L", "M", "Q", "H"], default: "M" },
    /**
     * 🔒 Generate a code for a link that is disabled or expired.
     *
     * Off by default. Printed material outlives the link, so this is the
     * operator saying they know the code they are about to print points at
     * something that no longer answers.
     */
    includeInactive: { type: "boolean", default: false },
  },
  additionalProperties: false,
} as const;
