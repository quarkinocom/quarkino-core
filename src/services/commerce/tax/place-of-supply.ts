import type { TaxAddress } from "./types.js";

/**
 * Where a sale is taxed (M29 T29.8) — pure, injected, and fully recorded.
 *
 * Three things decide it, in this order:
 *
 *  1. **What is being supplied.** A physical good is taxed where it is
 *     delivered. A download or a service is taxed where the *customer* is,
 *     which is not an address on a parcel — it is a conclusion drawn from
 *     evidence (billing country, IP country, the country of the payment
 *     instrument).
 *  2. **The seller's own rule** (`tax_address_basis`): destination, origin,
 *     billing or shipping. Destination is the EU-OSS default and the only one
 *     most shops should touch.
 *  3. **The micro-business escape.** A seller under the cross-border threshold
 *     (in the EU, €10 000 of distance sales) taxes at its own establishment
 *     instead of the destination — the same code path, one rule flipped.
 *
 * The result always carries `reason` and the evidence that produced it, because
 * "why was this order taxed in France?" is a question an auditor asks two years
 * later, when the customer's IP is long gone.
 */

/**
 * What is being sold — it decides which address means anything.
 *
 * `SERVICE` is a service supplied at a distance (a membership, anything
 * electronically supplied): taxed where the customer is, as `DIGITAL` is.
 * `SERVICE_IN_PERSON` is one the customer receives in person (an appointment,
 * a class, admission to an event), which has its own rules (#1322):
 *
 *  - to a consumer, the supplier's establishment (Directive 2006/112/EC Art. 45);
 *  - to a taxable person, the customer's establishment (Art. 44);
 *  - where it is tied to a place and the caller says which, that place
 *    (Art. 53 and 54: admission to events, and services connected with them).
 */
export type SupplyKind = "PHYSICAL" | "DIGITAL" | "SERVICE" | "SERVICE_IN_PERSON";

export const SUPPLY_KINDS: readonly SupplyKind[] = [
  "PHYSICAL",
  "DIGITAL",
  "SERVICE",
  "SERVICE_IN_PERSON",
];

/**
 * The supply a sale is where nothing says otherwise: goods, which is what every
 * sale was before kinds (M29 T29.15). Closed, unlike the kinds of line that
 * name one (M76 T76.5): these are the law's rules, and a kind says which it
 * falls under.
 */
export const DEFAULT_SUPPLY_KIND: SupplyKind = "PHYSICAL";

/** A supply of goods: taxed where they are delivered, and what a shipping fee is charged with. */
export function suppliesGoods(kind: SupplyKind): boolean {
  return kind === DEFAULT_SUPPLY_KIND;
}

/** Which address the seller's rules read the place of supply from. */
export type TaxAddressBasis = "destination" | "origin" | "billing" | "shipping";

export const TAX_ADDRESS_BASES: readonly TaxAddressBasis[] = [
  "destination",
  "origin",
  "billing",
  "shipping",
];

/**
 * How a non-physical supply resolves the customer's location.
 *  - `require_two_matching` — the EU's two-non-contradictory-items-of-evidence
 *    rule (Implementing Regulation 282/2011). Falls back to billing, recorded
 *    as unsatisfied, rather than blocking the sale.
 *  - `prefer_billing` — take the billing country when there is one. Simpler,
 *    and correct for a shop whose customers are all in one country.
 */
export type DigitalEvidencePolicy = "require_two_matching" | "prefer_billing";

export const DIGITAL_EVIDENCE_POLICIES: readonly DigitalEvidencePolicy[] = [
  "require_two_matching",
  "prefer_billing",
];

/** Everything the caller knows about where the customer is. Any part may be absent. */
export interface SupplyEvidence {
  billingCountry?: string | null;
  shippingCountry?: string | null;
  /** Supplied by the caller; this module never performs a geo-IP lookup. */
  ipCountry?: string | null;
  /** The country of the card/bank behind the payment, when the PSP reports it. */
  paymentCountry?: string | null;
}

