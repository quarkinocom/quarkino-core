/**
 * OpenAPI/validation schemas for the admin navigation endpoint (M21 T21.1).
 * Response props not listed here are stripped by Fastify's serializer, so the
 * optional `badge` stays optional and no internal field can leak.
 */

export const navigationQuerySchema = {
  type: "object",
  properties: {
    badges: {
      type: "boolean",
      default: true,
      description: "Resolve live badge counts (set false to skip for a faster read).",
    },
  },
  additionalProperties: false,
} as const;

const navItemSchema = {
  type: "object",
  required: ["key", "label", "icon", "path", "creatable"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    icon: { type: "string" },
    path: { type: "string" },
    creatable: { type: "boolean" },
    badge: { type: "integer", description: "Live count; present only when it resolved." },
  },
  additionalProperties: false,
} as const;

const navGroupSchema = {
  type: "object",
  required: ["key", "label", "icon", "items"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    icon: { type: "string" },
    items: { type: "array", items: navItemSchema },
  },
  additionalProperties: false,
} as const;

const quickCreateItemSchema = {
  type: "object",
  required: ["key", "label", "icon", "path"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    icon: { type: "string" },
    path: { type: "string" },
  },
  additionalProperties: false,
} as const;

const hiddenItemSchema = {
  type: "object",
  required: ["key", "label", "icon", "path", "group"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    icon: { type: "string" },
    path: { type: "string" },
    group: { type: "string", description: "The key of the group the item belongs to." },
  },
  additionalProperties: false,
} as const;

export const navigationResponseSchema = {
  type: "object",
  required: ["groups", "quickCreate"],
  properties: {
    groups: { type: "array", items: navGroupSchema },
    quickCreate: { type: "array", items: quickCreateItemSchema },
    hidden: {
      type: "array",
      items: hiddenItemSchema,
      description:
        "What the admin hid and may still reach, so a panel can offer it again. Never an item " +
        "the admin's capabilities or the instance's features exclude.",
    },
  },
} as const;

/**
 * Per-admin preference save (T21.2). All entries are nav **item** keys except
 * the `order` map keys, which are **group** keys. Unknown/forbidden keys are
 * rejected by the service (400), so the schema only enforces the shape.
 */
export const navPreferencesBodySchema = {
  type: "object",
  properties: {
    pinned: { type: "array", items: { type: "string" }, default: [] },
    hidden: { type: "array", items: { type: "string" }, default: [] },
    order: {
      type: "object",
      additionalProperties: { type: "array", items: { type: "string" } },
      default: {},
    },
  },
  additionalProperties: false,
} as const;
