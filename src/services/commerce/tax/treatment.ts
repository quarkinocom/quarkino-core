import type { ZeroRating } from "./compute.js";
import { isEuVatCountry, vatPrefixForCountry } from "./vat-id.js";
import { suppliesGoods, type SupplyKind } from "./place-of-supply.js";

/**
 * What kind of sale this is, for tax purposes (M29 T29.8).
 *
 * Between the place of supply and the rate sits one more question: is any tax
 * chargeable at all? Four answers, each with a legal consequence on the
 * invoice — and each one **recorded**, because "0%" alone is not an answer a
 * VAT return can be built from.
 *
 * The single rule that matters most here is **fail-closed on the reverse
 * charge**. Zero-rating a cross-border B2B sale on a VAT id that turns out not
 * to exist does not make the tax disappear; it makes the *seller* liable for
 * it. So a merely well-formed id never grants 0% — only one confirmed by the
 * registry (or by an admin who checked it out of band) does. Every refusal
 * carries the reason it was refused.
 */

/** Every treatment a sale can get; the type below and the API's enum are derived from this one list. */
export const TAX_TREATMENT_KINDS = [
  "standard",
  "reverse_charge",
  "export",
  "exempt_customer",
  "domestic",
] as const;

export type TaxTreatmentKind = (typeof TAX_TREATMENT_KINDS)[number];

/** Why a reverse charge was NOT granted — always recorded, never silent. */
export type ReverseChargeDenial =
  | "disabled"
  | "domestic"
  | "not_business"
  | "no_vat_id"
  | "vat_id_invalid"
  | "vat_id_unverified"
  | "vat_id_country_mismatch"
  | "buyer_outside_union";

/** How a VAT id was checked. Only `vies` and `manual` are confirmations. */
export type VatIdValidationSource = "format" | "vies" | "manual";

/** The stored outcome of checking a buyer's VAT id. */
export interface VatIdRecord {
  vatId: string;
  countryCode: string | null;
  valid: boolean;
  source: VatIdValidationSource;
  validatedAt: Date | null;
  /** True when the registry could not be reached — recorded, never trusted. */
  unverified: boolean;
}

/** A tax-exemption certificate the buyer holds (a US resale certificate, etc.). */
export interface ExemptionCertificate {
  reference: string;
  validUntil: Date | null;
  note?: string | null;
}

export interface BuyerTaxStatus {
  /** The buyer declared themselves a business. A VAT id alone is not enough. */
  isBusiness: boolean;
  vatId?: VatIdRecord | null;
  /** Set by the customer group this buyer belongs to (M29 T29.10 supplies it). */
  groupTaxExempt?: boolean;
  certificate?: ExemptionCertificate | null;
}

export interface TaxTreatmentPolicy {
  /** Zero-rate an intra-union B2B sale to a confirmed VAT id (default on). */
  reverseCharge: boolean;
  /** Zero-rate a sale leaving the tax union (default on). */
  exportZeroRated: boolean;
  /**
   * With INCLUSIVE pricing, whether a zero-rated sale backs the tax out of the
   * price (default) or keeps the gross. Keeping it is a windfall, so it is opt-in.
   */
  keepGrossWhenZeroRated?: boolean;
}

export interface TaxTreatmentInput {
  /** The seller's establishment, ISO 3166-1 alpha-2. */
  originCountry: string;
  /** The resolved place of supply's country. */
  destinationCountry: string;
  supplyKind: SupplyKind;
  buyer: BuyerTaxStatus;
  policy: TaxTreatmentPolicy;
  /** Now, injected — a certificate expires against this, never `new Date()`. */
  at: Date;
  /**
   * Which countries share the seller's tax union. Defaults to the EU VAT area,
   * which is what makes this work unchanged for a non-EU instance: an Iranian
   * seller passes an empty set and every foreign sale is simply an export.
   */
  unionCountries?: ReadonlySet<string>;
}

export interface TaxTreatment {
  kind: TaxTreatmentKind;
  /** Non-null exactly when the sale is taxable at 0% for a stated reason. */
  zeroRated: ZeroRating | null;
  reverseCharge: boolean;
  /** The statutory sentence for the invoice, as a message key (localized later). */
  noteKey?: string;
  /** Set when a customer exemption is what zero-rated the sale. */
  exemptionReference?: string;
  /** Present whenever a reverse charge was considered and refused. */
  reverseChargeDenied?: ReverseChargeDenial;
  /** True when the buyer's certificate exists but has lapsed — taxed normally. */
  certificateExpired?: boolean;
}

/**
 * Message keys for the notes an invoice must carry: the reference to the
 * provision under which no tax is charged, or the words "Reverse charge"
 * (Directive 2006/112/EC Art. 226(11) and (11a)). Which one depends on what
 * was supplied as well as on the treatment (#1326): goods sent to a business
 * in another member state are EXEMPT under Art. 138, where a service is
 * reverse-charged under Art. 196; goods leaving the union are an exempt
 * export, where a service supplied outside it is outside the scope of its VAT
 * and has no import to speak of.
 */
export const TAX_NOTE_KEYS = {
  /** A service to a taxable person in another member state. */
  reverseCharge: "tax.note.reverse_charge",
  /** Goods to a taxable person in another member state. */
  reverseChargeGoods: "tax.note.reverse_charge_goods",
  /** Goods leaving the union. */
  exportGoods: "tax.note.export_goods",
  /** A service whose place of supply is outside the union. */
  outsideScope: "tax.note.outside_scope",
  /**
   * A sale abroad by a seller in no union: no directive is cited. Also the
   * key every export stored before the notes were told apart, which is why
   * its wording does not change: an issued document says what it said.
   */
  export: "tax.note.export",
  exemptCustomer: "tax.note.exempt_customer",
} as const;

