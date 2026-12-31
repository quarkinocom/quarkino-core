import { namedSchema } from "../named-schema.js";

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
  required: ["key", "label", "icon", "path", "creatable", "readOnly"],
  properties: {
    key: { type: "string" },
    label: { type: "string" },
    icon: { type: "string" },
    path: { type: "string" },
    creatable: {
      type: "boolean",
      description: "Whether the operator may create one, in the organisation they act in.",
    },
    readOnly: {
      type: "boolean",
      description:
        "True where every organisation shares what the screen shows and it is changed from the " +
        "instance's own organisation: draw the list without its buttons. Never true for whoever " +
        "acts there, so never on an instance with one organisation. False says nothing about " +
        "the operator's own permissions, and a screen may still have a tab that refuses.",
    },
    keywords: {
      type: "array",
      items: { type: "string" },
      description:
        "What a search box finds the item by and does not show: its label in the instance's " +
        "other languages, and what people call it, in every one.",
    },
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

export const navigationResponseSchema = namedSchema("AdminNavigation", {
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
    order: {
      type: "object",
      additionalProperties: { type: "array", items: { type: "string" } },
      description:
        "The order the admin saved, by group key: item keys in the order they asked for. A group " +
        "they did not arrange is absent, and an item they may not reach is never named. `groups` " +
        "already stands in this order; an arranging screen edits this and sends it back.",
    },
  },
} as const);

/**
 * Per-admin preference save (T21.2). All entries are nav **item** keys except
 * the `order` map keys, which are **group** keys. Unknown/forbidden keys are
 * rejected by the service (400), so the schema only enforces the shape. No
 * defaults: a field left out is one the admin did not touch, and is kept.
 */
export const navPreferencesBodySchema = {
  type: "object",
  description:
    "Each field replaces what is stored for it. A field left out is kept as it is; an empty one " +
    "clears it.",
  properties: {
    pinned: { type: "array", items: { type: "string" } },
    hidden: { type: "array", items: { type: "string" } },
    order: {
      type: "object",
      additionalProperties: { type: "array", items: { type: "string" } },
    },
  },
  additionalProperties: false,
} as const;
