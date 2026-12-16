/**
 * What kinds of thing move stock, and which way (M38 T38.3a).
 *
 * ## Kinds are code; reasons are data
 *
 * The distinction is the whole design, and the Quark precedent proves the
 * second half of it: `market_inventory_change_reasons` is a TABLE an operator
 * manages, and it has survived years of use. So "damaged" and "lost" are rows,
 * distinguishable without a deploy.
 *
 * The kinds themselves are not. An unbounded kind vocabulary makes reporting
 * meaningless — "how much did we write off this quarter" stops having an answer
 * the moment two operators invent two spellings of writing something off. Six
 * kinds, declared here, and a seventh needs a code change and the conversation
 * that comes with it.
 *
 * ## Every kind declares its sign
 *
 * A movement whose quantity contradicts its kind is refused. That is what stops
 * a "written off" movement quietly INCREASING stock — the mistake that turns a
 * ledger from an explanation into a second set of books. `adjustment` is the
 * one kind that may go either way, because a stocktake correction genuinely
 * does, and it is deliberately the only one.
 */

/** Which direction a kind's quantity may take. */
export type MovementSign = "in" | "out" | "either";

export interface MovementKindDefinition {
  /** Stable machine key, stored on every movement. */
  readonly key: string;
  /** Direction the quantity must take. */
  readonly sign: MovementSign;
  /** What this kind MEANS, so a seventh is not invented casually. */
  readonly meaning: string;
}

export const MOVEMENT_KINDS = [
  {
    key: "stock_in",
    sign: "in",
    meaning:
      "Goods arriving from outside: a delivery from a supplier, a piece bought in, an opening balance. The source is not modelled yet (IDEA-38.3).",
  },
  {
    key: "sold_out",
    sign: "out",
    meaning: "Goods leaving because a customer bought them. Written when a sale completes.",
  },
  {
    key: "returned_in",
    sign: "in",
    meaning:
      "A customer sent something back and it is sellable again. M40 decides whether a given return qualifies; this kind is what it writes when it does.",
  },
  {
    key: "returned_to_supplier",
    sign: "out",
    meaning: "Goods sent back where they came from — faulty, wrong, or unsold.",
  },
  {
    key: "written_off",
    sign: "out",
    meaning:
      "Goods that exist no more: damaged, lost, expired, stolen. WHICH of those is the reason, not the kind.",
  },
  {
    key: "adjustment",
    sign: "either",
    meaning:
      "A correction to make the figure match reality — a stocktake, or a compensating entry for an earlier mistake. The only kind that may go either way, because a count can be wrong in both directions.",
  },
] as const satisfies readonly MovementKindDefinition[];

/** The kind keys, as a union — an unknown kind is a compile error (AC5). */
export type MovementKind = (typeof MOVEMENT_KINDS)[number]["key"];

const BY_KEY = new Map<string, MovementKindDefinition>(MOVEMENT_KINDS.map((k) => [k.key, k]));

export function movementKind(key: string): MovementKindDefinition | undefined {
  return BY_KEY.get(key);
}

export function isMovementKind(key: string): key is MovementKind {
  return BY_KEY.has(key);
}

/**
 * Whether a quantity is allowed under a kind.
 *
 * Zero is refused for every kind, including `adjustment`: a movement of nothing
 * records that nothing happened, which is what NOT writing a row already says.
 */
export function signAllows(kind: MovementKindDefinition, quantity: number): boolean {
  if (quantity === 0) return false;
  if (kind.sign === "either") return true;
  return kind.sign === "in" ? quantity > 0 : quantity < 0;
}
