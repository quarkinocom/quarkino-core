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
  /**
   * The sum a "free over X" threshold is measured against, where the shop's
   * `shipping_free_threshold_basis` makes it differ from `subtotalMinor`
   * (after the codes' discount). Absent, the threshold reads `subtotalMinor`.
   */
  thresholdSubtotalMinor?: number;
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

/** What a number in a rule's config counts, so a form can say it beside the input. */
export const SHIPPING_RULE_UNITS = [
  "minor",
  "minor_per_kg",
  "grams",
  "mm",
  "basis_points",
  "items",
] as const;
export type ShippingRuleUnit = (typeof SHIPPING_RULE_UNITS)[number];

/** The kinds of value a rule's config holds. A `list` is a list of objects, with its own `fields`. */
export const SHIPPING_RULE_FIELD_TYPES = [
  "integer",
  "string",
  "string_list",
  "boolean",
  "list",
] as const;
export type ShippingRuleFieldType = (typeof SHIPPING_RULE_FIELD_TYPES)[number];

/** Where the values of a field come from; the descriptors' schema says which operation lists each. */
export const SHIPPING_RULE_SOURCES = [
  "productKinds",
  "entries",
  "countries",
  "regions",
  "customerGroups",
  "carriers",
  "currencies",
] as const;
export type ShippingRuleSource = (typeof SHIPPING_RULE_SOURCES)[number];

/**
 * One key of a rule's `config`, as the admin form and the guard see it — the
 * vocabulary of the notification channels' `configFields` and the sale rules'
 * fields. It describes what `validate` and the rule's own function read; a test
 * holds the two to each other, so a field cannot be declared and not read, nor
 * read and not declared.
 */
export interface ShippingRuleField {
  key: string;
  /** Message-catalogue key for the label. Nothing user-facing is hard-coded. */
  labelKey: string;
  type: ShippingRuleFieldType;
  /** `validate` refuses a config without it. A field of `atLeastOneOf` is not required alone. */
  required: boolean;
  unit?: ShippingRuleUnit;
  /**
   * On an amount: the key BESIDE it that holds its currency (#172). Left out of a
   * config, or not declared, the amount is in the order's currency.
   */
  currencyKey?: string;
  /**
   * Which list of the descriptors' `lists` (or which endpoint) supplies the values
   * of a `string_list`, so a form can offer a picker (#145): `productKinds` is
   * `lists.productKinds`; `entries` is the ids of the entries a product refers to
   * (its collection and brand entries), found with `GET /admin/entries`.
   */
  list?: "productKinds" | "entries";
  /**
   * What the values are the keys of, for a picker (#222): every source, `list`'s
   * two among them. Also on a single value (a carrier, a currency).
   */
  source?: ShippingRuleSource;
  /**
   * Which end of a band the number is, both ends included (#222): `min` and
   * `max` of a range, or `up_to`, the top of one item of an ordered list, whose
   * item without it is the open last one.
   */
  bound?: "min" | "max" | "up_to";
  /**
   * A value to start the input from (#222). Never applied by the server: the
   * field is required because only the operator can know the right one.
   */
  suggested?: number;
  /** The closed set of values, when the rule accepts nothing else. */
  options?: readonly string[];
  /** Only where the handler really refuses a value below or above it. */
  minimum?: number;
  maximum?: number;
  /** The fields of each item of a `list`. */
  fields?: readonly ShippingRuleField[];
}

export interface ShippingRuleHandler {
  type: string;
  kind: "gate" | "rate";
  /**
   * The keys of `config` the rule reads (see {@link ShippingRuleField}). Optional:
   * a rule a module contributes without it is listed with `fields: null`, and the
   * admin form falls back to a raw editor for it.
   */
  fields?: readonly ShippingRuleField[];
  /**
   * Keys of `fields` of which `validate` wants at least one (`oneOfInConfig`).
   * None of them is `required` alone.
   */
  atLeastOneOf?: readonly string[];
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
  /**
   * A rate rule that builds on the running fee of the rules before it (a surcharge, a waiver) rather
   * than setting the fee. The editor flags a rate rule that follows another and does neither (F-496).
   */
  buildsOnRunningFee?: boolean;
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
