import { logger } from "../../../lib/logger.js";
import { listCountries } from "../../../repositories/reference/reference.repository.js";
import { resolveSaleRules } from "../sale-rules/resolve.js";
import { resolveCustomerGroup } from "../customer-group.service.js";
import type { ShippingTaxBasis, TaxRateSet } from "./compute.js";
import { getBuyerTaxStatus } from "./customer-tax.service.js";
import {
  DEFAULT_SUPPLY_KIND,
  resolvePlaceOfSupply,
  type DigitalEvidencePolicy,
  type PlaceOfSupply,
  type SupplyEvidence,
  type SupplyKind,
  type TaxAddressBasis,
} from "./place-of-supply.js";
import { resolveTaxRate, resolveTaxZone } from "./tax.service.js";
import {
  decideTaxTreatment,
  isConfirmedVatId,
  type BuyerTaxStatus,
  type TaxTreatment,
} from "./treatment.js";
import { orderComponents, type TaxAddress, type TaxBehavior, type TaxRounding } from "./types.js";

/**
 * The assembler (M29 T29.8): rules + addresses + buyer → everything
 * `computeTax` needs, plus the snapshot that explains the answer.
 *
 * This is the only place that knows how the pieces fit, which is why the money
 * paths that arrive in T29.12 and T29.14 will call one function and pass the
 * result straight through. Its two design commitments:
 *
 *  - **Nothing here decides anything by itself.** Place of supply, treatment
 *    and rate resolution are three pure modules; this composes them and reads
 *    the rules that parameterize them.
 *  - **A missing rate is never a crash.** A destination nobody configured
 *    resolves through the default zone, and if even that has no rate the
 *    components are empty (tax 0) and an ops warning is logged with the zone
 *    that was tried — a silently wrong number is the thing to avoid, not a
 *    checkout that stops.
 */

export interface TaxContextInput {
  /** The shop content type whose sale rules apply. */
  typeKey?: string;
  supplyKind?: SupplyKind;
  shipping?: TaxAddress | null;
  billing?: TaxAddress | null;
  /** Digital-supply evidence; defaults to whatever the addresses imply. */
  evidence?: SupplyEvidence;
  /** Where a service supplied in person is performed, when it is tied to a place (#1322). */
  performedAt?: TaxAddress | null;
  /** The signed-in buyer, when there is one. */
  userId?: string | null;
  /**
   * From the buyer's customer group. Left unset, the group is resolved from
   * `userId` (M29 T29.10) — pass it only to override, or when the caller has
   * already resolved the group and wants to save the query.
   */
  groupTaxExempt?: boolean;
  /** Every tax class the basket references, so one pass resolves them all. */
  classKeys?: string[];
  /** Injected clock — the rate in force and a certificate's expiry both use it. */
  at?: Date;
}

/** The frozen explanation stored on `Order.taxSnapshot`. */
export interface TaxSnapshot {
  at: string;
  supplyKind: SupplyKind;
  behavior: TaxBehavior;
  originCountry: string | null;
  place: {
    countryCode: string | null;
    regionCode: string | null;
    postcode: string | null;
    basisUsed: TaxAddressBasis;
    reason: PlaceOfSupply["reason"];
  };
  evidence: PlaceOfSupply["evidence"];
  zone: { key: string | null; level: string | null };
  treatment: {
    kind: TaxTreatment["kind"];
    reverseCharge: boolean;
    zeroRatedReason: string | null;
    /**
     * A zero-rated sale that kept its tax-inclusive price, by the shop's rule.
     * Present only when true, and what lets an edited order be computed again
     * the way it was placed (F-114).
     */
    keepsGross?: true;
    noteKey: string | null;
    exemptionReference: string | null;
    reverseChargeDenied: string | null;
    certificateExpired: boolean;
  };
  /** What was known about the buyer's VAT id at the time, masked. */
  buyer: {
    isBusiness: boolean;
    vatIdCountry: string | null;
    vatIdValid: boolean | null;
    vatIdSource: string | null;
    vatIdUnverified: boolean | null;
  };
  rates: Record<string, { key: string; percent: number; compound: boolean; kind: string }[]>;
}

export interface TaxContext {
  behavior: TaxBehavior;
  rounding: TaxRounding;
  discountTreatment: "before_tax" | "after_tax";
  shippingBasis: ShippingTaxBasis;
  defaultClassKey: string | undefined;
  place: PlaceOfSupply;
  /**
   * The address `rates` were actually resolved at (#953).
   *
   * Usually `place.address`, but NOT when a zero-rated sale has to be backed
   * out of a tax-inclusive price: then it is the seller's own establishment,
   * because the rate baked into the price is the seller's. Published because a
   * second caller that wants the same rate's metadata — the admin preview —
   * would otherwise have to re-derive that condition, and two copies of a
   * predicate are two things to keep in step. There is one expression below;
   * this is it.
   */
  ratesAddress: TaxAddress;
  treatment: TaxTreatment;
  buyer: BuyerTaxStatus;
  zoneKey: string | null;
  zoneLevel: string | null;
  rates: TaxRateSet;
  snapshot: TaxSnapshot;
}

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.find((option) => option === value) ?? fallback;
}

