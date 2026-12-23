import { evaluateCoupon } from "./engine.js";
import { findDefaultAddressForUser } from "../../repositories/account/address.repository.js";
import { findDivision } from "../../repositories/geo/division.repository.js";
import { descendantPrefix } from "../tree/materialized-path.js";
import {
  usesAudience,
  usesDestinationDivision,
  usesDestinationCountry,
  usesRulebookScope,
} from "./rules/gates.js";
import { isInAudience, readFrozenAudience } from "./audience.js";
import {
  findCouponByCodeInOrganization,
  findCouponById,
} from "../../repositories/coupon/coupon.repository.js";
import {
  findPublishedVersion,
  findRulebookVersionById,
} from "../../repositories/coupon/coupon-rulebook.repository.js";
import {
  addCartCoupon,
  findCartById,
  findOutgoingReferences,
  findProductEntriesByIds,
  removeCartCoupons,
  type CartWithLines,
} from "../../repositories/cart/cart.repository.js";
import { resolveCustomerGroup } from "../commerce/customer-group.service.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import { getReservationConfig } from "../commerce/commerce-settings.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { hasPaidOrderForUser } from "../../repositories/order/order.repository.js";
import {
  countRedemptionsForCoupon,
  countRedemptionsForCouponAndUser,
  countRedemptionsForRulebook,
  countRedemptionsForRulebookAndUser,
} from "../../repositories/coupon/redemption.repository.js";
import { resolveActiveLines, type ResolvedCartLine } from "../cart/cart-lines.js";
import { buildPriceContext } from "../catalog/price.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import type { CouponContext, CouponCustomer, CouponLine, CouponRule } from "./types.js";
import { writeReasonParams } from "./reason-params.js";

/**
 * Coupons on a cart (M5, made plural in M29 T29.12).
 *
 * A cart may now carry up to `coupons_max_per_cart` codes, and the rule that
 * makes several codes safe is **sequential application**: each code is
 * evaluated against the cart as the codes before it have already left it. Two
 * 50% codes therefore leave a quarter of the price standing, not nothing, and
 * no combination can reach below zero — the same compounding the campaign
 * resolver uses, so the two behave alike.
 *
 * The order is the customer's own (`appliedAt`, then coupon id to break a tie),
 * which is what makes a multi-coupon total reproducible: the same cart with the
 * same codes always produces the same number.
 */

type CouponRow = NonNullable<Awaited<ReturnType<typeof findCouponById>>>;

/**
 * What a coupon evaluation needs to know about the thing carrying the codes
 * (M39 T39.1f).
 *
 * Three facts, and none of them is "a cart": who the buyer is, which
 * organisation the basket belongs to, and which codes are attached in what
 * order. A `CartWithLines` satisfies this structurally, so the storefront path
 * is unchanged; a DRAFT ORDER at the desk satisfies it too, which is what stops
 * the desk needing a second coupon engine that would disagree with this one
 * about what a code is worth.
 */
export interface CouponSubject {
  userId: string | null;
  organizationId: string;
  /**
   * In application order — the order that makes a multi-code total
   * reproducible. Each carries the rulebook version recorded when the code was
   * applied (M55 T55.4b); `null`/absent on anything attached before this
   * existed, which is the case AC5 requires to be LABELLED rather than guessed.
   */
  coupons: readonly {
    couponId: string;
    rulebookVersionId?: string | null;
    /**
     * When the code was applied. A recorded version is honoured only for as long as the basket holds
     * its pieces (`reserve_ttl_hours`); after that the current version is read (F-485). Absent, the
     * recorded version has no end (a desk draft).
     */
    appliedAt?: Date | null;
  }[];
}

async function loadCustomer(userId: string): Promise<CouponCustomer | null> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") return null;
  const meta = (user.metadata ?? {}) as Record<string, unknown>;
  const tags = Array.isArray(meta.tags)
    ? meta.tags.filter((t): t is string => typeof t === "string")
    : [];
  const isVip = meta.vip === true || tags.includes("vip");
  // The group is resolved from the user id, never from anything the request
  // carries — a coupon gate on a group cannot be talked into passing.
  const group = await resolveCustomerGroup(user.id);
  return { id: user.id, isVip, tags, groupKey: group.key };
}

/** The per-cart facts every coupon in one evaluation pass shares. */
interface CartCouponFacts {
  currency: string;
  customer: CouponCustomer | null;
  hasPriorOrders: boolean;
  brandByProduct: Map<string, string | null>;
  collectionsByProduct: Map<string, string[]>;
}

