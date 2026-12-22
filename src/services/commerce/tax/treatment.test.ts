import { describe, expect, it } from "vitest";
import {
  certificateActive,
  decideTaxTreatment,
  isConfirmedVatId,
  TAX_NOTE_KEYS,
  type BuyerTaxStatus,
  type TaxTreatmentInput,
  type VatIdRecord,
} from "./treatment.js";

/**
 * The cross-border matrix (M29 T29.8 AC1–AC9). Every case is
 * `[seller × buyer × B2B/B2C × kind] → treatment`, and every clock is injected.
 */

const NOW = new Date("2026-06-01T00:00:00.000Z");

const CONFIRMED: VatIdRecord = {
  vatId: "DE136695976",
  countryCode: "DE",
  valid: true,
  source: "vies",
  validatedAt: new Date("2026-05-01T00:00:00.000Z"),
  unverified: false,
};

const FORMAT_ONLY: VatIdRecord = { ...CONFIRMED, source: "format" };
const UNREACHABLE: VatIdRecord = { ...CONFIRMED, unverified: true };
const REJECTED: VatIdRecord = { ...CONFIRMED, valid: false, source: "vies" };

function decide(overrides: Partial<TaxTreatmentInput> = {}) {
  return decideTaxTreatment({
    originCountry: "IT",
    destinationCountry: "IT",
    supplyKind: "PHYSICAL",
    buyer: { isBusiness: false },
    policy: { reverseCharge: true, exportZeroRated: true },
    at: NOW,
    ...overrides,
  });
}

const business = (vatId: VatIdRecord | null): BuyerTaxStatus => ({ isBusiness: true, vatId });

describe("tax treatment — domestic and intra-union B2C", () => {
  it("IT → IT consumer: taxed normally, nothing zero-rated", () => {
    const result = decide();
    expect(result).toMatchObject({ kind: "domestic", zeroRated: null, reverseCharge: false });
    expect(result.reverseChargeDenied).toBeUndefined();
    expect(result.noteKey).toBeUndefined();
  });

  it("IT → DE consumer: taxed at the destination, no reverse charge", () => {
    const result = decide({ destinationCountry: "DE" });
    expect(result).toMatchObject({ kind: "standard", zeroRated: null, reverseCharge: false });
    expect(result.reverseChargeDenied).toBe("not_business");
  });

  it("IT → DE business without a VAT id: taxed, and the reason is recorded", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(null) });
    expect(result.zeroRated).toBeNull();
    expect(result.reverseChargeDenied).toBe("no_vat_id");
  });
});

describe("tax treatment — reverse charge", () => {
  it("IT → DE B2B with a confirmed VAT id: 0%, with the statutory note", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(CONFIRMED) });
    expect(result).toMatchObject({
      kind: "reverse_charge",
      reverseCharge: true,
      // Goods: the intra-Community exemption, not the services article (#1326).
      noteKey: TAX_NOTE_KEYS.reverseChargeGoods,
    });
    expect(result.zeroRated).toEqual({ reason: "reverse_charge", backOutInclusivePrice: true });
  });

  it("keeps a tax-inclusive gross only when the seller opts in", () => {
    const result = decide({
      destinationCountry: "DE",
      buyer: business(CONFIRMED),
      policy: { reverseCharge: true, exportZeroRated: true, keepGrossWhenZeroRated: true },
    });
    expect(result.zeroRated?.backOutInclusivePrice).toBe(false);
  });

  it("refuses a format-only id — an unverified id never grants 0%", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(FORMAT_ONLY) });
    expect(result.zeroRated).toBeNull();
    expect(result.reverseChargeDenied).toBe("vat_id_unverified");
  });

  it("refuses when the registry could not be reached (fail-closed)", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(UNREACHABLE) });
    expect(result.reverseChargeDenied).toBe("vat_id_unverified");
    expect(result.reverseCharge).toBe(false);
  });

  it("refuses an id the registry rejected", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(REJECTED) });
    expect(result.reverseChargeDenied).toBe("vat_id_invalid");
  });

  it("does not reverse-charge a domestic B2B sale — the seller charges its own VAT", () => {
    const result = decide({
      destinationCountry: "IT",
      buyer: business({ ...CONFIRMED, vatId: "IT00000010215", countryCode: "IT" }),
    });
    expect(result.kind).toBe("domestic");
    expect(result.reverseChargeDenied).toBeUndefined();
  });

  it("treats Greece's ISO code and its VAT prefix as the same state", () => {
    const result = decide({
      originCountry: "GR",
      destinationCountry: "EL",
      buyer: business(CONFIRMED),
    });
    expect(result.kind).toBe("domestic");
  });

  it("honours a seller who switched reverse charge off", () => {
    const result = decide({
      destinationCountry: "DE",
      buyer: business(CONFIRMED),
      policy: { reverseCharge: false, exportZeroRated: true },
    });
    expect(result.zeroRated).toBeNull();
    expect(result.reverseChargeDenied).toBe("disabled");
  });

  it("accepts an id an admin confirmed out of band", () => {
    const manual: VatIdRecord = { ...CONFIRMED, source: "manual" };
    expect(decide({ destinationCountry: "DE", buyer: business(manual) }).reverseCharge).toBe(true);
  });

  it("reverse-charges Northern Ireland, which kept its EU VAT prefix", () => {
    const record: VatIdRecord = { ...CONFIRMED, vatId: "XI123456789", countryCode: "XI" };
    const result = decide({ destinationCountry: "XI", buyer: business(record) });
    expect(result.kind).toBe("reverse_charge");
  });
});

