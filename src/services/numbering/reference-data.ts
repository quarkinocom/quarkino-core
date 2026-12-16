import { defineReferenceData } from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";

/**
 * The default document-numbering series (M40 T40.4a, D40.2).
 *
 * ## One series per kind, and why that is the default
 *
 * A shared series makes a credit note consume an invoice number. Where that is
 * not permitted the damage is a gap in the invoice sequence which cannot be
 * repaired after the fact — so the seeded arrangement is separate, and an
 * instance whose jurisdiction wants them shared points both kinds at one row.
 * That is configuration; nothing in the code branches on it.
 *
 * ## The invoice series reproduces today's output byte for byte
 *
 * `INV` + `-` + the year + `-` + six zero-padded digits is exactly what
 * `nextInvoiceNumber` produced. An instance that upgrades sees its next invoice
 * carry the number the old mechanism would have given it, which is the whole of
 * T40.4a AC3.
 *
 * ⚠️ The seeded arrangement is a starting point, not legal advice. Numbering
 * rules are jurisdictional; see `docs/milestones/commerce-decisions.md` §12.7.
 */

export interface SeriesSeed {
  key: string;
  name: string;
  prefix: string;
  padding: number;
  separator: string;
  resetPolicy: "NEVER" | "YEARLY";
}

export const SEEDED_SERIES: SeriesSeed[] = [
  {
    key: "invoice",
    name: "Invoices",
    prefix: "INV",
    padding: 6,
    separator: "-",
    // Yearly, because that is what `INV-<year>-` already meant: the year was
    // in the number and the count restarted with it.
    resetPolicy: "YEARLY",
  },
  {
    key: "credit_note",
    name: "Credit notes",
    prefix: "CN",
    padding: 6,
    separator: "-",
    resetPolicy: "YEARLY",
  },
  {
    // A return's human reference (M40 T40.1a). NOT a fiscal document, so it
    // carries no legal weight — but the same "assigned once, never reused"
    // property is exactly what makes a reference usable as one, and there is no
    // reason to build a second mechanism for it.
    key: "claim",
    name: "Returns",
    prefix: "RET",
    padding: 6,
    separator: "-",
    resetPolicy: "YEARLY",
  },
];

const FIELDS = ["name", "prefix", "padding", "separator", "resetPolicy"];

/**
 * As reference data (M71 T71.4): every field is the operator's, and the
 * counter is never one of them. `currentValue` and `periodKey` are the record
 * of what has been issued; no sync reads or writes them. A series an operator
 * deleted is never recreated, because a recreated invoice series restarts its
 * count, and a second invoice under a number already issued is a fiscal
 * defect.
 *
 * The seed rewrote the name, prefix and padding on every run, which undid an
 * operator's own prefix; as defaults, an edited series is kept.
 */
export const numberingSeries = defineReferenceData({
  key: "numbering.series",
  owner: "commerce",
  description: "The invoice, credit-note and return numbering series.",
  since: "1.0.0",
  converge: [],
  default: FIELDS,
  rows: () => SEEDED_SERIES.map(({ key, ...fields }) => ({ key, fields: { ...fields } })),
  store: tableStore({ table: (tx) => tx.numberingSeries, keyColumn: "key", fields: FIELDS }),
});