/**
 * Everything the engine needs that does not depend on WHICH coupon is being
 * evaluated — loaded once per cart read, so a second code costs two counter
 * queries rather than a second full context build.
 */
async function loadCartFacts(
  subject: CouponSubject,
  lines: ResolvedCartLine[],
  currency: string,
): Promise<CartCouponFacts> {
  const productIds = lines.map((l) => l.productId);
  const [products, edges] = await Promise.all([
    findProductEntriesByIds(productIds),
    findOutgoingReferences(productIds),
  ]);

  const brandByProduct = new Map<string, string | null>();
  for (const p of products) {
    const brand = (p.data as { brand?: unknown } | null)?.brand;
    brandByProduct.set(p.id, typeof brand === "string" ? brand : null);
  }
  const collectionsByProduct = new Map<string, string[]>();
  for (const e of edges) {
    const list = collectionsByProduct.get(e.fromEntryId) ?? [];
    list.push(e.toEntryId);
    collectionsByProduct.set(e.fromEntryId, list);
  }

  return {
    currency,
    customer: subject.userId ? await loadCustomer(subject.userId) : null,
    hasPriorOrders: subject.userId ? await hasPaidOrderForUser(subject.userId) : false,
    brandByProduct,
    collectionsByProduct,
  };
}

/**
 * Where the order is going, as far as anybody knows yet (M54 T54.7).
 *
 * A cart has no address column, so the caller says what it knows: the order
 * desk knows the draft's `shipTo`, and a signed-in storefront cart falls back
 * to the buyer's DEFAULT address, which is the one checkout pre-fills. A guest
 * knows nothing, and that is `null` — which the destination gate REFUSES on,
 * not passes.
 */
export interface CouponDestination {
  divisionId?: string | null;
  /** The ISO 3166 code the order ships to, for the `COUNTRY` gate (#746). */
  countryCode?: string | null;
}

/**
 * The destination's place and every place containing it, or null.
 *
 * ONE query, and only when a rule asked for it — the same discipline the
 * campaign-wide counts follow, and for the same reason: a gate comparing itself
 * against something nobody resolved is the failure mode that leaves every code
 * working.
 */
async function resolveDestinationPath(
  rules: readonly CouponRule[],
  subject: CouponSubject,
  destination: CouponDestination | undefined,
): Promise<string | null> {
  if (!usesDestinationDivision(rules)) return null;
  let divisionId = destination?.divisionId ?? null;
  if (!divisionId && subject.userId) {
    const fallback = await findDefaultAddressForUser(subject.userId);
    divisionId = fallback?.divisionId ?? null;
  }
  if (!divisionId) return null;
  const division = await findDivision(divisionId);
  // A place curated away leaves the path null, and the gate refuses — the
  // declared answer to T54.7 AC 5. See `division-admin.service.ts`, which
  // refuses to delete a place a published promotion names, so this is the
  // second wall rather than the first.
  return division ? descendantPrefix(division) : null;
}

/**
 * The destination's country, or null (#746).
 *
 * Deliberately the same shape as {@link resolveDestinationPath} beside it: one
 * query, and only when a rule asked for one. The fallback is the same too — the
 * caller's stated destination first, then a signed-in buyer's DEFAULT address,
 * which is the one checkout pre-fills. A guest with no address resolves to null
 * and the gate refuses, which is the change #746 is.
 *
 * The SHIPPING address answers the question, not the billing address and not the
 * account's country. A country-restricted promotion is about where the goods
 * go: "free shipping to Italy" is a claim about a parcel's destination, and a
 * buyer paying from one country to an address in another is the ordinary case
 * this has to get right rather than an edge one.
 */
async function resolveDestinationCountry(
  rules: readonly CouponRule[],
  subject: CouponSubject,
  destination: CouponDestination | undefined,
): Promise<string | null> {
  if (!usesDestinationCountry(rules)) return null;
  const stated = destination?.countryCode?.trim();
  if (stated) return stated.toUpperCase();
  if (!subject.userId) return null;
  const fallback = await findDefaultAddressForUser(subject.userId);
  return fallback?.countryCode?.trim().toUpperCase() ?? null;
}

