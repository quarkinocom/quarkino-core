/**
 * The language surface's shapes (D-012 D): `GET` and `PUT /admin/i18n/locales`
 * answer the same object, and `GET /admin/i18n/locales/impact` says what a
 * new default would leave without a fallback.
 */

const unitCoverageSchema = {
  type: "object",
  required: ["unit", "keys", "translated"],
  additionalProperties: false,
  properties: {
    unit: { type: "string", description: "`kernel` or a module's id." },
    keys: { type: "integer", minimum: 0 },
    translated: { type: "integer", minimum: 0 },
  },
} as const;

const localeSchema = {
  type: "object",
  required: [
    "code",
    "name",
    "nativeName",
    "direction",
    "source",
    "enabled",
    "default",
    "catalogueCoverage",
  ],
  additionalProperties: false,
  properties: {
    code: { type: "string" },
    name: { type: "string", description: "The language's name in English." },
    nativeName: { type: "string", description: "The language's own name." },
    direction: { type: "string", enum: ["ltr", "rtl"] },
    source: {
      type: "string",
      description:
        "Who brings the language: `kernel`, the id of a module, or `directory` (the operator's " +
        "`QUARKINO_LOCALES_DIR`).",
    },
    enabled: { type: "boolean" },
    default: { type: "boolean" },
    catalogueCoverage: {
      type: "object",
      description:
        "How much of the system's messages the language translates: keys of the `en` baseline, " +
        "and how many of them it has. A missing message answers in English. Not the content " +
        "coverage of `GET /admin/i18n/coverage`.",
      required: ["keys", "translated", "units"],
      additionalProperties: false,
      properties: {
        keys: { type: "integer", minimum: 0 },
        translated: { type: "integer", minimum: 0 },
        // Bounded by the units composed (the kernel and each enabled module).
        units: { type: "array", items: unitCoverageSchema },
      },
    },
  },
} as const;

export const localesResponseSchema = {
  type: "object",
  required: ["enabled", "default", "fallback", "locales"],
  additionalProperties: false,
  properties: {
    enabled: {
      type: "array",
      items: { type: "string" },
      description: "The enabled codes, in their stored order (the panel's tab order).",
    },
    default: { type: "string" },
    fallback: {
      type: "string",
      description: "The language every missing message falls back to, enabled or not (`en`).",
    },
    // Bounded by the languages this build knows; not a list view.
    locales: { type: "array", items: localeSchema },
  },
} as const;

export const updateLocalesBodySchema = {
  type: "object",
  required: ["enabled", "default"],
  additionalProperties: false,
  properties: {
    enabled: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "string", minLength: 2, maxLength: 35 },
    },
    default: { type: "string", minLength: 2, maxLength: 35 },
  },
} as const;

export const localeImpactQuerySchema = {
  type: "object",
  required: ["default"],
  additionalProperties: false,
  properties: {
    default: { type: "string", minLength: 2, maxLength: 35 },
  },
} as const;

export const localeImpactResponseSchema = {
  type: "object",
  required: ["locale", "isDefault", "enabled", "types"],
  additionalProperties: false,
  properties: {
    locale: { type: "string" },
    isDefault: { type: "boolean" },
    enabled: { type: "boolean" },
    // One row per type translated as whole rows; bounded by the types composed.
    types: {
      type: "array",
      items: {
        type: "object",
        required: ["entityType", "groups", "withoutLocale"],
        additionalProperties: false,
        properties: {
          entityType: { type: "string" },
          groups: { type: ["integer", "null"], minimum: 0 },
          withoutLocale: {
            type: ["integer", "null"],
            minimum: 0,
            description:
              "Groups with no record in the language: after the change they have no default to " +
              "fall back to. Null where the type does not count.",
          },
        },
      },
    },
  },
} as const;
