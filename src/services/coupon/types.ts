import type { ConfigSpec, CouponRuleProblem } from "./rules/spec.js";

/**
 * Coupon engine types. The engine is a **pure, synchronous** function over an
 * injected `CouponContext` (clean core): anything that needs a DB round-trip —
 * order history, redemption counts, per-line brand/collections — is resolved
 * upstream and handed in as plain data. Adding a rule = registering a handler;
 * the engine core never changes.
 */

/** A rule as stored on the coupon: an ordered `{ type, config }`. */
export interface CouponRule {
  type: string;
  config: Record<string, unknown>;
}

/** One cart line, reduced to what a coupon rule can reason about. */
export interface CouponLine {
  productId: string;
  /** The whole line, at its quantity. */
  unitPriceCents: number;
  /** How many pieces the line is (F-138). */
  quantity: number;
  brandId: string | null;
  collectionIds: string[];
}

/** The (optional) signed-in customer. Guests are `null`. */
export interface CouponCustomer {
  id: string;
  isVip: boolean;
  tags: string[];
  /** The buyer's resolved customer-group key (M29 T29.10); server-resolved. */
  groupKey?: string;
}

/**
 * Everything the engine evaluates against. `hasPriorOrders`,
 * `couponGlobalRedemptions`, `couponCustomerRedemptions` and
 * `destinationCountry` are M6-backed: in M5 they carry safe defaults (no
 * orders, zero redemptions, no destination) so the code stays correct now and
 * simply becomes stricter once checkout/orders exist.
 */
export interface CouponContext {
  now: Date;
  currency: string; // "EUR"
  /**
   * Where the order is going, or null when nobody could say (#746).
   *
   * The comment here used to read "null in the cart (set at checkout, M6)". It
   * was never set at checkout, and the `COUNTRY` gate passed on null, so the
   * two comments agreed with each other and with nothing else. Null now means
   * REFUSED, in the gate and in `SHIP_TO_DIVISION` beside it: an unasked
   * question is not a passed one.
   */
  destinationCountry: string | null;
  lines: CouponLine[];
  subtotalCents: number; // full-cart subtotal (pre-discount)
  customer: CouponCustomer | null; // null for a guest
  hasPriorOrders: boolean; // FIRST_ORDER / NEW_CUSTOMER (false in M5)
  couponGlobalRedemptions: number; // USAGE_LIMIT.maxTotal
  couponCustomerRedemptions: number; // USAGE_LIMIT.maxPerCustomer / ONE_PER_CUSTOMER
  /**
   * The same two counts across EVERY code on the promotion (M55 T55.4d).
   *
   * `null` means no rule in this evaluation declared `scope: "rulebook"`, so
   * the counts were not taken — they cost two queries and a per-code limit does
   * not need them. A rule that reads them must treat `null` as "not counted"
   * and refuse, never as zero: an uncounted campaign-wide cap is how a limited
   * promotion silently becomes unlimited. `usesRulebookScope()` is the single
   * predicate that decides both whether they are taken and whether a rule may
   * expect them.
   */
  rulebookRedemptions: number | null;
  rulebookCustomerRedemptions: number | null;
  /**
   * Is the buyer inside the promotion's frozen audience (M55 T55.4e)?
   *
   * Resolved by the service in ONE indexed query and injected, so the engine
   * stays pure. `null` means the question was not asked — no `AUDIENCE` rule
   * was in force, or there is no signed-in customer to ask it about — and the
   * gate refuses on `null` for the reason the campaign-wide counts do: an
   * audience nobody checked is an audience that admits everybody.
   */
  inAudience: boolean | null;
  /**
   * Where this order is going, as `/<rootId>/…/<ownId>/` — the destination's
   * place and every place containing it (M54 T54.7).
   *
   * Resolved by the service in ONE query and injected, so the engine stays
   * pure — the same seam `inAudience` and the campaign-wide counts use, and
   * for the same reason: a rule must be testable without a database.
   *
   * `null` means the question could not be answered — a guest, an account with
   * no address, or a cart read where no rule asked — and **the gate refuses on
   * `null`**. That is deliberate and it is the rule `inAudience` already
   * states: an unasked question is not a passed one. A destination gate that
   * admitted everybody when nobody had checked would be "free shipping to
   * Tehran" honoured for every address on earth, working perfectly for all of
   * them. Do not "fix" the refusal into a pass.
   */
  destinationDivisionPath: string | null;
}

