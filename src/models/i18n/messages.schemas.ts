import {
  actorSchema,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { MESSAGE_OVERRIDE_MAX_LENGTH } from "../../services/i18n/message-override-rules.js";
import { namedSchema } from "../named-schema.js";

/**
 * The message override surface's shapes (#20 D14, ADR D-012 C): the catalogue
 * browsed in one locale, one message, and the write that sets or replaces an
 * override.
 */

const MESSAGE_STATES = ["base", "overridden", "outdated", "orphaned", "invalid"] as const;

const localeParam = {
  type: "string",
  minLength: 2,
  maxLength: 35,
  description: "A locale code this build knows, enabled or not.",
} as const;

const keyParam = {
  type: "string",
  minLength: 1,
  maxLength: 200,
  pattern: "^[A-Za-z0-9_.-]+$",
  description: "A catalogue key (`domain.reason`).",
} as const;

export const messageParamsSchema = {
  type: "object",
  required: ["locale", "key"],
  additionalProperties: false,
  properties: { locale: localeParam, key: keyParam },
} as const;

export const listMessagesQuerySchema = {
  type: "object",
  required: ["locale"],
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    locale: localeParam,
    unit: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "Only the keys whose namespace this unit owns: `kernel` or a module's id.",
    },
    q: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "Case-insensitive search over the key, the `en` base, the locale's base and the override.",
    },
    state: {
      type: "string",
      enum: MESSAGE_STATES,
      description: "Only the messages in this state.",
    },
  },
} as const;

export const setMessageOverrideBodySchema = {
  type: "object",
  required: ["message"],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      minLength: 1,
      maxLength: MESSAGE_OVERRIDE_MAX_LENGTH,
      description:
        "The replacement text, at most 1,000 characters, trimmed. Held to the `en` " +
        "base's placeholders exactly, and to no markup unless the base has it.",
    },
  },
} as const;

const messageSchema = {
  type: "object",
  required: [
    "key",
    "unit",
    "locale",
    "english",
    "base",
    "effective",
    "override",
    "placeholders",
    "state",
  ],
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    unit: {
      type: ["string", "null"],
      description: "The unit whose catalogue owns the key's namespace; null for an orphaned key.",
    },
    locale: { type: "string" },
    english: {
      type: ["string", "null"],
      description: "The `en` base; null when the key is no longer in the catalogue.",
    },
    base: {
      type: ["string", "null"],
      description: "The base in exactly this locale; null when the locale falls back for this key.",
    },
    effective: { type: "string", description: "What a reader of this locale is answered now." },
    override: {
      type: ["object", "null"],
      required: ["message", "updatedAt", "updatedById", "updatedBy"],
      additionalProperties: false,
      properties: {
        message: { type: "string" },
        updatedAt: { type: "string", format: "date-time" },
        updatedById: { type: ["string", "null"] },
        updatedBy: actorSchema,
      },
    },
    placeholders: {
      type: "array",
      items: { type: "string" },
      description: "The `en` base's placeholder names, which an override must carry exactly.",
    },
    state: {
      type: "string",
      enum: MESSAGE_STATES,
      description:
        "`base`: not overridden. `overridden`: an override answers. `outdated`: it answers, and " +
        "the base changed since it was written. `orphaned`: its key or locale is not in this " +
        "build; it answers nowhere. `invalid`: its placeholders no longer match; the base answers.",
    },
  },
} as const;

export const messageResponseSchema = namedSchema("SystemMessage", messageSchema);

export const listMessagesResponseSchema = {
  type: "object",
  required: ["locale", "summary", "items", "total", "page", "pageSize"],
  additionalProperties: false,
  properties: {
    locale: { type: "string" },
    summary: {
      type: "object",
      description: "The instance's overrides in every locale, and how many need an operator.",
      required: ["overrides", "outdated", "orphaned", "invalid"],
      additionalProperties: false,
      properties: {
        overrides: { type: "integer", minimum: 0 },
        outdated: { type: "integer", minimum: 0 },
        orphaned: { type: "integer", minimum: 0 },
        invalid: { type: "integer", minimum: 0 },
      },
    },
    items: { type: "array", items: messageSchema },
    ...paginationMetaProperties,
  },
} as const;
