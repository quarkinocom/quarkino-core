import { paginationMetaProperties } from "../common.schemas.js";

/** JSON schemas for the buyer's own download library (M62b T62.8, #1). */

export const downloadEntitlementSchema = {
  type: "object",
  required: [
    "id",
    "entryId",
    "title",
    "fieldKey",
    "itemIndex",
    "expiresAt",
    "expired",
    "availableUntil",
    "maxUses",
    "usedCount",
    "remainingUses",
    "issueCount",
  ],
  properties: {
    id: { type: "string", description: "The entitlement — one purchased file, on one order." },
    entryId: { type: "string" },
    title: { type: "string" },
    fieldKey: { type: "string" },
    itemIndex: { type: "integer" },
    // Null when the stored file has been removed. The entitlement is still
    // listed: the buyer owns what they bought, and hiding it would make the
    // problem invisible to the only two people who can see it.
    fileName: { type: ["string", "null"] },
    contentType: { type: ["string", "null"] },
    sizeBytes: { type: ["integer", "null"] },
    orderId: { type: ["string", "null"] },
    orderNumber: { type: ["string", "null"] },
    purchasedAt: { type: ["string", "null"], format: "date-time" },
    expiresAt: { type: "string", format: "date-time" },
    expired: { type: "boolean", description: "An expired link is re-mintable, not a dead end." },
    availableUntil: {
      type: ["string", "null"],
      format: "date-time",
      description:
        "When the purchase itself ends. Past it no link is issued (409 `downloads.window_closed`). " +
        "Null when it has no end.",
    },
    maxUses: { type: "integer" },
    usedCount: { type: "integer" },
    remainingUses: { type: "integer" },
    issueCount: { type: "integer", description: "How many links have been minted for this file." },
    lastIssuedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const downloadListResponseSchema = {
  type: "object",
  required: ["downloads", "total", "page", "pageSize"],
  properties: {
    downloads: { type: "array", items: downloadEntitlementSchema },
    ...paginationMetaProperties,
  },
} as const;

export const downloadListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const downloadIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const downloadLinkResponseSchema = {
  type: "object",
  required: ["url", "expiresAt", "remainingUses", "issueCount"],
  properties: {
    // Returned ONCE. The token in it is never stored and never logged — only
    // its SHA-256 hash reaches the database, exactly as M18's lead link.
    url: { type: "string" },
    expiresAt: { type: "string", format: "date-time" },
    remainingUses: { type: "integer" },
    issueCount: { type: "integer" },
  },
} as const;