/** The engine augments the context with the SCOPE-filtered eligible line set. */
export interface EvalContext extends CouponContext {
  eligibleLines: CouponLine[];
  eligibleSubtotalCents: number;
}

export interface GateResult {
  ok: boolean;
  /** English fallback reason (optional — the catalog en baseline is the source). */
  reason?: string;
  /** i18n catalog key the error handler / DTO layer localizes (M27 T27.8). */
  reasonKey?: string;
  /** Interpolation params for `reasonKey` (e.g. `{ amount }`, `{ count }`). */
  reasonParams?: Record<string, string | number>;
}

export interface EffectResult {
  /** Discount contributed by this effect, in cents (summed by the engine). */
  discountCents?: number;
  /** Caps the TOTAL discount (the engine applies the smallest cap). */
  capCents?: number;
  /** Waives the checkout shipping fee (honoured at checkout, M6). */
  freeShipping?: boolean;
  /** A complimentary piece to add (gift-with-purchase; wired at checkout, M6). */
  giftProductId?: string;
}

/**
 * A rule handler. GATE handlers implement `evaluate`; EFFECT handlers implement
 * `apply`. `validate` (optional) checks the stored config shape at admin
 * write-time. `scope` (optional, SCOPE only) filters the eligible line set.
 */
export interface CouponRuleHandler {
  type: string;
  kind: "gate" | "effect";
  /**
   * What this rule's config may contain (#828). REQUIRED, including the empty
   * object for a rule that takes none: the registry checks the payload against
   * it before `validate` runs, so an unrecognised key is a 400 rather than a
   * silently dropped restriction. Optional would have left the seven types that
   * declared nothing exactly as they were.
   */
  config: ConfigSpec;
  /**
   * The rule is kept for rules already stored and a new one is refused (#144):
   * the descriptor says so, and a coupon that carries one unchanged still saves.
   */
  legacy?: boolean;
  /**
   * Settings of which `validate` wants at least one (#172). None of them is
   * `required` alone, so a form cannot tell without this.
   */
  atLeastOneOf?: readonly string[];
  /** Pairs of settings of which the second must be later than the first, when both are given. */
  increasing?: readonly (readonly [string, string])[];
  /** Catalogue keys for the type's name and a sentence on what it does; derived from the type when absent. */
  labelKey?: string;
  descriptionKey?: string;
  /**
   * Cross-key checks the declaration cannot express — an inverted window, a
   * tier list, "at least one of these". Runs after `config` has been checked,
   * so it can assume every key it reads is present and of the right type.
   *
   * A problem names a message key (#222). A plain sentence is still taken, and
   * shown as written in every language.
   */
  validate?(config: Record<string, unknown>): CouponRuleProblem | string | null;
  evaluate?(config: Record<string, unknown>, ctx: EvalContext): GateResult;
  apply?(config: Record<string, unknown>, ctx: EvalContext): EffectResult;
  scope?(config: Record<string, unknown>, lines: CouponLine[]): CouponLine[];
}

export interface CouponEvaluation {
  eligible: boolean;
  /** English fallback reason for an ineligible coupon (optional). */
  reason?: string;
  /** i18n catalog key + params for the ineligibility reason (M27 T27.8). */
  reasonKey?: string;
  reasonParams?: Record<string, string | number>;
  discountCents: number;
  freeShipping: boolean;
  giftProductIds: string[];
}
