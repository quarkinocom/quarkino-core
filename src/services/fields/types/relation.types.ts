import { defineFieldType } from "../define.js";
import { accept, configOf, reject } from "./helpers.js";
import type { FieldTypeDefinition } from "../types.js";

/**
 * Pointing at another row (M35 T35.1c).
 *
 * Both of these are shape guards with a reconciler behind them. A `reference`
 * checks that the target exists and is of the right type, and the edge set in
 * `EntryReference` is rebuilt after validation. A `taxonomy` checks only shape:
 * whether the terms exist and belong to the configured taxonomy is enforced by
 * `syncEntryTerms`, which has the database. The port keeps that division — it is
 * why the engine can stay pure.
 */

export const relationFieldTypes: FieldTypeDefinition[] = [
  defineFieldType({
    key: "reference",
    label: "Reference",
    kind: "reference",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the same target — unless that target is being copied
     * in the same operation, when it is re-pointed at the copy so a duplicated
     * subtree is its own rather than a second view of the source's.
     */
    copyBehaviour: "reference",
    /** An id pointing at another row. A sister points at the same target. */
    translatability: "copy",
    valueSchema: { type: "string" },
    configSchema: {
      type: "object",
      properties: { refContentTypeKey: { type: "string" } },
      additionalProperties: true,
    },
    needs: ["references"],
    capabilities: { sortable: false, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw, context) => {
      const id = String(raw);
      const targetType = context.resolution.referenceTypes.get(id);
      if (!targetType) return reject("field.reference.not_found");
      const want = configOf(spec).refContentTypeKey;
      if (typeof want === "string" && targetType !== want) {
        return reject("field.reference.wrong_type", { type: want });
      }
      return accept(id);
    },
  }),

  defineFieldType({
    key: "taxonomy",
    label: "Terms",
    kind: "list",
    strictness: "coercing",
    onEmpty: "null",
    /**
     * The copy points at the same target — unless that target is being copied
     * in the same operation, when it is re-pointed at the copy so a duplicated
     * subtree is its own rather than a second view of the source's.
     */
    copyBehaviour: "reference",
    /** An id pointing at another row. A sister points at the same target. */
    translatability: "copy",
    valueSchema: {
      oneOf: [{ type: "array", items: { type: "string" } }, { type: "string" }, { type: "null" }],
    },
    configSchema: {
      type: "object",
      properties: { taxonomyKey: { type: "string" }, multiple: { type: "boolean" } },
      additionalProperties: true,
    },
    capabilities: { sortable: false, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw) => {
      const multiple = configOf(spec).multiple !== false; // default true
      const list = Array.isArray(raw) ? raw : [raw];
      const ids = list
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim());
      if (!multiple && ids.length > 1) return reject("field.taxonomy.single_only");
      return accept(multiple ? ids : (ids[0] ?? null));
    },
  }),
];
