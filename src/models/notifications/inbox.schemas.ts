/** JSON schemas for a person's own inbox and push devices (M41 T41.3c, T41.1f). */
import {
  OPEN_REASON,
  openValue,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";

export const inboxQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    unread: { type: "boolean" },
    // An event-key PREFIX — `order`, `case`, `auth` — rather than an enum, so
    // the filter does not become a second event registry that goes stale.
    group: { type: "string", pattern: "^[a-z][a-z0-9_]*$", maxLength: 40 },
  },
} as const;

const inboxItemSchema = {
  type: "object",
  required: ["id", "kind", "title", "body", "createdAt"],
  properties: {
    id: { type: "string" },
    kind: {
      type: "string",
      description:
        "The event's key, such as `order.shipped` or `inventory.back_in_stock`. `data` holds the " +
        "few values of that event a client may use, and nothing it does not have: for " +
        "`inventory.back_in_stock`, `shopUrl` (the shop's address), `productId` and `path` (the " +
        "product's address on the site, from the root), as `GET /me/waitlist` gives them. The last " +
        "two are absent for a product that not every visitor may open: it is named in `title` " +
        "and `body`, in words.",
    },
    title: { type: "string" },
    body: { type: "string" },
    data: openValue(OPEN_REASON.eventPayload),
    readAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

export const inboxListResponseSchema = {
  type: "object",
  required: ["notifications", "total", "page", "pageSize"],
  properties: {
    notifications: { type: "array", items: inboxItemSchema },
    ...paginationMetaProperties,
  },
} as const;

export const unreadCountResponseSchema = {
  type: "object",
  required: ["unread"],
  properties: { unread: { type: "integer" } },
} as const;

export const markAllReadResponseSchema = {
  type: "object",
  required: ["updated"],
  properties: { updated: { type: "integer" } },
} as const;

export const inboxItemParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", maxLength: 40 } },
  additionalProperties: false,
} as const;

/**
 * A browser's push subscription, as the browser's own API produces it.
 *
 * The keys are a CAPABILITY to reach that device, so they are secret-boxed at
 * rest and no endpoint ever returns them — the device list serves a label and
 * two dates.
 */
export const registerPushDeviceBodySchema = {
  type: "object",
  additionalProperties: false,
  // One of two devices: a browser (`endpoint` and `keys`), or a phone's app
  // (`token`). Never both, so which transport a row is on is never a guess.
  oneOf: [{ required: ["endpoint", "keys"] }, { required: ["token"] }],
  properties: {
    endpoint: { type: "string", minLength: 1, maxLength: 2048, format: "uri" },
    token: {
      type: "string",
      minLength: 16,
      maxLength: 4096,
      // What a registration token is made of. No spaces, nothing a URL or a log needs escaped.
      pattern: "^[A-Za-z0-9_:\\-]+$",
      description: "A phone app's registration token, from the push SDK on the device.",
    },
    keys: {
      type: "object",
      required: ["p256dh", "auth"],
      additionalProperties: false,
      properties: {
        p256dh: { type: "string", minLength: 1, maxLength: 256 },
        auth: { type: "string", minLength: 1, maxLength: 256 },
      },
    },
    label: { type: "string", maxLength: 120 },
  },
} as const;

export const pushDeviceListResponseSchema = {
  type: "object",
  required: ["devices"],
  properties: {
    devices: {
      type: "array",
      items: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
          transport: {
            type: "string",
            description: "`webpush` (a browser) or `fcm` (a phone's app).",
          },
          label: { type: ["string", "null"] },
          createdAt: { type: "string", format: "date-time" },
          lastSuccessAt: { type: ["string", "null"], format: "date-time" },
        },
      },
    },
  },
} as const;

export const pushDeviceCreatedResponseSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
} as const;
