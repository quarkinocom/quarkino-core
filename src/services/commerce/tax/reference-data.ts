import { defineReferenceData } from "../../../data/reference/define.js";
import { tableStore } from "../../../data/reference/stores.js";

/**
 * The tax classes (M71 T71.4).
 *
 * Three classes, one per kind the resolver distinguishes: `standard` (the
 * default a product that names no class falls into), `zero` and `exempt`.
 * Every field is the operator's, the kind included, since the panel edits it.
 *
 * The zone and the rate are not here. A rate is a jurisdiction's, not the
 * software's, so it is the `shop` recipe's, built from the install's
 * `vatRate` (T71.9).
 */

const FIELDS = ["name", "kind", "isDefault", "sortOrder"];

export const taxClasses = defineReferenceData({
  key: "tax.classes",
  owner: "commerce",
  description: "The standard, zero-rated and exempt tax classes.",
  since: "1.0.0",
  converge: [],
  default: FIELDS,
  rows: () => [
    {
      key: "standard",
      fields: { name: "Standard rate", kind: "STANDARD", isDefault: true, sortOrder: 0 },
    },
    { key: "zero", fields: { name: "Zero-rated", kind: "ZERO", isDefault: false, sortOrder: 1 } },
    { key: "exempt", fields: { name: "Exempt", kind: "EXEMPT", isDefault: false, sortOrder: 2 } },
  ],
  store: tableStore({ table: (tx) => tx.taxClass, keyColumn: "key", fields: FIELDS }),
});