/** One evidence item as it is snapshotted on the order. */
export interface EvidenceItem {
  source: keyof SupplyEvidence;
  countryCode: string;
}

export interface EvidenceResolution {
  policy: DigitalEvidencePolicy;
  /** Every non-empty item, upper-cased — the audit trail. */
  items: EvidenceItem[];
  /** The country the policy settled on, if any. */
  countryCode: string | null;
  /** How many items agreed with `countryCode`. */
  agreeing: number;
  /** True when at least two items name different countries. */
  conflict: boolean;
  /** Whether the policy's own bar was met (two agreeing items, or a billing country). */
  satisfied: boolean;
}

export type PlaceOfSupplyReason =
  | "basis"
  | "digital_evidence"
  | "digital_evidence_fallback"
  | "micro_business_origin"
  | "fallback_origin"
  | "service_performed"
  | "service_customer_establishment"
  | "service_supplier_establishment";

export interface PlaceOfSupplyInput {
  supplyKind: SupplyKind;
  basis: TaxAddressBasis;
  /** The seller's establishment — the last resort, so it is required. */
  origin: TaxAddress;
  shipping?: TaxAddress | null;
  billing?: TaxAddress | null;
  evidence?: SupplyEvidence;
  evidencePolicy?: DigitalEvidencePolicy;
  /**
   * The seller is below the cross-border registration threshold, so a
   * cross-border consumer sale is taxed at origin. Ignored for `origin` basis
   * (already there) and for a domestic sale (no difference).
   */
  microBusinessOrigin?: boolean;
  /**
   * The buyer is a taxable person the seller may treat as one: a business
   * whose VAT id is confirmed. Read only for a service supplied in person,
   * which is then supplied where the CUSTOMER is established (Art. 44). A
   * business that merely says so is a consumer here, as it is to the reverse
   * charge: the seller is the one liable for believing it.
   */
  buyerIsTaxable?: boolean;
  /**
   * Where a service supplied in person is performed, when it is tied to a
   * place (Art. 53 and 54). Read for that supply alone.
   */
  performedAt?: TaxAddress | null;
}

export interface PlaceOfSupply {
  /** The address the zone resolver should match. Never null. */
  address: TaxAddress;
  /** The basis that actually decided it — may differ from the one requested. */
  basisUsed: TaxAddressBasis;
  reason: PlaceOfSupplyReason;
  /** Present for every supply kind; empty items for a physical one with no evidence. */
  evidence: EvidenceResolution;
}

const upper = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
};

/** An address is usable as a place of supply only once it names a country. */
const hasCountry = (address: TaxAddress | null | undefined): address is TaxAddress =>
  Boolean(address && upper(address.countryCode));

/**
 * Weigh the evidence. Order matters only for the tie-break: billing first
 * (it is the item a customer positively asserts), then IP, then payment.
 */
export function weighEvidence(
  evidence: SupplyEvidence | undefined,
  policy: DigitalEvidencePolicy,
): EvidenceResolution {
  const order: (keyof SupplyEvidence)[] = [
    "billingCountry",
    "ipCountry",
    "paymentCountry",
    "shippingCountry",
  ];
  const items: EvidenceItem[] = [];
  for (const source of order) {
    const countryCode = upper(evidence?.[source]);
    if (countryCode) items.push({ source, countryCode });
  }

  const tally = new Map<string, number>();
  for (const item of items) tally.set(item.countryCode, (tally.get(item.countryCode) ?? 0) + 1);
  const conflict = tally.size > 1;

  // The leader, ties broken by the order above (the Map preserves insertion).
  let leader: string | null = null;
  let agreeing = 0;
  for (const [countryCode, count] of tally) {
    if (count > agreeing) {
      leader = countryCode;
      agreeing = count;
    }
  }

  const billing = upper(evidence?.billingCountry);
  if (policy === "prefer_billing") {
    const countryCode = billing ?? leader;
    return {
      policy,
      items,
      countryCode,
      agreeing: countryCode ? (tally.get(countryCode) ?? 0) : 0,
      conflict,
      satisfied: billing !== null,
    };
  }

  if (agreeing >= 2) {
    return { policy, items, countryCode: leader, agreeing, conflict, satisfied: true };
  }
  // Not two non-contradictory items: fall back to billing (documented), and
  // record that the bar was not met so the order can be reviewed.
  const countryCode = billing ?? leader;
  return {
    policy,
    items,
    countryCode,
    agreeing: countryCode ? (tally.get(countryCode) ?? 0) : 0,
    conflict,
    satisfied: false,
  };
}