/** Assembles the evaluation context for one coupon against a (reduced) cart. */
async function buildContext(
  coupon: CouponRow,
  subject: CouponSubject,
  lines: ResolvedCartLine[],
  facts: CartCouponFacts,
  rules: readonly CouponRule[],
  audience: unknown,
  destination: CouponDestination | undefined,
): Promise<CouponContext> {
  const campaignWide = usesRulebookScope(rules);
  // ONE query, once per coupon evaluation and never per line (AC6) — and only
  // when a rule gates on it. Resolved here rather than in the engine because
  // the engine is pure over injected data, which is what lets a rule be tested
  // without a database.
  const frozenAudience = usesAudience(rules) ? readFrozenAudience(audience) : null;
  const inAudience =
    frozenAudience && subject.userId
      ? await isInAudience(frozenAudience.query, subject.userId)
      : null;

  const couponLines: CouponLine[] = lines.map((l) => ({
    productId: l.productId,
    // The whole line, as `CouponLine` defines it: a unit price here made a line
    // of three count as one in every threshold and percentage (P0-1).
    unitPriceCents: l.lineTotalMinor,
    quantity: l.quantity,
    brandId: facts.brandByProduct.get(l.productId) ?? null,
    collectionIds: facts.collectionsByProduct.get(l.productId) ?? [],
  }));

  return {
    now: new Date(),
    // The transaction currency the cart is actually priced in (T29.12) — no
    // longer a hard-coded "EUR", so a CURRENCY gate is decided by data.
    currency: facts.currency,
    lines: couponLines,
    subtotalCents: couponLines.reduce((sum, l) => sum + l.unitPriceCents, 0),
    customer: facts.customer,
    // Order-history-backed ports (M6): FIRST_ORDER / USAGE_LIMIT counts read from
    // PAID orders; a guest has no history.
    hasPriorOrders: facts.hasPriorOrders,
    // 🔴 FROM THE LEDGER, not from paid orders (#829, W3.10). Counted on the
    // ROW rather than on the code string, which is what lets a claim take the
    // same decision under a lock — and it is also why a deleted-and-recreated
    // code no longer inherits the old one's redemptions.
    //
    // HELD counts here too, so a checkout in flight is already spoken for. That
    // is the change an operator will notice, and the `expire_unpaid` sweep is
    // what keeps it from being a leak.
    couponGlobalRedemptions: await countRedemptionsForCoupon(coupon.id),
    couponCustomerRedemptions: subject.userId
      ? await countRedemptionsForCouponAndUser(coupon.id, subject.userId)
      : 0,
    // Two more queries, and only when a rule asked for them (M55 T55.4d). The
    // condition is the rules' OWN predicate rather than a second reading of the
    // config here: a campaign-wide cap comparing itself against a count nobody
    // took is the one failure mode that would leave every code working.
    rulebookRedemptions: campaignWide ? await countRedemptionsForRulebook(coupon.rulebookId) : null,
    rulebookCustomerRedemptions:
      campaignWide && subject.userId
        ? await countRedemptionsForRulebookAndUser(coupon.rulebookId, subject.userId)
        : null,
    inAudience,
    destinationDivisionPath: await resolveDestinationPath(rules, subject, destination),
    destinationCountry: await resolveDestinationCountry(rules, subject, destination),
  };
}

function asRules(value: unknown): CouponRule[] {
  return Array.isArray(value) ? (value as CouponRule[]) : [];
}

/** Where a code's rules came from — the frozen version, or a live fallback. */
export type RulesBasis = "frozen" | "fallback" | "unfrozen";

interface ResolvedRules {
  rules: CouponRule[];
  basis: RulesBasis;
  /** The version the rules were read from, when there was one. */
  rulebookVersionId: string | null;
  /**
   * The audience frozen with those rules (M55 T55.4e).
   *
   * Carried BESIDE the rules and read from the same row, so a code cannot be
   * judged by one version's rules against another version's audience — which
   * is what reading the audience separately would eventually allow.
   */
  audienceQuery: unknown;
}

/**
 * The rules this redemption is decided under (M55 T55.4b, #687).
 *
 * **The recorded version wins.** A publish after the code was applied reaches
 * nothing, which is the whole of #687: before this, editing a live coupon
 * silently rewrote the reasoning behind every order it had ever discounted.
 *
 * Three answers, and the third is the honest one rather than a hidden default:
 *
 * - `frozen` — a version was recorded and found. What the customer was quoted.
 * - `fallback` — nothing was recorded (the code was applied before this
 *   milestone), so the rulebook's CURRENT published version is used and the
 *   result says so. A figure derived from a fallback is labelled, never
 *   presented as frozen (AC5).
 * - `unfrozen` — a version was recorded and is gone. Treated as a code that
 *   stopped applying, the same answer the evaluation already gives a code it
 *   cannot find (AC8). It cannot happen — the order's key is `Restrict` — but a
 *   reader that assumed so would be assuming its own invariant.
 */