/**
 * The countries sharing the seller's tax union. Read from `Country.isEu`, which
 * makes the union a data question: an instance outside any tax union simply
 * marks nothing as EU and every foreign sale becomes an export.
 */
export async function loadUnionCountries(): Promise<ReadonlySet<string>> {
  const countries = await listCountries();
  return new Set(countries.filter((row) => row.isEu).map((row) => row.code.toUpperCase()));
}

/** Assemble everything a tax computation needs for one basket. */
export async function resolveTaxContext(input: TaxContextInput): Promise<TaxContext> {
  const at = input.at ?? new Date();
  const supplyKind = input.supplyKind ?? DEFAULT_SUPPLY_KIND;
  const groupTaxExempt =
    input.groupTaxExempt ?? (await resolveCustomerGroup(input.userId)).taxExempt;
  const [{ values }, buyer, union] = await Promise.all([
    resolveSaleRules(input.typeKey),
    getBuyerTaxStatus(input.userId, { groupTaxExempt }),
    loadUnionCountries(),
  ]);

  const behavior = oneOf(values.tax_behavior, ["NONE", "INCLUSIVE", "EXCLUSIVE"] as const, "NONE");
  const basis = oneOf(
    values.tax_address_basis,
    ["destination", "origin", "billing", "shipping"] as const,
    "destination",
  );
  const evidencePolicy = oneOf(
    values.tax_digital_evidence,
    ["require_two_matching", "prefer_billing"] as const satisfies readonly DigitalEvidencePolicy[],
    "require_two_matching",
  );
  const declaredOrigin =
    typeof values.tax_origin_country === "string" && values.tax_origin_country.trim().length === 2
      ? values.tax_origin_country.trim().toUpperCase()
      : null;

  // With no declared establishment the seller is, by definition, wherever the
  // customer is: every sale is domestic and nothing is zero-rated. That is the
  // pre-M29 behaviour, preserved for an instance that never opens the panel.
  const fallbackCountry =
    input.shipping?.countryCode ?? input.billing?.countryCode ?? input.evidence?.billingCountry;
  const origin: TaxAddress = {
    countryCode: declaredOrigin ?? fallbackCountry?.toUpperCase() ?? null,
  };

  const place = resolvePlaceOfSupply({
    supplyKind,
    basis,
    origin,
    shipping: input.shipping ?? null,
    billing: input.billing ?? null,
    ...(input.evidence ? { evidence: input.evidence } : {}),
    evidencePolicy,
    microBusinessOrigin: bool(values.tax_micro_business_origin, false),
    buyerIsTaxable: buyer.isBusiness && isConfirmedVatId(buyer.vatId),
    performedAt: input.performedAt ?? null,
  });

  const destinationCountry = place.address.countryCode ?? origin.countryCode ?? "";
  const treatment = decideTaxTreatment({
    originCountry: origin.countryCode ?? destinationCountry,
    destinationCountry,
    supplyKind,
    buyer,
    policy: {
      reverseCharge: bool(values.tax_reverse_charge, true),
      exportZeroRated: bool(values.tax_export_zero_rated, true),
      keepGrossWhenZeroRated: bool(values.tax_zero_rated_keeps_gross, false),
    },
    at,
    unionCountries: union,
  });

  const defaultClassKey =
    typeof values.tax_class === "string" && values.tax_class.length > 0
      ? values.tax_class
      : undefined;

  /**
   * A zero-rated sale still needs a rate — not to charge it, but to take it
   * back OUT of a tax-inclusive price. The rate to back out is the one baked
   * into the price, which is the seller's own, not the destination's: an
   * Italian €122 exported to the US nets €100 at the Italian 22%, whatever
   * the US zone happens to say.
   */
  const backingOut = treatment.zeroRated !== null && behavior === "INCLUSIVE";
  const ratesAddress = backingOut ? origin : place.address;
  const rateResolution = await resolveRateSet({
    classKeys: input.classKeys ?? [],
    defaultClassKey,
    address: ratesAddress,
    at,
    skip: behavior === "NONE",
  });
  const rates = rateResolution.rates;

  // The zone recorded is where the sale is TAXED — the place of supply — even
  // when the price happened to be backed out at the seller's own rate.
  let { zoneKey, zoneLevel } = rateResolution;
  if (backingOut) {
    const supplyZone = await resolveTaxZone(place.address);
    zoneKey = supplyZone?.zone.key ?? null;
    zoneLevel = supplyZone?.level ?? null;
  }

  const context: TaxContext = {
    behavior,
    rounding: oneOf(values.tax_rounding, ["per_line", "per_order"] as const, "per_line"),
    discountTreatment: oneOf(
      values.tax_discount_treatment,
      ["before_tax", "after_tax"] as const,
      "before_tax",
    ),
    shippingBasis: oneOf(
      values.tax_shipping_basis,
      ["proportional", "highest_rate", "own_class", "none"] as const,
      "proportional",
    ),
    defaultClassKey,
    place,
    ratesAddress,
    treatment,
    buyer,
    zoneKey,
    zoneLevel,
    rates,
    snapshot: buildTaxSnapshot({
      at,
      supplyKind,
      behavior,
      origin,
      place,
      treatment,
      buyer,
      zoneKey,
      zoneLevel,
      rates,
    }),
  };
  return context;
}