/** The address a basis points at, before any override. */
function addressForBasis(input: PlaceOfSupplyInput, basis: TaxAddressBasis): TaxAddress | null {
  switch (basis) {
    case "origin":
      return input.origin;
    case "billing":
      return hasCountry(input.billing) ? input.billing : null;
    case "shipping":
      return hasCountry(input.shipping) ? input.shipping : null;
    case "destination":
      // Where it goes; a pickup or a service order has no shipping address, so
      // the billing address is the honest second choice.
      if (hasCountry(input.shipping)) return input.shipping;
      return hasCountry(input.billing) ? input.billing : null;
  }
}

/** Resolve where a supply is taxed, with the reasoning attached. */
export function resolvePlaceOfSupply(input: PlaceOfSupplyInput): PlaceOfSupply {
  const policy = input.evidencePolicy ?? "require_two_matching";
  const digital = !suppliesGoods(input.supplyKind);
  const evidence = weighEvidence(
    input.evidence ?? {
      billingCountry: input.billing?.countryCode,
      shippingCountry: input.shipping?.countryCode,
    },
    policy,
  );
  const originCountry = upper(input.origin.countryCode);

  // The seller's own establishment wins outright — nothing else to weigh.
  if (input.basis === "origin") {
    return { address: input.origin, basisUsed: "origin", reason: "basis", evidence };
  }

  if (input.supplyKind === "SERVICE_IN_PERSON") {
    // Not where the customer lives, and so not a question of evidence; and not
    // subject to the cross-border threshold, which moves a sale from the
    // customer's state back to the seller's and has nothing to move here.
    if (hasCountry(input.performedAt)) {
      return {
        address: input.performedAt,
        basisUsed: "destination",
        reason: "service_performed",
        evidence,
      };
    }
    if (input.buyerIsTaxable && hasCountry(input.billing)) {
      return {
        address: input.billing,
        basisUsed: "billing",
        reason: "service_customer_establishment",
        evidence,
      };
    }
    return {
      address: input.origin,
      basisUsed: "origin",
      reason: "service_supplier_establishment",
      evidence,
    };
  }

  let address: TaxAddress | null;
  let basisUsed: TaxAddressBasis = input.basis;
  let reason: PlaceOfSupplyReason;

  if (digital) {
    // A download has no destination; the customer's location, drawn from
    // evidence, IS the place of supply.
    address = evidence.countryCode ? { countryCode: evidence.countryCode } : null;
    basisUsed = "destination";
    reason = evidence.satisfied ? "digital_evidence" : "digital_evidence_fallback";
    // The billing address carries region/postcode the evidence country lacks;
    // keep them when they belong to the same country (a US state tax needs them).
    if (address && upper(input.billing?.countryCode) === evidence.countryCode) {
      address = { ...input.billing, countryCode: evidence.countryCode };
    }
  } else {
    address = addressForBasis(input, input.basis);
    reason = "basis";
  }

  if (!address) {
    return { address: input.origin, basisUsed: "origin", reason: "fallback_origin", evidence };
  }

  // Below the threshold, a cross-border consumer sale stays taxed at home.
  if (input.microBusinessOrigin && originCountry && upper(address.countryCode) !== originCountry) {
    return {
      address: input.origin,
      basisUsed: "origin",
      reason: "micro_business_origin",
      evidence,
    };
  }

  return { address, basisUsed, reason, evidence };
}
