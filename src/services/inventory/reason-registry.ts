import type { MovementKind } from "./movement-kinds.js";

/**
 * The reasons this codebase ships with, in one place (M38 T38.3a AC6).
 *
 * ## Why a registry AND a table
 *
 * Reasons are data — an operator adds "water damage" without a deploy, which is
 * the whole point of `StockReason` being rows. But the reasons the SYSTEM
 * writes are different: `sold_out` after a checkout, `returned_in` after an
 * M40 return. Those are referenced by code, so a shop that renamed or deleted
 * one would break a write path, and the failure would surface as a 500 in
 * checkout rather than as anything an operator could understand.
 *
 * So the ones code depends on are declared here, seeded from here, and marked
 * `isSystem` on the row. An operator may rename one — it is their vocabulary —
 * but not delete it, and the seed never overwrites their wording.
 *
 * Each carries the milestone that added it, so a reason nobody remembers can be
 * traced to the feature that needed it rather than guessed at.
 */

export interface StockReasonDefinition {
  /** Stable machine key, referenced by code for the system ones. */
  readonly key: string;
  /** The kind this reason belongs to; using it under another is refused (AC2). */
  readonly kind: MovementKind;
  readonly name: string;
  /**
   * True when a write path names this reason in code. System reasons cannot be
   * deleted, because deleting one breaks a path rather than a preference.
   */
  readonly isSystem: boolean;
  /** The milestone that introduced it. */
  readonly since: string;
}

export const STOCK_REASONS = [
  // --- what the system writes -----------------------------------------------
  {
    key: "sale",
    kind: "sold_out",
    name: "Sold to a customer",
    isSystem: true,
    since: "M38",
  },
  {
    key: "sale_cancelled",
    kind: "returned_in",
    name: "Sale cancelled before dispatch",
    isSystem: true,
    since: "M38",
  },
  {
    key: "reconciliation",
    kind: "adjustment",
    name: "Reconciliation correction",
    isSystem: true,
    since: "M38",
  },
  {
    key: "opening_balance",
    kind: "stock_in",
    name: "Opening balance",
    isSystem: true,
    since: "M38",
  },

  // --- what an operator reaches for, seeded so the list is not empty ---------
  { key: "delivery", kind: "stock_in", name: "Supplier delivery", isSystem: false, since: "M38" },
  {
    // SYSTEM since M40 T40.1e: the claim's restock effect writes this reason by
    // key, so a shop that renamed or deleted it would break the finalisation of
    // every return — the exact failure the flag above exists to prevent, and the
    // one this file's own header anticipated ("`returned_in` after an M40
    // return"). An operator may still add their own `returned_in` reasons.
    key: "customer_return",
    kind: "returned_in",
    name: "Customer return",
    isSystem: true,
    since: "M38",
  },
  {
    key: "faulty_to_supplier",
    kind: "returned_to_supplier",
    name: "Returned to supplier as faulty",
    isSystem: false,
    since: "M38",
  },
  // SYSTEM since M40 T40.1e, for the same reason as `customer_return` above:
  // a damaged return is WITHDRAWN from stock under this reason (D40.3), written
  // by code rather than chosen by an operator.
  { key: "damaged", kind: "written_off", name: "Damaged", isSystem: true, since: "M38" },
  { key: "lost", kind: "written_off", name: "Lost", isSystem: false, since: "M38" },
  { key: "stolen", kind: "written_off", name: "Stolen", isSystem: false, since: "M38" },
  {
    key: "stocktake",
    kind: "adjustment",
    name: "Stocktake correction",
    // SYSTEM since M67 T67.4: a stocktake's adjusting movements are written by
    // code under this key, so a shop that renamed or deleted it would break
    // completing a count — the same reasoning `customer_return` carries, and
    // the reason AC 4 asks for a stocktake reason that EXISTS rather than one
    // improvised per row.
    isSystem: true,
    since: "M38",
  },
  {
    // M67 T67.2 AC 5 — a cost is corrected by a compensating PAIR, never by an
    // edit: one movement reversing the receipt and one re-receiving it at the
    // corrected cost. Written by code, so it is system.
    key: "cost_correction",
    kind: "adjustment",
    name: "Cost correction",
    isSystem: true,
    since: "M67",
  },
  {
    // F-473: the figure an operator corrects by hand. The system's own
    // adjustments (a count, a reconciliation) are written by documents and are
    // refused on a hand-written movement, so the kind needs a reason of its own.
    key: "correction",
    kind: "adjustment",
    name: "Manual correction",
    isSystem: false,
    since: "#8",
  },
  {
    // #132: a transfer between two stock locations writes a pair of movements
    // under this reason, one out and one in, with the document that joins them.
    key: "transfer",
    kind: "adjustment",
    name: "Transfer between locations",
    isSystem: true,
    since: "#132",
  },
] as const satisfies readonly StockReasonDefinition[];

/** The reason keys code may name. */
export type SystemStockReason = Extract<(typeof STOCK_REASONS)[number], { isSystem: true }>["key"];

export function reasonDefinition(key: string): StockReasonDefinition | undefined {
  return STOCK_REASONS.find((r) => r.key === key);
}
