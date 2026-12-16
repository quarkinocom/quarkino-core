import type { MoneyCurrency } from "../../lib/money/money.js";
import type { TaxComponentAmount, ShippingTaxBasis } from "../commerce/tax/compute.js";
import type { TaxContext, TaxSnapshot } from "../commerce/tax/tax-context.service.js";
import type { PriceContext } from "../catalog/price-resolver.js";

/**
 * The order's frozen rules (M29 T29.14) — pure.
 *
 * An order is a legal document, and the shop it was placed in will not stay
 * still: rates change, a campaign ends, a customer leaves a price list, the
 * seller's establishment moves. Reprinting the invoice a year later, or
 * refunding half of it, must reproduce the numbers it was placed with. So the
 * order carries the rules rather than pointing at them.
 *
 * The blob is **versioned** because it will be read by code that does not exist
 * yet. A reader that meets a version it does not know falls back to the stored
 * totals rather than guessing.
 */

export const ORDER_RULES_SNAPSHOT_VERSION = 1;

/** Which rulebook version one code was redeemed under, and how sure we are. */
export interface CouponRedemptionBasis {
  code: string;
  /** The version the discount was decided under; null when none existed. */
  rulebookVersionId: string | null;
  /** `frozen` — recorded at application. `fallback` — resolved live. */
  basis: "frozen" | "fallback" | "unfrozen";
}

export interface OrderRulesSnapshot {
  version: number;
  at: string;
  currency: {
    code: string;
    minorUnit: number;
    symbol: string;
    symbolPosition: "BEFORE" | "AFTER";
  };
  /** How money was decided: the behaviour, the rounding, the bases. */
  money: {
    taxBehavior: TaxContext["behavior"];
    rounding: TaxContext["rounding"];
    discountTreatment: TaxContext["discountTreatment"];
    shippingBasis: ShippingTaxBasis;
    defaultTaxClassKey: string | null;
  };
  /**
   * The whole place-of-supply / treatment / rate reasoning (T29.8), of the
   * supply the order is: the goods' where it holds goods, and otherwise the
   * supply its lines were taxed as (#1316). Until then it was the goods'
   * whatever the order sold, so a download read as a physical supply.
   */
  tax: TaxSnapshot;
  /**
   * Every supply a MIXED order was taxed as (#1316): its own reasoning and its
   * own share of the money, in the order's line order, summing to the order.
   * A bag and a download in one order are two supplies in two places, and a
   * return or an auditor asks about each.
   *
   * Absent on an order taxed as one supply, where `tax` and the order's own
   * totals already say all of it, and on every order placed before this.
   * Additive, so the version is not bumped (see `couponVersions`).
   */
  supplies?: OrderSupplySnapshot[];
  /** What decided the PRICES, as opposed to the tax on them. */
  pricing: {
    priceListId: string | null;
    customerGroupKey: string | null;
    /** Keys of the campaigns in force when the order was quoted. */
    campaignKeys: string[];
    /** Whether the amounts came from a converted display currency. */
    baseCurrencyCode: string;
  };
  /** The workflow revision the order was created under (T29.13). */
  workflowVersion: number;
  /** The codes applied, for the invoice line and the redemption audit. */
  couponCodes: string[];
  /**
   * WHICH rules each code was redeemed under (M55 T55.4b, #687).
   *
   * The money was already frozen; the reasoning behind it was not, so editing a
   * live coupon rewrote the explanation of every order it had ever discounted.
   * This is the pointer that makes a past discount explainable.
   *
   * `basis` is what keeps it honest for orders placed before this existed:
   * `frozen` means the version was recorded at application, `fallback` means it
   * was resolved live at checkout because nothing had been recorded. A figure
   * derived from a fallback is LABELLED, never presented as frozen (AC5).
   *
   * The snapshot `version` is deliberately NOT bumped for this. The field is
   * additive, and `ORDER_RULES_SNAPSHOT_VERSION`'s contract is that an unknown
   * version falls back to stored totals — so a new version would make every
   * existing order fall back rather than read fine. A v1 reader ignores a field
   * it does not know, which is the whole reason adding one is safe.
   */
  couponVersions?: CouponRedemptionBasis[];
  /**
   * How the shipping fee was decided (T29.21): the method, the zone that priced
   * it, the rule types that contributed, and the resulting fee. Reprinting an
   * old invoice reproduces the fee without consulting live rules (AC14). Absent
   * for an order that shipped nothing.
   */
  shipping?: ShippingDecision;