async function resolveRules(
  coupon: CouponRow,
  attached: { rulebookVersionId?: string | null; appliedAt?: Date | null },
  organizationId: string,
  holdMs: number,
): Promise<ResolvedRules> {
  // Recorded for a basket's lifetime, not for ever (F-485): an old basket is quoted the rules in
  // force now, and says so (`fallback`).
  const lapsed = attached.appliedAt != null && Date.now() - attached.appliedAt.getTime() > holdMs;
  if (attached.rulebookVersionId && !lapsed) {
    const version = await findRulebookVersionById(attached.rulebookVersionId, organizationId);
    if (!version)
      return {
        rules: [],
        basis: "unfrozen",
        rulebookVersionId: attached.rulebookVersionId,
        audienceQuery: null,
      };
    return {
      rules: asRules(version.rules),
      basis: "frozen",
      rulebookVersionId: version.id,
      audienceQuery: version.audienceQuery,
    };
  }
  const current = await findPublishedVersion(coupon.rulebookId, organizationId);
  if (current) {
    return {
      rules: asRules(current.rules),
      basis: "fallback",
      rulebookVersionId: current.id,
      audienceQuery: current.audienceQuery,
    };
  }
  // No published version at all: the coupon's own retained column is the last
  // thing left, and it is still a fallback rather than a freeze.
  return {
    rules: asRules(coupon.rules),
    basis: "fallback",
    rulebookVersionId: null,
    audienceQuery: null,
  };
}

/**
 * The cart as it stands after `remainingMinor` of its value is left: every line
 * scaled down proportionally, with `allocate` so the parts still sum exactly to
 * the remainder. This is what the *next* coupon in the chain evaluates against.
 */
function reduceLines(
  lines: ResolvedCartLine[],
  remainingMinor: number,
  currency: MoneyCurrency,
): ResolvedCartLine[] {
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0);
  if (subtotal === 0 || remainingMinor >= subtotal) return lines;
  const parts = Money.of(Math.max(0, remainingMinor), currency).allocate(
    lines.map((l) => l.lineTotalMinor),
  );
  return lines.map((line, i) => ({ ...line, lineTotalMinor: parts[i]?.amountMinor ?? 0 }));
}

export interface AppliedCoupon {
  couponId: string;
  couponCode: string;
  /** Author copy shown to the customer; localized by the read model (T28.8). */
  description: string | null;
  discountMinor: number;
  freeShipping: boolean;
  giftProductIds: string[];
  /** The version this discount was decided under, or null on a fallback. */
  rulebookVersionId: string | null;
  /** Whether that version was FROZEN at application, or resolved live (AC5). */
  rulesBasis: RulesBasis;
}

/** Why a code stopped applying. The DTO layer localizes the key (M27 T27.8). */
export interface DropReason {
  /** i18n catalog key for the drop reason; the DTO layer localizes it. */
  reasonKey: string;
  reasonParams?: Record<string, string | number>;
}

export interface DroppedCoupon extends DropReason {
  couponId: string;
  /** The code as the customer typed it, when the coupon still exists. */
  couponCode: string | null;
}

export interface CartDiscountResult {
  applied: AppliedCoupon[];
  dropped: DroppedCoupon[];
  /** Total taken off, already clamped to the cart's value. */
  discountMinor: number;
  freeShipping: boolean;
  giftProductIds: string[];
}

/**
 * Re-validates every code attached to a cart (never trust a stale discount) and
 * computes what each one takes off, in order. A code that is gone or no longer
 * eligible lands in `dropped` with its reason so the caller can detach it.
 */
