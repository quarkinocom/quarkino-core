import { assetSchema } from "../media/media.schemas.js";
import { openResponse, paginationMetaProperties } from "../common.schemas.js";

/**
 * The signed-in customer's dashboard surface (M22 T22.5), typed for #922 W7.10.
 *
 * All five reads declared an open root, which on this surface is not a
 * theoretical risk: `/dashboard` composes a case row, a notification feed and
 * two content queries, so a column added to any one of four repositories left
 * through it unannounced. The property sets below come from
 * `me-dashboard.service.ts`'s own mappers.
 *
 * Two payloads stay deliberately open, each with its reason on the wire:
 * a notification's `data` and an announcement's `data` are per-event and
 * per-content-type JSON, so there is no shape to close them to.
 */

/** One row of the in-app feed — `getNotificationFeed`. */
const notificationSchema = {
  type: "object",
  required: ["id", "kind", "title", "read", "createdAt"],
  properties: {
    id: { type: "string" },
    kind: { type: "string" },
    title: { type: "string" },
    body: { type: ["string", "null"] },
    data: openResponse("a notification's payload is shaped by its event kind"),
    read: { type: "boolean" },
    createdAt: { type: "string" },
  },
} as const;

export const notificationFeedSchema = {
  type: "object",
  required: ["unreadCount", "notifications", "total", "page", "pageSize"],
  properties: {
    unreadCount: { type: "integer" },
    notifications: { type: "array", items: notificationSchema },
    ...paginationMetaProperties,
  },
} as const;

/** `markFeedRead` answers with the new count and nothing about the rows. */
export const notificationsReadResultSchema = {
  type: "object",
  required: ["unreadCount"],
  properties: { unreadCount: { type: "integer" } },
} as const;

export const savedArticleListSchema = {
  type: "object",
  required: ["articles", "total", "page", "pageSize"],
  properties: {
    ...paginationMetaProperties,
    articles: {
      type: "array",
      items: {
        type: "object",
        required: ["entryId", "title", "slug", "type", "typeKey", "path", "image", "savedAt"],
        properties: {
          entryId: { type: "string" },
          title: { type: "string" },
          slug: { type: "string" },
          type: {
            type: "string",
            description:
              "The content type's key: `typeKey`, by its older name. `product` for a product; the " +
              "others are the types the instance defines (`article`, `page`, ...), so not a closed list.",
          },
          typeKey: { type: "string" },
          /** Its address on the site, as its canonical and the sitemap state it. */
          path: { type: "string" },
          /** The picture its card shows, else its social image, else null: as on a shelf. */
          image: { oneOf: [{ type: "null" }, assetSchema] },
          savedAt: { type: "string" },
        },
      },
    },
  },
} as const;

/** `computeProfileCompletion` — a 0–100 signal and deliberately nothing else. */
export const profileCompletionSchema = {
  type: "object",
  required: ["percent"],
  properties: { percent: { type: "integer" } },
} as const;

/** A published entry as the dashboard teases it — title, slug, and its data. */
const dashboardEntrySchema = {
  type: "object",
  required: ["title", "slug"],
  properties: {
    title: { type: "string" },
    slug: { type: "string" },
    data: openResponse("an entry's data follows its content type's field set"),
  },
} as const;

/**
 * The one-call bootstrap — `getMeDashboard`.
 *
 * `latestCase` carries four fields out of a case row that has far more; that
 * narrowing was the mapper's alone until this schema restated it.
 */
export const meDashboardSchema = {
  type: "object",
  required: [
    "latestCase",
    "caseCount",
    "unreadNotifications",
    "recentNotifications",
    "savedCount",
    "savedCountByType",
    "profileCompletion",
    "announcements",
    "faq",
  ],
  properties: {
    latestCase: {
      type: ["object", "null"],
      properties: {
        id: { type: "string" },
        status: { type: "string" },
        trackingCode: { type: ["string", "null"] },
        submittedAt: { type: ["string", "null"] },
      },
    },
    caseCount: { type: "integer" },
    unreadNotifications: { type: "integer" },
    recentNotifications: { type: "array", items: notificationSchema },
    savedCount: { type: "integer" },
    savedCountByType: {
      type: "object",
      additionalProperties: { type: "integer" },
      description:
        "`savedCount` by content type, by its key (`product`): each is the `total` of " +
        "`GET /me/saved-articles?type=` for that key. A type with nothing saved is absent.",
    },
    profileCompletion: { type: "integer" },
    announcements: { type: "array", items: dashboardEntrySchema },
    faq: { type: "array", items: dashboardEntrySchema },
  },
} as const;