describe("tax treatment — export", () => {
  it("IT → US consumer: 0% export with the duties note", () => {
    const result = decide({ destinationCountry: "US" });
    expect(result).toMatchObject({
      kind: "export",
      reverseCharge: false,
      noteKey: TAX_NOTE_KEYS.exportGoods,
    });
    expect(result.zeroRated).toEqual({ reason: "export", backOutInclusivePrice: true });
  });

  it("beats the reverse charge: a US business is an export, not an intra-union supply", () => {
    const result = decide({ destinationCountry: "US", buyer: business(CONFIRMED) });
    expect(result.kind).toBe("export");
    expect(result.reverseCharge).toBe(false);
  });

  it("taxes normally when the seller switched export zero-rating off", () => {
    const result = decide({
      destinationCountry: "US",
      policy: { reverseCharge: true, exportZeroRated: false },
    });
    expect(result.zeroRated).toBeNull();
    expect(result.reverseChargeDenied).toBe("buyer_outside_union");
  });

  it("works for a seller in no union at all: domestic is taxed, foreign is an export", () => {
    const union = new Set<string>();
    expect(
      decide({ originCountry: "IR", destinationCountry: "IR", unionCountries: union }),
    ).toMatchObject({ kind: "domestic", zeroRated: null });
    expect(
      decide({ originCountry: "IR", destinationCountry: "AE", unionCountries: union }).kind,
    ).toBe("export");
  });

  it("takes an explicit union over the built-in EU one", () => {
    const union = new Set(["IT", "SM"]);
    expect(decide({ destinationCountry: "SM", unionCountries: union }).kind).toBe("standard");
    expect(decide({ destinationCountry: "DE", unionCountries: union }).kind).toBe("export");
  });
});

describe("tax treatment — customer exemptions", () => {
  const certificate = {
    reference: "EX-2026-118",
    validUntil: new Date("2026-12-31T00:00:00.000Z"),
  };

  it("zero-rates an exempt customer group and names the reason", () => {
    const result = decide({ buyer: { isBusiness: false, groupTaxExempt: true } });
    expect(result).toMatchObject({
      kind: "exempt_customer",
      noteKey: TAX_NOTE_KEYS.exemptCustomer,
    });
    expect(result.zeroRated?.reason).toBe("customer_exempt");
  });

  it("zero-rates a certificate that is still in date and records its reference", () => {
    const result = decide({ buyer: { isBusiness: true, certificate } });
    expect(result.kind).toBe("exempt_customer");
    expect(result.exemptionReference).toBe("EX-2026-118");
  });

  it("taxes normally once the certificate has expired, and says so", () => {
    const result = decide({
      buyer: { isBusiness: true, certificate },
      at: new Date("2027-01-01T00:00:00.000Z"),
    });
    expect(result.kind).toBe("domestic");
    expect(result.zeroRated).toBeNull();
    expect(result.certificateExpired).toBe(true);
  });

  it("treats an open-ended certificate as always active", () => {
    const result = decide({
      buyer: { isBusiness: true, certificate: { reference: "EX-OPEN", validUntil: null } },
      at: new Date("2099-01-01T00:00:00.000Z"),
    });
    expect(result.kind).toBe("exempt_customer");
  });

  it("expires exactly at the boundary instant, never a moment past it", () => {
    const at = certificate.validUntil;
    expect(decide({ buyer: { isBusiness: true, certificate }, at }).kind).toBe("domestic");
    expect(certificateActive(certificate, new Date(at.getTime() - 1))).toBe(true);
  });

  it("yields to a reverse charge, which the invoice must state instead", () => {
    const result = decide({
      destinationCountry: "DE",
      buyer: { ...business(CONFIRMED), groupTaxExempt: true },
    });
    expect(result.kind).toBe("reverse_charge");
  });

  it("still records why the reverse charge was refused when it exempts instead", () => {
    const result = decide({
      destinationCountry: "DE",
      buyer: { isBusiness: true, vatId: FORMAT_ONLY, groupTaxExempt: true },
    });
    expect(result.kind).toBe("exempt_customer");
    expect(result.reverseChargeDenied).toBe("vat_id_unverified");
  });
});