export async function resolveCartDiscounts(
  subject: CouponSubject,
  lines: ResolvedCartLine[],
  currency: MoneyCurrency,
  destination?: CouponDestination,
): Promise<CartDiscountResult> {
  const empty: CartDiscountResult = {
    applied: [],
    dropped: [],
    discountMinor: 0,
    freeShipping: false,
    giftProductIds: [],
  };
  if (subject.coupons.length === 0) return empty;

  /*
   * 🔴 The feature is asked HERE, and the route gate is not enough (#839).
   *
   * Turning "Coupons & discounts" off used to remove the admin screens and
   * nothing else. Every code already in the database kept discounting baskets
   * and orders, on an instance whose operator had switched discounts off and no
   * longer had a panel to find them in — and the only lever left was
   * `coupons_max_per_cart: 0`, a sale rule nobody would connect with the
   * feature they had just turned off.
   *
   * A 404 on `POST /cart/coupon` closes the door and leaves the room full. This
   * is the read path every cart, desk draft and checkout total goes through, so
   * it is where the money actually stops.
   *
   * Dropped rather than silently unapplied, through the mechanism that already
   * exists for a code that stopped being eligible: a cart still listing a code
   * worth nothing is the confusing half of the same bug. The reason is the one
   * a vanished code gets — true from the customer's side, and it discloses
   * nothing about how the shop is configured.
   */
  if (!(await isFeatureEnabled("coupons"))) {
    return {
      ...empty,
      dropped: subject.coupons.map((attached) => ({
        couponId: attached.couponId,
        couponCode: null,
        reasonKey: "coupon.no_longer_available",
      })),
    };
  }

  const facts = await loadCartFacts(subject, lines, currency.code);
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0);
  let remaining = subtotal;
  // The time a basket holds its pieces and so its quoted rules (F-485).
  const holdMs = (await getReservationConfig(PRODUCT_TYPE_KEY)).ttlHours * 60 * 60 * 1000;

  const applied: AppliedCoupon[] = [];
  const dropped: DroppedCoupon[] = [];
  let freeShipping = false;
  const giftProductIds: string[] = [];

  for (const attached of subject.coupons) {
    // The BASKET's organisation, not an acting one — on the storefront there is
    // no admin, and at the desk the draft is still the thing that belongs
    // somewhere; the operator's acting context does not decide which shop's
    // codes are valid.
    const coupon = await findCouponById(attached.couponId, subject.organizationId);
    if (!coupon) {
      dropped.push({
        couponId: attached.couponId,
        couponCode: null,
        reasonKey: "coupon.no_longer_available",
      });
      continue;
    }

    const resolved = await resolveRules(coupon, attached, subject.organizationId, holdMs);
    if (resolved.basis === "unfrozen") {
      // The version this code was applied under is gone. Dropping it is the
      // SAME answer the loop gives a code it cannot find at all — and it is not
      // the same as evaluating an empty rulebook, which would apply the code
      // for nothing and leave the customer a line worth zero with no
      // explanation.
      dropped.push({
        couponId: coupon.id,
        couponCode: coupon.code,
        reasonKey: "coupon.no_longer_available",
      });
      continue;
    }
    const ctx = await buildContext(
      coupon,
      subject,
      reduceLines(lines, remaining, currency),
      facts,
      resolved.rules,
      resolved.audienceQuery,
      destination,
    );
    const result = evaluateCoupon({ isActive: coupon.isActive, rules: resolved.rules }, ctx);
    if (!result.eligible) {
      dropped.push({
        couponId: coupon.id,
        couponCode: coupon.code,
        reasonKey: result.reasonKey ?? "coupon.no_longer_eligible",
        ...(result.reasonParams
          ? { reasonParams: await writeReasonParams(result.reasonParams, currency.code) }
          : {}),
      });
      continue;
    }

    // Nothing may take off more than is left — the clamp is what makes any
    // number of codes safe, however they were configured.
    const discountMinor = Math.min(result.discountCents, remaining);
    remaining -= discountMinor;
    if (result.freeShipping) freeShipping = true;
    giftProductIds.push(...result.giftProductIds);
    applied.push({
      couponId: coupon.id,
      couponCode: coupon.code,
      description: coupon.description,
      discountMinor,
      freeShipping: result.freeShipping,
      giftProductIds: result.giftProductIds,
      rulebookVersionId: resolved.rulebookVersionId,
      rulesBasis: resolved.basis,
    });
  }

  return {
    applied,
    dropped,
    discountMinor: subtotal - remaining,
    freeShipping,
    giftProductIds,
  };
}

/** How many codes this shop lets one cart carry (`0` turns codes off). */
export async function maxCouponsPerCart(): Promise<number> {
  const { values } = await resolveSaleRules(PRODUCT_TYPE_KEY);
  const raw = values.coupons_max_per_cart;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 1;
}

