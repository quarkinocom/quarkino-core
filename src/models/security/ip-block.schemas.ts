import { actorSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** JSON schemas for the admin block list (M47 T47.3d). */

export const ipBlockResponseSchema = namedSchema("IpBlock", {
  type: "object",
  required: ["id", "action", "reason", "createdByKind", "offenceCount", "expiresAt"],
  properties: {
    id: { type: "string" },
    /**
     * The HASH, never the address. An operator who needs to correlate two rows
     * can; an operator reading the list does not thereby get an address book,
     * and neither does anybody who exports it.
     */
    addressHash: { type: ["string", "null"] },
    /** A range IS shown in the clear — an operator has to read it back to lift it. */
    cidr: { type: ["string", "null"] },
    action: { type: "string" },
    reason: { type: "string" },
    createdByKind: { type: "string", enum: ["SYSTEM", "OPERATOR"] },
    createdById: { type: ["string", "null"] },
    /**
     * Who blocked, resolved (#545). NULL when the SYSTEM did, which is the
     * ordinary case — an automatic block has no author, and attributing one
     * would be a lie in the record an affected customer's complaint is
     * eventually answered from.
     */
    actor: actorSchema,
    liftedById: { type: ["string", "null"] },
    /** Who lifted it, resolved. Null while the block is live. */
    liftedBy: actorSchema,
    offenceCount: { type: "integer" },
    expiresAt: { type: "string", format: "date-time" },
    liftedAt: { type: ["string", "null"], format: "date-time" },
    note: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

/**
 * What the block list can be sorted and bounded by.
 *
 * `expiresAt` is the default and it is descending: the block that has longest
 * left is the one most likely to be somebody's problem right now.
 */
export const ipBlockListContract = defineListContract({
  model: "IpBlock",
  sortable: {
    expiresAt: "expiresAt",
    createdAt: "createdAt",
    offenceCount: "offenceCount",
  },
  defaultSort: ["-expiresAt"],
  dateRanges: ["createdAt", "expiresAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const ipBlockListQuerySchema = {
  type: "object",
  properties: {
    ...ipBlockListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    /** `true` (the default) shows live blocks; `false` shows expired and lifted. */
    active: { type: "boolean", default: true },
    action: { type: "string", maxLength: 64 },
    createdByKind: { type: "string", enum: ["SYSTEM", "OPERATOR"] },
  },
  additionalProperties: false,
} as const;

export const ipBlockListResponseSchema = {
  type: "object",
  required: ["ipBlocks", "total", "page", "pageSize"],
  properties: {
    ipBlocks: { type: "array", items: ipBlockResponseSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/**
 * `expiresAt` is REQUIRED here as well as in the database (T47.3d AC3).
 *
 * Two layers for one rule, on purpose: the schema gives the operator a 400 that
 * names the field, and the NOT NULL column is what an out-of-band write meets.
 */
export const createIpBlockBodySchema = {
  type: "object",
  required: ["reason", "expiresAt"],
  properties: {
    address: { type: "string", minLength: 3, maxLength: 45 },
    cidr: { type: "string", minLength: 3, maxLength: 49 },
    action: { type: "string", maxLength: 64 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
    expiresAt: { type: "string", format: "date-time" },
    note: { type: ["string", "null"], maxLength: 1000 },
    confirm: {
      type: "boolean",
      description: "Send true to repeat a block that was answered 409 `ip_block.must_confirm`.",
    },
  },
  additionalProperties: false,
} as const;

export const liftIpBlockBodySchema = {
  type: "object",
  properties: { note: { type: ["string", "null"], maxLength: 1000 } },
  additionalProperties: false,
} as const;

export const ipBlockIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/** The ops view: how many are live, and whether that is unusual (AC6). */
export const ipBlockOverviewResponseSchema = {
  type: "object",
  required: ["active", "createdToday", "createdThisWeek", "weeklyDailyAverage"],
  properties: {
    active: { type: "integer" },
    createdToday: { type: "integer" },
    createdThisWeek: { type: "integer" },
    automaticThisWeek: { type: "integer" },
    manualThisWeek: { type: "integer" },
    weeklyDailyAverage: { type: "number" },
    timeZone: { type: "string", description: "The zone the days of `daily` are counted in." },
    daily: {
      type: "array",
      description:
        "Blocks made on each of the last 30 days, oldest first, today last. A day with none is " +
        "there with zeros. `createdToday` counts the last 24 hours, so it is not today's row.",
      items: {
        type: "object",
        required: ["date", "automatic", "manual"],
        properties: {
          date: { type: "string", format: "date" },
          automatic: { type: "integer" },
          manual: { type: "integer" },
        },
      },
    },
  },
} as const;

/** What the declared sensitive actions look like to an operator. */
export const sensitiveActionsResponseSchema = {
  type: "object",
  required: ["actions"],
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "label", "labelKey", "threshold", "windowMinutes", "escalationMinutes"],
        properties: {
          key: { type: "string" },
          label: { type: "string", description: "In the request's language." },
          labelKey: { type: "string", description: "The message `label` came from." },
          threshold: { type: "integer" },
          windowMinutes: { type: "integer" },
          escalationMinutes: { type: "array", items: { type: "integer" } },
          failClosedOnStoreOutage: { type: "boolean" },
        },
      },
    },
    crossActionThreshold: { type: "integer" },
    crossActionWindowMinutes: { type: "integer" },
    countersDegraded: { type: "boolean" },
  },
} as const;