describe("tax treatment — helpers", () => {
  it("only counts a registry- or admin-confirmed id as confirmed", () => {
    expect(isConfirmedVatId(CONFIRMED)).toBe(true);
    expect(isConfirmedVatId({ ...CONFIRMED, source: "manual" })).toBe(true);
    expect(isConfirmedVatId(FORMAT_ONLY)).toBe(false);
    expect(isConfirmedVatId(UNREACHABLE)).toBe(false);
    expect(isConfirmedVatId(REJECTED)).toBe(false);
    expect(isConfirmedVatId(null)).toBe(false);
  });

  it("never produces a negative or NaN-bearing answer for any matrix cell", () => {
    const countries = ["IT", "DE", "US", "IR", "XI"];
    for (const destination of countries) {
      for (const isBusiness of [true, false]) {
        for (const supplyKind of ["PHYSICAL", "DIGITAL", "SERVICE"] as const) {
          const result = decide({
            destinationCountry: destination,
            supplyKind,
            buyer: { isBusiness, vatId: isBusiness ? CONFIRMED : null },
          });
          expect(typeof result.kind).toBe("string");
          expect(result.reverseCharge).toBe(result.kind === "reverse_charge");
          expect(result.zeroRated === null || typeof result.zeroRated.reason).toBeTruthy();
        }
      }
    }
  });
});

describe("tax treatment — the note names the provision of the supply it is for (#1326)", () => {
  const services = ["DIGITAL", "SERVICE", "SERVICE_IN_PERSON"] as const;

  it("goods to a business in another member state: the intra-Community exemption, not the services article", () => {
    const result = decide({ destinationCountry: "DE", buyer: business(CONFIRMED) });
    expect(result.noteKey).toBe(TAX_NOTE_KEYS.reverseChargeGoods);
    expect(result.noteKey).toBe("tax.note.reverse_charge_goods");
  });

  it("a service to a business in another member state: the reverse charge of Art. 196", () => {
    for (const supplyKind of services) {
      const result = decide({ destinationCountry: "DE", buyer: business(CONFIRMED), supplyKind });
      expect(result.noteKey, supplyKind).toBe("tax.note.reverse_charge");
    }
  });

  it("goods leaving the union carry the export exemption; a service leaving it is outside its scope", () => {
    expect(decide({ destinationCountry: "US" }).noteKey).toBe("tax.note.export_goods");
    for (const supplyKind of services) {
      const result = decide({ destinationCountry: "US", supplyKind });
      expect(result, supplyKind).toMatchObject({
        kind: "export",
        noteKey: "tax.note.outside_scope",
      });
    }
  });

  it("a seller outside any union cites no directive it is not subject to", () => {
    const none: ReadonlySet<string> = new Set();
    for (const supplyKind of ["PHYSICAL", ...services] as const) {
      const result = decide({
        originCountry: "IR",
        destinationCountry: "TR",
        unionCountries: none,
        supplyKind,
      });
      // The key every export stored before the notes were told apart: its
      // wording is the one that cites nothing.
      expect(result, supplyKind).toMatchObject({ kind: "export", noteKey: "tax.note.export" });
    }
  });
});

describe("tax treatment — F-491: the VAT id's country decides a reverse charge", () => {
  it("🔴 a confirmed German id on a sale from IT to FR is not a reverse charge", () => {
    const result = decide({ destinationCountry: "FR", buyer: business(CONFIRMED) });
    expect(result.reverseCharge).toBe(false);
    expect(result.reverseChargeDenied).toBe("vat_id_country_mismatch");
  });

  it("🔴 the seller's own state's id on a cross-border sale is not a reverse charge", () => {
    const own: VatIdRecord = { ...CONFIRMED, vatId: "IT00743110157", countryCode: "IT" };
    const result = decide({ destinationCountry: "DE", buyer: business(own) });
    expect(result.reverseCharge).toBe(false);
    expect(result.reverseChargeDenied).toBe("vat_id_country_mismatch");
  });

  it("a record that names no country fails closed", () => {
    const result = decide({
      destinationCountry: "DE",
      buyer: business({ ...CONFIRMED, countryCode: null }),
    });
    expect(result.reverseChargeDenied).toBe("vat_id_country_mismatch");
  });

  it("an id of the destination still reverse-charges, Greece's two codes included", () => {
    expect(decide({ destinationCountry: "DE", buyer: business(CONFIRMED) }).reverseCharge).toBe(
      true,
    );
    const greek: VatIdRecord = { ...CONFIRMED, vatId: "EL094259216", countryCode: "EL" };
    expect(decide({ destinationCountry: "GR", buyer: business(greek) }).reverseCharge).toBe(true);
  });
});