const norm = (code: string): string => code.trim().toUpperCase();

/**
 * Same member state? Compared through the VAT prefix, so Greece's two codes
 * (`GR` on an address, `EL` on a VAT id) are one country and not an export.
 */
const sameState = (a: string, b: string): boolean =>
  vatPrefixForCountry(a) === vatPrefixForCountry(b);

/** A confirmed id: format-valid AND checked against a registry (or by an admin). */
export function isConfirmedVatId(record: VatIdRecord | null | undefined): boolean {
  if (!record) return false;
  return record.valid && !record.unverified && record.source !== "format";
}

/** A certificate exempts only while it is in date; `validUntil: null` = open-ended. */
export function certificateActive(
  certificate: ExemptionCertificate | null | undefined,
  at: Date,
): boolean {
  if (!certificate) return false;
  return certificate.validUntil === null || certificate.validUntil.getTime() > at.getTime();
}

/** Whether a country is inside the seller's tax union. */
function inUnion(country: string, union: ReadonlySet<string> | undefined): boolean {
  if (union) return union.has(norm(country));
  return isEuVatCountry(country);
}

/**
 * Decide the treatment. Precedence — and it is a precedence, not a preference:
 *
 *   export → reverse charge → customer exemption → standard
 *
 * A sale leaving the union is an export whatever the buyer's status; inside it,
 * a confirmed cross-border B2B id is a reverse charge, whose invoice wording
 * the law prescribes; only then does a buyer's own exemption apply.
 */
export function decideTaxTreatment(input: TaxTreatmentInput): TaxTreatment {
  const origin = norm(input.originCountry);
  const destination = norm(input.destinationCountry);
  const backOut = !input.policy.keepGrossWhenZeroRated;
  const originInUnion = inUnion(origin, input.unionCountries);
  const destinationInUnion = inUnion(destination, input.unionCountries);

  const goods = suppliesGoods(input.supplyKind);

  // Leaving the union (or leaving a seller that has no union) — an export.
  if (originInUnion && !destinationInUnion) {
    if (input.policy.exportZeroRated) {
      return {
        kind: "export",
        zeroRated: { reason: "export", backOutInclusivePrice: backOut },
        reverseCharge: false,
        noteKey: goods ? TAX_NOTE_KEYS.exportGoods : TAX_NOTE_KEYS.outsideScope,
      };
    }
  } else if (!originInUnion && !sameState(destination, origin) && input.policy.exportZeroRated) {
    // A seller outside any union (Iran, the UK) exporting abroad.
    return {
      kind: "export",
      zeroRated: { reason: "export", backOutInclusivePrice: backOut },
      reverseCharge: false,
      noteKey: TAX_NOTE_KEYS.export,
    };
  }

  const denial = reverseChargeDenial(input, origin, destination, destinationInUnion);
  if (!denial) {
    return {
      kind: "reverse_charge",
      zeroRated: { reason: "reverse_charge", backOutInclusivePrice: backOut },
      reverseCharge: true,
      noteKey: goods ? TAX_NOTE_KEYS.reverseChargeGoods : TAX_NOTE_KEYS.reverseCharge,
    };
  }

  const certificate = input.buyer.certificate ?? null;
  const active = certificateActive(certificate, input.at);
  if (input.buyer.groupTaxExempt === true || active) {
    return {
      kind: "exempt_customer",
      zeroRated: { reason: "customer_exempt", backOutInclusivePrice: backOut },
      reverseCharge: false,
      noteKey: TAX_NOTE_KEYS.exemptCustomer,
      ...(active && certificate ? { exemptionReference: certificate.reference } : {}),
      ...(denial === "domestic" ? {} : { reverseChargeDenied: denial }),
    };
  }

  return {
    kind: sameState(destination, origin) ? "domestic" : "standard",
    zeroRated: null,
    reverseCharge: false,
    ...(denial === "domestic" ? {} : { reverseChargeDenied: denial }),
    ...(certificate && !active ? { certificateExpired: true } : {}),
  };
}

/** Null when a reverse charge applies; otherwise the reason it does not. */
function reverseChargeDenial(
  input: TaxTreatmentInput,
  origin: string,
  destination: string,
  destinationInUnion: boolean,
): ReverseChargeDenial | null {
  if (!input.policy.reverseCharge) return "disabled";
  // Same member state: the seller charges its own VAT, id or no id.
  if (sameState(destination, origin)) return "domestic";
  if (!destinationInUnion) return "buyer_outside_union";
  if (!input.buyer.isBusiness) return "not_business";

  const record = input.buyer.vatId ?? null;
  if (!record || record.vatId.length === 0) return "no_vat_id";
  if (!record.valid) return "vat_id_invalid";
  // Format-only, or the registry was unreachable: never fail open.
  if (!isConfirmedVatId(record)) return "vat_id_unverified";
  // The id has to be the destination's: a business registered in the seller's own state, or in a
  // third one, owes this sale's VAT at the destination like anybody else. A valid German id on a
  // sale to France is not a reverse charge in France (F-491). No country on the record fails closed.
  const idCountry = record.countryCode;
  if (!idCountry || sameState(idCountry, origin) || !sameState(idCountry, destination)) {
    return "vat_id_country_mismatch";
  }
  return null;
}
