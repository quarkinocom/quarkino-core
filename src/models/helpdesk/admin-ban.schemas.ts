/**
 * An organisation's visitor bans at the desk (#183 D9): `/admin/helpdesk/bans*`.
 *
 * No shape here has a property an address or a digest could be put in: a ban
 * says which visitor it names and what else it covers, never the address.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract } from "../../utils/list-query.js";

/** What the list can be sorted and bounded by. */
export const banListContract = defineListContract({
  model: "HelpdeskBan",
  sortable: { createdAt: "createdAt", expiresAt: "expiresAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** What a ban covers beside its visitor. */
export const BAN_COVERS = ["visitor", "address", "bucket"] as const;
export type BanCovers = (typeof BAN_COVERS)[number];
/** Where a ban stands. */
export const BAN_STATES = ["active", "expired"] as const;
/** The longest reason an operator writes. */
export const BAN_REASON_MAX = 500;

const ID_PATTERN = "^[A-Za-z0-9_-]{1,64}$";

const coversSchema = {
  type: "string",
  enum: BAN_COVERS,
  description:
    "`visitor`: the visitor alone, on every browser its credential opens (for a `jwt` " +
    "widget's site user, every browser of theirs). `address`: also the one address the visitor " +
    "last came from, whoever comes from it. `bucket`: also every address of that address's " +
    "bucket, an IPv6 /64 (one person's or one household's whole range) or an IPv4 address. A " +
    "shared address (an office, a carrier's NAT) bans everybody behind it.",
} as const;

const banSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    visitor: {
      type: "object",
      additionalProperties: false,
      description:
        "The visitor it names. `name` is what the visitor or their site gave; `externalId` the " +
        "site's id for them at a `jwt` widget; `userId` the account it was linked to, if any.",
      properties: {
        id: { type: "string" },
        widgetId: { type: ["string", "null"] },
        name: { type: ["string", "null"] },
        externalId: { type: ["string", "null"] },
        userId: { type: ["string", "null"] },
      },
      required: ["id", "widgetId", "name", "externalId", "userId"],
    },
    covers: coversSchema,
    reason: { type: ["string", "null"] },
    expiresAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "Null: until lifted.",
    },
    active: {
      type: "boolean",
      description: "Whether it refuses anything now: false once `expiresAt` has passed.",
    },
    createdAt: { type: "string", format: "date-time" },
  },
  required: ["id", "visitor", "covers", "reason", "expiresAt", "active", "createdAt"],
} as const;

export const banParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", pattern: ID_PATTERN } },
} as const;

export const banListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...banListContract.queryProperties,
    ...paginationQueryProperties,
    state: {
      type: "string",
      enum: BAN_STATES,
      description: "Only the bans in this state. Absent: every one.",
    },
    visitorId: {
      type: "string",
      pattern: ID_PATTERN,
      description: "Only the bans of this visitor.",
    },
  },
} as const;

export const banListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    bans: { type: "array", items: banSchema },
    ...paginationMetaProperties,
  },
  required: ["bans", "total", "page", "pageSize"],
} as const;

export const banResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { ban: banSchema },
  required: ["ban"],
} as const;

export const createBanBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["visitorId"],
  properties: {
    visitorId: {
      type: "string",
      pattern: ID_PATTERN,
      description: "One of the organisation's visitors (the conversation names it).",
    },
    covers: { ...coversSchema, default: "visitor" },
    reason: {
      type: "string",
      maxLength: BAN_REASON_MAX,
      description: "For the next operator. Never shown to the visitor.",
    },
    expiresAt: {
      type: "string",
      format: "date-time",
      description: "When it ends by itself; in the future. Absent: until lifted.",
    },
  },
} as const;