  /**
   * What an OPERATOR decided, as opposed to what the rules did (M39 T39.3a
   * AC4). Absent on every order nobody negotiated.
   *
   * Frozen here for the same reason the rates are: an invoice reprinted a year
   * later has to explain itself, and "why is this €100 less than the catalogue"
   * is exactly the question a discretionary discount raises. The reasons travel
   * with the amounts, because an amount without one explains nothing.
   */
  discretionary?: DiscretionaryPricing;
}

/** One supply of a mixed order: why it was taxed as it was, and how much of the order it is. */
export interface OrderSupplySnapshot {
  supplyKind: TaxSnapshot["supplyKind"];
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  breakdown: TaxComponentAmount[];
  tax: TaxSnapshot;
}

/** An operator's own money decisions, frozen onto the order (M39 T39.3a). */
export interface DiscretionaryPricing {
  /** The order-level adjustment, resolved to minor units when it was applied. */
  manualDiscountMinor: number;
  manualDiscountReason: string | null;
  /** One entry per line whose price was agreed rather than published. */
  overrides: {
    lineId: string;
    /** What the catalogue said. */
    fromMinor: number;
    /** What was agreed. */
    toMinor: number;
    reason: string | null;
  }[];
}

/** The frozen shipping decision (T29.21). */
export interface ShippingDecision {
  methodKey: string;
  zoneKey: string | null;
  appliedRules: string[];
  amountMinor: number;
  taxClassKey?: string;
}

export interface BuildOrderRulesSnapshotInput {
  currency: MoneyCurrency;
  taxContext: TaxContext | null;
  /** The supplies of a mixed order (#1316); absent or one, nothing is recorded. */
  supplies?: OrderSupplySnapshot[] | null;
  priceContext: Pick<PriceContext, "priceListId" | "group" | "campaigns" | "baseCurrency">;
  shippingBasis: ShippingTaxBasis;
  workflowVersion: number;
  couponCodes: string[];
  couponVersions?: CouponRedemptionBasis[] | null;
  shipping?: ShippingDecision | null;
  discretionary?: DiscretionaryPricing | null;
  at?: Date;
}

export function buildOrderRulesSnapshot(
  input: BuildOrderRulesSnapshotInput,
): OrderRulesSnapshot | null {
  // With no tax context there is nothing to freeze that the totals do not
  // already say. A `null` snapshot is honest; an empty one would not be.
  if (!input.taxContext) return null;

  const at = input.at ?? new Date();
  return {
    version: ORDER_RULES_SNAPSHOT_VERSION,
    at: at.toISOString(),
    currency: {
      code: input.currency.code,
      minorUnit: input.currency.minorUnit,
      symbol: input.currency.symbol ?? input.currency.code,
      symbolPosition: input.currency.symbolPosition ?? "BEFORE",
    },
    money: {
      taxBehavior: input.taxContext.behavior,
      rounding: input.taxContext.rounding,
      discountTreatment: input.taxContext.discountTreatment,
      shippingBasis: input.shippingBasis,
      defaultTaxClassKey: input.taxContext.defaultClassKey ?? null,
    },
    tax: input.taxContext.snapshot,
    ...(input.supplies && input.supplies.length > 1 ? { supplies: input.supplies } : {}),
    pricing: {
      priceListId: input.priceContext.priceListId ?? null,
      customerGroupKey: input.priceContext.group?.key ?? null,
      campaignKeys: (input.priceContext.campaigns ?? []).map((campaign) => campaign.key),
      baseCurrencyCode: input.priceContext.baseCurrency.code,
    },
    workflowVersion: input.workflowVersion,
    couponCodes: input.couponCodes,
    ...(input.couponVersions && input.couponVersions.length > 0
      ? { couponVersions: input.couponVersions }
      : {}),
    ...(input.shipping ? { shipping: input.shipping } : {}),
    ...(input.discretionary ? { discretionary: input.discretionary } : {}),
  };
}

/** Parse a stored blob, or null when it is absent or of an unknown version. */
export function readOrderRulesSnapshot(raw: unknown): OrderRulesSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<OrderRulesSnapshot>;
  if (candidate.version !== ORDER_RULES_SNAPSHOT_VERSION) return null;
  return candidate as OrderRulesSnapshot;
}