/** Resolve the components for every class the basket touches, in one pass. */
async function resolveRateSet(options: {
  classKeys: string[];
  defaultClassKey: string | undefined;
  address: TaxAddress;
  at: Date;
  skip: boolean;
}): Promise<{ rates: TaxRateSet; zoneKey: string | null; zoneLevel: string | null }> {
  if (options.skip) return { rates: {}, zoneKey: null, zoneLevel: null };

  const keys = [...new Set(options.classKeys.filter((key) => key.length > 0))];
  const rates: TaxRateSet = {};
  let zoneKey: string | null = null;
  let zoneLevel: string | null = null;

  // `default` is always resolved: it is what a line naming no class falls to.
  for (const key of [null, ...keys]) {
    const resolution = await resolveTaxRate({
      classKey: key ?? options.defaultClassKey ?? null,
      address: options.address,
      at: options.at,
    });
    zoneKey = resolution.zoneKey;
    zoneLevel = resolution.zoneLevel;
    const components = resolution.rate?.components ?? [];
    // The engine looks a line's own class up first and falls back to the
    // default; keeping both keys means either lookup finds the same answer.
    rates[key ?? "default"] = components;
    if (key === null && options.defaultClassKey) rates[options.defaultClassKey] = components;
    if (key === null && components.length === 0) {
      logger.warn(
        { country: options.address.countryCode, zoneKey, classKey: resolution.classKey },
        "no tax rate is configured for this destination; treating the sale as untaxed",
      );
    }
  }
  return { rates, zoneKey, zoneLevel };
}

/** Freeze the reasoning. Everything an auditor needs, nothing that identifies. */
export function buildTaxSnapshot(input: {
  at: Date;
  supplyKind: SupplyKind;
  behavior: TaxBehavior;
  origin: TaxAddress;
  place: PlaceOfSupply;
  treatment: TaxTreatment;
  buyer: BuyerTaxStatus;
  zoneKey: string | null;
  zoneLevel: string | null;
  rates: TaxRateSet;
}): TaxSnapshot {
  const rates: TaxSnapshot["rates"] = {};
  for (const [key, components] of Object.entries(input.rates)) {
    // In the order they APPLY: `priority` is not frozen, and a compound
    // component computed in another order is another amount.
    rates[key] = orderComponents(components).map((component) => ({
      key: component.key,
      percent: component.percent,
      compound: component.compound === true,
      kind: component.kind ?? "ADD_ON",
    }));
  }

  return {
    at: input.at.toISOString(),
    supplyKind: input.supplyKind,
    behavior: input.behavior,
    originCountry: input.origin.countryCode ?? null,
    place: {
      countryCode: input.place.address.countryCode ?? null,
      regionCode: input.place.address.regionCode ?? null,
      postcode: input.place.address.postcode ?? null,
      basisUsed: input.place.basisUsed,
      reason: input.place.reason,
    },
    evidence: input.place.evidence,
    zone: { key: input.zoneKey, level: input.zoneLevel },
    treatment: {
      kind: input.treatment.kind,
      reverseCharge: input.treatment.reverseCharge,
      zeroRatedReason: input.treatment.zeroRated?.reason ?? null,
      ...(input.treatment.zeroRated?.backOutInclusivePrice === false
        ? { keepsGross: true as const }
        : {}),
      noteKey: input.treatment.noteKey ?? null,
      exemptionReference: input.treatment.exemptionReference ?? null,
      reverseChargeDenied: input.treatment.reverseChargeDenied ?? null,
      certificateExpired: input.treatment.certificateExpired === true,
    },
    buyer: {
      isBusiness: input.buyer.isBusiness,
      // The id itself stays in the customer's profile; the snapshot records
      // only what was PROVEN about it, which is what an audit actually needs.
      vatIdCountry: input.buyer.vatId?.countryCode ?? null,
      vatIdValid: input.buyer.vatId?.valid ?? null,
      vatIdSource: input.buyer.vatId?.source ?? null,
      vatIdUnverified: input.buyer.vatId?.unverified ?? null,
    },
    rates,
  };
}

/** The invoice notes a treatment requires, as message keys. */
export function taxNoteKeys(treatment: TaxTreatment): string[] {
  return treatment.noteKey ? [treatment.noteKey] : [];
}
