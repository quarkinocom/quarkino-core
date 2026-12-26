/**
 * Response/request schemas for the admin sale-rules surface (M29 T29.4).
 *
 * The descriptor's shape is enumerated here on purpose: Fastify serializes
 * responses against the schema and DROPS undeclared properties, so a field the
 * schema forgets is a field the admin screen never receives. Every property the
 * registry can emit must appear below.
 */

/** A rule value: a primitive, a string list, or null. */
const saleValueSchema = {
  anyOf: [
    { type: "string" },
    { type: "number" },
    { type: "boolean" },
    { type: "array", items: { type: "string" } },
    { type: "null" },
  ],
} as const;

const saleValuesSchema = { type: "object", additionalProperties: saleValueSchema } as const;

const saleSourceSchema = {
  type: "object",
  additionalProperties: { type: "string", enum: ["type", "setting", "default"] },
} as const;

const saleFieldOptionSchema = {
  type: "object",
  properties: {
    value: { type: "string" },
    label: { type: "string" },
    labelKey: { type: "string" },
  },
  required: ["value"],
} as const;

const saleFieldSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    type: { type: "string" },
    label: { type: "string" },
    labelKey: { type: "string" },
    hint: { type: "string" },
    hintKey: { type: "string" },
    required: { type: "boolean" },
    disabled: { type: "boolean" },
    dependsOn: {
      type: "object",
      properties: { field: { type: "string" }, equals: saleValueSchema },
      required: ["field"],
    },
    options: { type: "array", items: saleFieldOptionSchema },
    min: { type: "number" },
    max: { type: "number" },
    maxLength: { type: "number" },
    maxItems: { type: "number" },
    integer: { type: "boolean" },
  },
  required: ["key", "type", "label", "labelKey", "required", "disabled"],
} as const;

const salePanelSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    title: { type: "string" },
    titleKey: { type: "string" },
    description: { type: "string" },
    descriptionKey: { type: "string" },
    group: { type: "string" },
    sortOrder: { type: "number" },
    fields: { type: "array", items: saleFieldSchema },
  },
  required: ["key", "title", "titleKey", "group", "sortOrder", "fields"],
} as const;

export const saleRulesResponseSchema = {
  type: "object",
  properties: {
    typeKey: { type: "string" },
    enabled: { type: "boolean" },
    panels: { type: "array", items: salePanelSchema },
    values: saleValuesSchema,
    source: saleSourceSchema,
    updatedAt: { type: "string" },
  },
  required: ["typeKey", "enabled", "panels", "values", "source", "updatedAt"],
  examples: [
    {
      typeKey: "product",
      enabled: true,
      panels: [
        {
          key: "tax",
          title: "Tax rules",
          titleKey: "sale_rules.tax.title",
          group: "money",
          sortOrder: 1,
          fields: [
            {
              key: "tax_enabled",
              type: "boolean",
              label: "Enable tax",
              labelKey: "sale_rules.tax.enabled",
              required: false,
              disabled: false,
            },
          ],
        },
      ],
      values: { tax_enabled: true, reserve_ttl_hours: 48 },
      source: { tax_enabled: "type", reserve_ttl_hours: "setting" },
      updatedAt: "2026-08-18T12:00:00.000Z",
    },
  ],
} as const;

export const saleRulesBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    enabled: { type: "boolean" },
    // Values are intentionally NOT typed here. Fastify's AJV coerces types, and
    // a union of primitives would quietly turn `72` into `"72"` before the rule
    // engine ever saw it. The registry is the single place a rule value's type
    // is decided — it also returns a precise, localized per-field reason.
    values: {
      type: "object",
      additionalProperties: true,
      description:
        "Rule key → value. A value is a string, number, boolean, list of strings, or null; " +
        "each key is validated against its panel field.",
    },
    updatedAt: { type: "string" },
  },
  examples: [{ values: { reserve_ttl_hours: 72 }, updatedAt: "2026-08-18T12:00:00.000Z" }],
} as const;

export const saleRulesPreviewResponseSchema = {
  type: "object",
  properties: {
    typeKey: { type: "string" },
    before: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        values: saleValuesSchema,
        source: saleSourceSchema,
      },
      required: ["enabled", "values", "source"],
    },
    after: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        values: saleValuesSchema,
        source: saleSourceSchema,
      },
      required: ["enabled", "values", "source"],
    },
    changes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          panel: { type: "string" },
          from: saleValueSchema,
          to: saleValueSchema,
        },
        required: ["key", "panel"],
      },
    },
  },
  required: ["typeKey", "before", "after", "changes"],
} as const;

export const contentTypeKeyParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { key: { type: "string", minLength: 1 } },
  required: ["key"],
} as const;
