import { defineFieldType } from "../define.js";
import { MAX_ITEM_DEPTH, validateRepeatable } from "../capabilities/repeatable.js";
import type { FieldTypeDefinition } from "../types.js";

/**
 * A field made of other fields (M35 T35.1c, re-based on the capability in T35.2a).
 *
 * `group` is a repeatable list of typed sub-fields, capped at two levels — a
 * group, and one group inside it. Every mechanic it used to own now lives in
 * `capabilities/repeatable.ts` so any type may declare the same behaviour;
 * what is left here is the type's NAME, its schema, and the three message keys
 * its surface has always used.
 *
 * It deliberately does NOT declare `keyed`. Its stored items carry no `_key`
 * today, and adding one would rewrite live content to answer a question nobody
 * has asked of a group.
 */

export const structuredFieldTypes: FieldTypeDefinition[] = [
  defineFieldType({
    key: "group",
    label: "Repeatable group",
    kind: "structured",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The whole stored structure travels as it stands. Media inside a group
     * therefore keeps its asset ids — the same sharing a `share` field gets —
     * and a reference inside one keeps its target rather than being remapped,
     * which is stated here because it is the one place the two layers differ.
     */
    copyBehaviour: "value",
    /**
     * A field made of other fields, so it has no answer of its own — each
     * sub-field is read through its OWN declaration, recursively. Declaring
     * `copy` here would leave every caption inside a repeatable group
     * untranslated, which is the quiet half-translation this milestone exists
     * to avoid.
     */
    translatability: "structured",
    valueSchema: { type: "array", items: { type: "object", additionalProperties: true } },
    configSchema: {
      type: "object",
      properties: { subFields: { type: "array", items: { type: "object" } } },
      additionalProperties: true,
    },
    capabilities: { sortable: false, filterable: false, searchable: false, localisable: true },
    validate: (spec, raw, context) =>
      validateRepeatable(spec, raw, context, {
        maxDepth: MAX_ITEM_DEPTH,
        notAList: "field.group.not_a_list",
        tooDeep: "field.group.too_deep",
        invalidItems: "field.group.invalid_items",
      }),
  }),
];
