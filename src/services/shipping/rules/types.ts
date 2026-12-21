import type { MoneyCurrency } from "../../../lib/money/money.js";

/**
 * The shipping rule engine (M29 T29.21) — a **pure, synchronous** function over
 * an injected context, in the coupon engine's handwriting. Anything that needs
 * a DB round-trip (the zone, the exchange rate, the line weights) is resolved
 * upstream and handed in as plain data, so adding a rule is a new handler that
 * a module contributes (M72 T72.4) — the engine core never changes.
 *
 * Two kinds of rule, mirroring the coupon engine:
 *  - **gate** — decides whether the method is offered AT ALL. Any failing gate
 *    makes the method unavailable, with a reason.
 *  - **rate** — contributes to the fee. Rate rules compose in authored order;
 *    a method with no rate rule falls back to its per-zone `ShippingRate` row.
 */

/** A rule as stored on the method: an ordered `{ type, config }`. */
export interface ShippingRule {
  type: string;
  config: Record<string, unknown>;
}

/** One basket line, reduced to what a shipping rule can reason about. */
export interface ShippingLine {
  productId: string;
  quantity: number;
  unitPriceMinor: number;
  /** Grams; absent on the entry ⇒ 0, never a crash (T29.21). */
  weightGrams: number;
  /** Millimetres; absent ⇒ 0. */
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /**
   * Whether this product must not be dropped (M67 T67.5, D67.4a). Read from the
   * entry's `shipping` field group like every other shipping attribute — the
   * `ProductUnit.fragile` column it used to live on is retired, because a flag
   * this context could not reach was a flag no rule could use.
   */
  fragile: boolean;
  /** For category gates. */
  collectionIds: string[];
  /** `PHYSICAL` | `DIGITAL` | `SERVICE`. */
  kind: string;
}

/** Everything a rule evaluates against — all resolved upstream. */
export interface ShippingQuoteContext {
  /** The order currency; the produced fee is expressed in this. */
  currency: MoneyCurrency;
  /** The destination, already parsed. */
  destination: {
    countryCode: string;
    regionCode: string | null;
    postcode: string | null;
  };
  lines: ShippingLine[];
  /** Full-basket subtotal in `currency` minor units (pre-shipping). */
  subtotalMinor: number;
  /** The buyer's resolved customer-group key, when signed in. */
  customerGroupKey: string | null;
  /**
   * Converts a foreign-currency amount into `currency`. Injected so the engine
   * stays pure: the caller wires in the T29.1 rate registry. See
   * {@link Conversion} for the three things it can answer.
   */
  convert: (amountMinor: number, from: string) => Conversion;
  /**
   * A carrier's live quote for THIS pass, resolved upstream (T29.23) since the
   * engine is pure/sync and a provider call is async. Injected by the offers
   * resolver: a value prices the `provider_quote` rule; `null` means the carrier
   * is unavailable (the rule then makes the method unavailable, not €0);
   * `undefined` means no carrier was resolved for this pass.
   */
  carrierQuote?: { amountMinor: number; currency: string } | null;
}

/**
 * What converting one foreign-currency amount produced (#1087).
 *
 * Three cases, and the point is that they are three: the same currency (exact);
 * converted at a stored rate observation (a courtesy figure, and WHEN the rate
 * was observed — nothing applies a maximum age, so the age is the only thing a
 * reader has to judge it by); and no rate at all. The last used to be
 * `{ amountMinor, approximate: true }`, the same value as a conversion — a fee
 * denominated in a currency nobody named, reading exactly like an ordinary one.
 */
export type Conversion =
  | { amountMinor: number; approximate: false }
  | { amountMinor: number; approximate: true; rateUsedAt: Date }
  | { unconvertible: true; from: string };

export interface GateResult {
  ok: boolean;
  /** i18n catalog key for the refusal; the DTO layer localizes it. */
  reasonKey?: string;
  reasonParams?: Record<string, string | number>;
}

export interface RateResult {
  /** The fee this rule contributes, in the ORDER currency's minor units. */
  amountMinor: number;
  /** True when any part of the fee came from a converted foreign rate. */
  approximate?: boolean;
  /** When the rate observation that converted it was taken (#1087). */
  rateUsedAt?: Date;
  /**
   * Set when a rate rule cannot price the method and the method must therefore be
   * UNAVAILABLE, not €0 (T29.23 — a `provider_quote` with no live carrier). The
   * engine returns unavailable with this reason, mirroring a failing gate.
   */
  unavailable?: { reasonKey: string; reasonParams?: Record<string, string | number> };
}

/** Why a rule is refused: a message key, and the values its message names. */
export interface ShippingRuleProblem {
  readonly key: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

/** A key of the config that has to be there and to read as what it is. */
export const requiredInConfig = (field: string): ShippingRuleProblem => ({
  key: "shipping.rule_field_required",
  params: { field },
});

/** Two keys of the config of which at least one has to be there. */
export const oneOfInConfig = (first: string, second: string): ShippingRuleProblem => ({
  key: "shipping.rule_one_of_required",
  params: { first, second },
});

export interface ShippingRuleHandler {
  type: string;
  kind: "gate" | "rate";
  /**
   * What is wrong with the config, or null when nothing is.
   *
   * A problem names a message key of the declaring unit's catalogue and what it
   * interpolates (#96). A plain sentence is still taken, and shown as written
   * in every language.
   */
  validate?: (config: Record<string, unknown>) => ShippingRuleProblem | string | null;
  /** Present on gate rules. */
  evaluate?: (config: Record<string, unknown>, ctx: ShippingQuoteContext) => GateResult;
  /** Present on rate rules. `base` is the running fee from earlier rate rules. */
  rate?: (config: Record<string, unknown>, ctx: ShippingQuoteContext, base: number) => RateResult;
}

/** What `quoteShipping` returns for one method against one destination. */
export interface ShippingQuote {
  available: boolean;
  /** i18n keys explaining unavailability (empty when available). */
  reasons: { key: string; params?: Record<string, string | number> }[];
  amountMinor: number;
  currency: MoneyCurrency;
  approximate: boolean;
  /**
   * The OLDEST rate observation any part of the fee was converted at (#1087),
   * or null when nothing was converted. The oldest, because a fee is only as
   * current as its stalest input.
   */
  rateUsedAt: Date | null;
  /** The rule types that actually contributed a fee, in order — for the audit. */
  appliedRules: string[];
}
