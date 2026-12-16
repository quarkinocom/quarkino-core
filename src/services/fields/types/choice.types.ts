import { defineFieldType } from "../define.js";
import { accept, optionValues, reject } from "./helpers.js";
import type { FieldTypeDefinition } from "../types.js";

/**
 * Choosing from a list (M35 T35.1c).
 *
 * `RADIO` is not here because it was never a type: the form validator shares one
 * `case` arm between `SELECT` and `RADIO`, so there is no behaviour to port —
 * only a name, which becomes a control (`docs/field-registry.md` D6).
 */

const OPTION_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: { value: { type: "string" }, label: { type: "string" } },
    required: ["value"],
  },
} as const;

/** A list the composition decides, named instead of stored (`option-sources.ts`, #1303). */
const OPTIONS_FROM_SCHEMA = {
  type: "string",
  description: "The id of a field option source. The field then stores no options of its own.",
} as const;

export const choiceFieldTypes: FieldTypeDefinition[] = [
  defineFieldType({
    key: "select",
    label: "Choice",
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    /** A chosen option is a value, not a pointer — the option list belongs to the definition. */
    copyBehaviour: "value",
    /**
     * A stored option is a KEY, not prose — translating it would break the
     * match against the option list. The option LABELS are translated by the
     * definition's own i18n, which is where they live.
     */
    translatability: "copy",
    valueSchema: { type: "string" },
    configSchema: {
      type: "object",
      properties: { options: OPTION_SCHEMA, optionsFrom: OPTIONS_FROM_SCHEMA },
      additionalProperties: true,
    },
    controls: ["select", "radio"],
    capabilities: { sortable: true, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw, context) => {
      if (context.strictness === "strict" && typeof raw !== "string") {
        return reject("field.select.invalid_option");
      }
      const value = String(raw);
      return optionValues(spec).has(value) ? accept(value) : reject("field.select.invalid_option");
    },
  }),

  defineFieldType({
    key: "multiselect",
    label: "Multiple choice",
    kind: "list",
    strictness: "coercing",
    onEmpty: "null",
    /** A chosen option is a value, not a pointer — the option list belongs to the definition. */
    copyBehaviour: "value",
    /**
     * A stored option is a KEY, not prose — translating it would break the
     * match against the option list. The option LABELS are translated by the
     * definition's own i18n, which is where they live.
     */
    translatability: "copy",
    valueSchema: { type: "array", items: { type: "string" }, uniqueItems: true },
    configSchema: {
      type: "object",
      properties: { options: OPTION_SCHEMA, optionsFrom: OPTIONS_FROM_SCHEMA },
      additionalProperties: true,
    },
    controls: ["select", "checkboxes"],
    capabilities: { sortable: false, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw, context) => {
      if (!Array.isArray(raw)) return reject("field.multiselect.not_a_list");
      if (context.strictness === "strict" && raw.some((v) => typeof v !== "string")) {
        return reject("field.multiselect.not_a_list");
      }
      const picked = raw.map((v) => String(v));

      // D8. The spec validator quietly deduplicated and the other two stored the
      // repeat. JSON Schema's `uniqueItems` is a CONSTRAINT — no implementation
      // rewrites the array — and refusing is the same principle the other two
      // fixes rest on: do not reinterpret what a client sent. No real control
      // can produce a duplicate anyway; a `<select multiple>` cannot, and
      // neither can a checkbox group.
      const seen = new Set<string>();
      for (const value of picked) {
        if (seen.has(value)) {
          return reject("field.multiselect.duplicate", { value });
        }
        seen.add(value);
      }

      const allowed = optionValues(spec);
      const stray = picked.find((v) => !allowed.has(v));
      if (stray !== undefined) {
        return reject("field.multiselect.invalid_option", { value: stray });
      }
      return accept(picked);
    },
  }),
];