/**
 * Applies a code to a cart: finds it (case-insensitive), checks it against the
 * shop's per-cart limit, evaluates it **against the cart as the codes already
 * on it leave it**, and — if eligible — attaches it. An unknown/inactive code,
 * one that is over the limit, or an ineligible one throws a 422 carrying the
 * reason; nothing is attached.
 */
export async function applyCouponToCart(cart: CartWithLines, code: string): Promise<CartWithLines> {
  const max = await maxCouponsPerCart();
  if (max === 0) {
    throw new ValidationError(
      { code: "coupon.codes_disabled" },
      { messageKey: "coupon.codes_disabled" },
    );
  }

  // The BASKET's organisation (#1076). Another organisation's code is not
  // found here — the same answer, byte for byte, an unknown code gets — rather
  // than attached, judged under that shop's rules, and dropped on the next read.
  const coupon = await findCouponByCodeInOrganization(code, cart.organizationId);
  if (!coupon || !coupon.isActive) {
    throw new ValidationError(
      { code: "coupon.code_invalid" },
      { messageKey: "coupon.code_invalid" },
    );
  }
  if (cart.coupons.some((row) => row.couponId === coupon.id)) {
    throw new ValidationError(
      { code: "coupon.already_applied" },
      { messageKey: "coupon.already_applied" },
    );
  }
  if (cart.coupons.length >= max) {
    throw new ValidationError(
      { code: "coupon.max_per_cart" },
      { messageKey: "coupon.max_per_cart", params: { max } },
    );
  }

  // The new code is judged in the world it will live in: after the codes
  // already attached have taken their share. Otherwise a code could pass here
  // on a €500 subtotal and fail on the next read against the €50 left.
  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: cart.userId });
  const { lines } = await resolveActiveLines(cart, priceCtx);
  const existing = await resolveCartDiscounts(cart, lines, priceCtx.currency);
  const facts = await loadCartFacts(cart, lines, priceCtx.currency.code);
  const subtotal = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0);
  // Resolved ONCE and recorded, so the code is judged now under exactly the
  // version it will keep being judged under (AC1). Reading it here and again at
  // evaluation would be two answers to one question.
  //
  // Resolved BEFORE the context is built, because the rules decide whether the
  // campaign-wide counts are worth taking (T55.4d).
  const inForce = await findPublishedVersion(coupon.rulebookId, cart.organizationId);
  const rules = inForce ? asRules(inForce.rules) : asRules(coupon.rules);
  const ctx = await buildContext(
    coupon,
    cart,
    reduceLines(lines, subtotal - existing.discountMinor, priceCtx.currency),
    facts,
    rules,
    inForce?.audienceQuery ?? null,
    // No explicit destination on the apply path: the buyer's default address is
    // the best answer a cart has, and `resolveDestinationPath` falls back to it.
    undefined,
  );

  const result = evaluateCoupon({ isActive: true, rules }, ctx);
  if (!result.eligible) {
    const messageKey = result.reasonKey ?? "coupon.not_eligible_cart";
    throw new ValidationError(
      { code: messageKey },
      { messageKey, params: await writeReasonParams(result.reasonParams, priceCtx.currency.code) },
    );
  }

  await addCartCoupon(cart.id, coupon.id, inForce?.id ?? null);
  return reloadCart(cart.id);
}

/**
 * Detaches one code, or every code when none is named. An unknown code is a
 * 404 rather than a silent no-op — and, crucially, never a "remove them all":
 * a typo in the path must not empty the customer's codes.
 */
export async function removeCouponFromCart(
  cart: CartWithLines,
  code?: string,
): Promise<CartWithLines> {
  if (code === undefined) {
    await removeCartCoupons(cart.id);
    return reloadCart(cart.id);
  }
  const coupon = await findCouponByCodeInOrganization(code, cart.organizationId);
  if (!coupon || !cart.coupons.some((row) => row.couponId === coupon.id)) {
    throw new NotFoundError({ messageKey: "coupon.not_found" });
  }
  await removeCartCoupons(cart.id, coupon.id);
  return reloadCart(cart.id);
}

async function reloadCart(cartId: string): Promise<CartWithLines> {
  const cart = await findCartById(cartId);
  if (!cart) throw new NotFoundError({ messageKey: "cart.not_found" });
  return cart;
}