/** Parse the stored per-component tax split. */
export function readTaxBreakdown(raw: unknown): TaxComponentAmount[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is TaxComponentAmount =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as TaxComponentAmount).key === "string" &&
      typeof (item as TaxComponentAmount).amountMinor === "number",
  );
}

/**
 * The currency the order was charged in, from its snapshot. Falls back to the
 * stored code with a 2-decimal assumption only when there is no snapshot —
 * which is the pre-T29.14 case, and is why the fallback is explicit.
 */
export function currencyFromSnapshot(
  snapshot: OrderRulesSnapshot | null,
  storedCode: string,
): MoneyCurrency {
  if (snapshot) {
    return {
      code: snapshot.currency.code,
      minorUnit: snapshot.currency.minorUnit,
      symbol: snapshot.currency.symbol,
      symbolPosition: snapshot.currency.symbolPosition,
    };
  }
  return { code: storedCode, minorUnit: 2 };
}

/**
 * What the customer must be told about the tax treatment, as i18n keys: the
 * statutory reverse-charge, exemption or out-of-scope note of each supply the
 * order was taxed as (AC8, #1326). Read from the snapshot so an old invoice
 * keeps the notes it was issued with.
 */
export function taxNoteKeysFromSnapshot(snapshot: OrderRulesSnapshot | null): string[] {
  if (!snapshot) return [];
  const keys = (snapshot.supplies?.map((supply) => supply.tax) ?? [snapshot.tax]).map(
    (tax) => tax.treatment.noteKey,
  );
  return [...new Set(keys.filter((key): key is string => typeof key === "string" && key !== ""))];
}

/**
 * The same notes as the one value a document stores (`taxNoteKey`): the key,
 * or the keys of a mixed order separated by a space, which no key contains.
 * One column since before an order could need two notes; it is part of the
 * document's hash, so its name and its place stay.
 */
export function taxNoteKeyFromSnapshot(snapshot: OrderRulesSnapshot | null): string | null {
  const keys = taxNoteKeysFromSnapshot(snapshot);
  return keys.length > 0 ? keys.join(" ") : null;
}

/** The keys a stored `taxNoteKey` holds. */
export function taxNoteKeysOf(stored: string | null | undefined): string[] {
  return (stored ?? "").split(" ").filter((key) => key !== "");
}

/**
 * True when the sale, or a supply of it, was reverse-charged: the invoice
 * states it prominently.
 */
export function isReverseCharge(snapshot: OrderRulesSnapshot | null): boolean {
  if (!snapshot) return false;
  return (snapshot.supplies?.map((supply) => supply.tax) ?? [snapshot.tax]).some(
    (tax) => tax.treatment.reverseCharge === true,
  );
}

/**
 * The rates actually applied, grouped for the invoice's per-jurisdiction table
 * (AC9). The zone and the components come straight from the snapshot, so this
 * agrees with the tax report for the same period by construction.
 */
export function jurisdictionsFromSnapshot(snapshot: OrderRulesSnapshot | null): {
  countryCode: string | null;
  regionCode: string | null;
  zoneKey: string | null;
  components: { key: string; percent: number; kind: string }[];
}[] {
  if (!snapshot) return [];
  // A mixed order was taxed in as many places as it holds supplies (#1316),
  // and the table lists each once.
  const rows = (snapshot.supplies?.map((supply) => supply.tax) ?? [snapshot.tax]).flatMap(
    jurisdictionOf,
  );
  return rows.filter(
    (row, index) =>
      rows.findIndex(
        (other) =>
          other.countryCode === row.countryCode &&
          other.regionCode === row.regionCode &&
          other.zoneKey === row.zoneKey,
      ) === index,
  );
}

function jurisdictionOf(tax: TaxSnapshot): ReturnType<typeof jurisdictionsFromSnapshot> {
  const components = Object.values(tax.rates)
    .flat()
    .filter(
      (component, index, all) => all.findIndex((other) => other.key === component.key) === index,
    );
  if (components.length === 0) return [];
  return [
    {
      countryCode: tax.place.countryCode,
      regionCode: tax.place.regionCode,
      zoneKey: tax.zone.key,
      components: components.map((component) => ({
        key: component.key,
        percent: component.percent,
        kind: component.kind,
      })),
    },
  ];
}
