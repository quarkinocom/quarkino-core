import { defineListContract } from "../../../../utils/list-query.js";
import { actorSchema } from "../../../../models/common.schemas.js";
import { REPORT_CALENDARS } from "../../../../services/reports/period.js";

/** What the newsletter subscribers list can be sorted and bounded by (#544 T544.4). */
export const subscriberListContract = defineListContract({
  model: "NewsletterSubscriber",
  sortable: { createdAt: "createdAt", email: "email" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["email"],
});

export const subscribeBodySchema = {
  type: "object",
  required: ["email"],
  properties: {
    email: { type: "string", format: "email", examples: ["vip@example.com"] },
    // Where the opt-in happened; recorded for source attribution.
    source: {
      type: "string",
      enum: ["FOOTER", "CHECKOUT", "REGISTRATION", "ADMIN", "JOURNAL"],
      examples: ["FOOTER"],
    },
  },
  additionalProperties: false,
  examples: [{ email: "vip@example.com", source: "FOOTER" }],
} as const;

export const confirmParamsSchema = {
  type: "object",
  required: ["token"],
  properties: {
    token: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

export const newsletterStatusResponseSchema = {
  type: "object",
  properties: {
    // "pending" | "subscribed"
    status: { type: "string" },
  },
} as const;

// ---- admin ----

const NEWSLETTER_SOURCES = ["FOOTER", "CHECKOUT", "REGISTRATION", "ADMIN", "JOURNAL"] as const;
const CONSENT_STATUSES = ["PENDING", "SUBSCRIBED", "UNSUBSCRIBED"] as const;

export const subscriberListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...subscriberListContract.queryProperties,
    source: { type: "string", enum: NEWSLETTER_SOURCES },
    consentStatus: { type: "string", enum: CONSENT_STATUSES },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

/**
 * The export's querystring: the grid's filters, and no page (#1127).
 *
 * It used to BE the grid's querystring, and applied `source` and
 * `consentStatus` only — so the date bounds and the id set an operator had set
 * on the grid were accepted and dropped, and the file held every address of
 * that source. The filters are the grid's so the file is what the grid shows;
 * the page is not, because a paged export is a partial file that looks
 * complete.
 */
export const subscriberExportQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...subscriberListContract.queryProperties,
    // The file's own default, stated rather than inherited: oldest first, the
    // order it has always had. The grid's newest-first is a screen's default,
    // and inheriting it would have reordered every file without anybody asking.
    sort: { ...(subscriberListContract.queryProperties.sort as object), default: "createdAt" },
    source: { type: "string", enum: NEWSLETTER_SOURCES },
    consentStatus: { type: "string", enum: CONSENT_STATUSES },
  },
} as const;

/** Why somebody was unsubscribed by an operator: kept in the audit log (#358). */
export const subscriberUnsubscribeBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["reason"],
  properties: { reason: { type: "string", minLength: 3, maxLength: 500, pattern: "\\S" } },
} as const;

export const subscriberSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    email: { type: "string" },
    source: { type: "string" },
    consentStatus: { type: "string" },
    userId: { type: ["string", "null"] },
    // Beside the id, never instead of it (#545).
    user: actorSchema,
    confirmedAt: { type: ["string", "null"] },
    unsubscribedAt: { type: ["string", "null"] },
    createdAt: { type: "string" },
  },
} as const;

export const subscriberListResponseSchema = {
  type: "object",
  required: ["subscribers", "total", "page", "pageSize"],
  properties: {
    subscribers: { type: "array", items: subscriberSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
