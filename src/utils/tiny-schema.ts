/**
 * The tiny JSON-schema subset this codebase validates declared option objects
 * against — type · enum · min/max · required · additionalProperties.
 *
 * It was written for the dashboard widgets' `configSchema` (M19) and is now
 * shared with the report engine's `filterSchema` (M43). Extracted rather than
 * copied: a widget option and a report filter are the same problem — a
 * feature DECLARES what it accepts and the platform validates a request
 * against that declaration — and two hand-written coercion tables would drift
 * on the first edge case one of them met and the other did not.
 *
 * Ajv is deliberately not used here. The declarations are code-owned rather
 * than user-supplied, the subset is five keywords wide, and a refusal here
 * names the rule that was broken, which `i18n/filter-labels.ts` puts in words.
 */

/** One of the values a filter offers, in words. */
export interface TinySchemaOption {
  value: string;
  /** The English word: what is shown where `labelKey` has no message. */
  label: string;
  labelKey?: string;
}

export interface TinySchemaProperty {
  type: "string" | "number" | "integer" | "boolean";
  enum?: (string | number | boolean)[];
  default?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  /** What the property is called on a form, in English. Read by `i18n/filter-labels.ts`. */
  label?: string;
  /** The label's message, in the namespace of the unit that contributes the declaration. */
  labelKey?: string;
  description?: string;
  /** The description's message, as `labelKey`. */
  descriptionKey?: string;
  /**
   * The values to choose from, in words. An offer and not a rule: what is
   * refused is what `enum` says, and an `enum` that has these has them all.
   */
  options?: readonly TinySchemaOption[];
}

export interface TinySchema {
  type: "object";
  properties: Record<string, TinySchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

/** What a refused value broke: the type it is not, or the keyword it is outside of. */
export type TinySchemaRule = TinySchemaProperty["type"] | "one_of" | "minimum" | "maximum";

export type TinySchemaResult =
  { ok: true; value: string | number | boolean } | { ok: false; rule: TinySchemaRule };

/**
 * Check one value against one declared property.
 *
 * Returns the rule it broke rather than throwing so both callers can decide what a
 * failure means — strict at save/request time, lenient at read time where a
 * stored value that no longer fits a changed schema must fall back to its
 * default rather than 500 a dashboard.
 */
export function coerceSchemaValue(prop: TinySchemaProperty, raw: unknown): TinySchemaResult {
  if (prop.type === "boolean") {
    if (typeof raw !== "boolean") return { ok: false, rule: "boolean" };
    return { ok: true, value: raw };
  }
  if (prop.type === "string") {
    if (typeof raw !== "string") return { ok: false, rule: "string" };
    if (prop.enum && !prop.enum.includes(raw)) {
      return { ok: false, rule: "one_of" };
    }
    return { ok: true, value: raw };
  }
  // number | integer
  if (typeof raw !== "number" || Number.isNaN(raw)) return { ok: false, rule: "number" };
  if (prop.type === "integer" && !Number.isInteger(raw)) {
    return { ok: false, rule: "integer" };
  }
  if (prop.enum && !prop.enum.includes(raw)) {
    return { ok: false, rule: "one_of" };
  }
  if (prop.minimum !== undefined && raw < prop.minimum) {
    return { ok: false, rule: "minimum" };
  }
  if (prop.maximum !== undefined && raw > prop.maximum) {
    return { ok: false, rule: "maximum" };
  }
  return { ok: true, value: raw };
}

/** The declared defaults of a schema, as the starting point for a merge. */
export function schemaDefaults(schema: TinySchema | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!schema) return out;
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop.default !== undefined) out[key] = prop.default;
  }
  return out;
}
