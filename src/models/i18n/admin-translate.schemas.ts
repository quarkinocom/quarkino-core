import { openValue } from "../common.schemas.js";

/**
 * The translation admin surface's responses (#922 W7.10).
 *
 * 🔴 All three routes declared `{ type: "object", additionalProperties: true }`
 * inline. The root is a fixed set of five keys in both cases — the openness the
 * author was reaching for lives one level down, in `fields[].source` and
 * `fields[].values`, whose shape genuinely depends on the entity type and the
 * field kind. Declaring the root and leaving those two open is the whole of the
 * difference, and it is the difference between "any property this mapper ever
 * returns reaches the client" and "two named values pass through".
 */

/**
 * One translatable field: its source value and its per-locale translations.
 *
 * `source` and `values` are open because `kind` decides them — a `text` field's
 * source is a string and its values are locale → string, while a `json-labels`
 * field's source is an option map and its values are locale → option map. A
 * union declared here would have to be kept in step with
 * `admin-translate.service.ts` by hand, and a wrong branch is a dropped field.
 */
const TRANSLATABLE_VALUE =
  "a string for a `text` field and an option map for a `json-labels` one, by the field's kind";

const translatableFieldSchema = {
  type: "object",
  required: ["field", "kind"],
  properties: {
    field: { type: "string" },
    kind: { type: "string" },
    // Open, and since #1096 saying why in the document — keyed by locale below.
    source: openValue(TRANSLATABLE_VALUE),
    values: { type: "object", additionalProperties: openValue(TRANSLATABLE_VALUE) },
  },
} as const;

/**
 * The rows of a type translated as whole rows, one per locale (an entry's
 * sisterhood, T28.4), as the unified surface reads them. The same group the
 * owner's own endpoint answers (`GET /admin/content/entries/{id}/translations`).
 */
const translationRowGroupSchema = {
  type: "object",
  required: ["groupId", "entries", "missingLocales"],
  properties: {
    groupId: { type: "string" },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "locale"],
        properties: {
          id: { type: "string" },
          locale: { type: "string" },
          slug: { type: "string" },
          urlEncode: { type: "string" },
          status: { type: "string" },
          title: { type: "string" },
          updatedAt: { type: "string" },
        },
      },
    },
    missingLocales: { type: "array", items: { type: "string" } },
  },
} as const;

export const translatableEntityResponseSchema = {
  type: "object",
  required: ["entityType", "id", "enabledLocales", "defaultLocale", "fields"],
  properties: {
    entityType: { type: "string" },
    id: { type: "string" },
    enabledLocales: { type: "array", items: { type: "string" } },
    defaultLocale: { type: "string" },
    fields: { type: "array", items: translatableFieldSchema },
    /**
     * Present exactly for a type translated as whole rows (`entry`), whose
     * `fields` is then empty (#1328).
     */
    sisterhood: translationRowGroupSchema,
  },
} as const;

/** The types the caller may translate (#222). */
export const translatableTypesResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["types", "locales"],
  properties: {
    // Bounded by the languages this build knows; not a list view.
    locales: {
      type: "array",
      description:
        "The languages that are on, in their stored order: what a record can be translated " +
        "into. Empty for whoever may translate neither a record nor a system message. Which others there are, and switching one on, are `GET` and `PUT " +
        "/admin/i18n/locales`, for `locales:manage`.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["code", "name", "nativeName", "direction", "default"],
        properties: {
          code: { type: "string" },
          name: { type: "string", description: "The language's name in English." },
          nativeName: { type: "string", description: "The language's own name." },
          direction: { type: "string", enum: ["ltr", "rtl"] },
          default: { type: "boolean", description: "The language a record falls back to." },
        },
      },
    },
    types: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["entityType", "translatedAs", "fields"],
        properties: {
          entityType: { type: "string" },
          translatedAs: {
            type: "string",
            enum: ["fields", "rows"],
            description:
              "`fields`: read, written and counted by this surface. `rows`: a record per " +
              "language (an entry), read here, written by its own operations, and 404 on coverage.",
          },
          fields: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["field", "kind"],
              properties: {
                field: { type: "string" },
                kind: { type: "string", enum: ["text", "json-labels"] },
              },
            },
          },
        },
      },
    },
  },
} as const;

/** Coverage for one entity type in one locale, with the gaps it found. */
export const translationCoverageResponseSchema = {
  type: "object",
  required: ["entityType", "locale", "total", "translated", "missing"],
  properties: {
    entityType: { type: "string" },
    locale: { type: "string" },
    total: { type: "integer" },
    translated: { type: "integer" },
    missing: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "name", "missingFields"],
        properties: {
          id: { type: "string" },
          name: {
            type: ["string", "null"],
            description:
              "What the record is called in the language it was written in: the first of its " +
              "text fields that holds words, or its key. Null where it has neither.",
          },
          missingFields: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;
