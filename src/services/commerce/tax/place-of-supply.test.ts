import { describe, expect, it } from "vitest";
import { resolvePlaceOfSupply, weighEvidence, type PlaceOfSupplyInput } from "./place-of-supply.js";

/** An Italian seller, the baseline for every case below. */
const ORIGIN = { countryCode: "IT" };

function place(overrides: Partial<PlaceOfSupplyInput>) {
  return resolvePlaceOfSupply({
    supplyKind: "PHYSICAL",
    basis: "destination",
    origin: ORIGIN,
    ...overrides,
  });
}

describe("place of supply — physical goods", () => {
  it("taxes where it ships to", () => {
    const result = place({ shipping: { countryCode: "DE" }, billing: { countryCode: "IT" } });
    expect(result.address.countryCode).toBe("DE");
    expect(result.basisUsed).toBe("destination");
    expect(result.reason).toBe("basis");
  });

  it("falls back to the billing address when nothing ships (pickup)", () => {
    const result = place({ shipping: null, billing: { countryCode: "FR" } });
    expect(result.address.countryCode).toBe("FR");
    expect(result.reason).toBe("basis");
  });

  it("falls back to the seller's own country when no address is known", () => {
    const result = place({ shipping: null, billing: null });
    expect(result.address).toEqual(ORIGIN);
    expect(result.reason).toBe("fallback_origin");
    expect(result.basisUsed).toBe("origin");
  });

  it("keeps region and postcode, which a state or city rate needs", () => {
    const shipping = { countryCode: "US", regionCode: "US-CA", postcode: "94105" };
    expect(place({ shipping }).address).toEqual(shipping);
  });

  it("honours the origin basis regardless of destination", () => {
    const result = place({ basis: "origin", shipping: { countryCode: "DE" } });
    expect(result.address).toEqual(ORIGIN);
    expect(result.reason).toBe("basis");
  });

  it("honours the billing basis over a differing shipping address", () => {
    const result = place({
      basis: "billing",
      shipping: { countryCode: "DE" },
      billing: { countryCode: "ES" },
    });
    expect(result.address.countryCode).toBe("ES");
  });

  it("honours the shipping basis and does not silently borrow the billing address", () => {
    const result = place({ basis: "shipping", shipping: null, billing: { countryCode: "ES" } });
    expect(result.reason).toBe("fallback_origin");
  });
});

describe("place of supply — the micro-business threshold", () => {
  it("taxes a cross-border sale at origin when the seller is below the threshold", () => {
    const result = place({ shipping: { countryCode: "DE" }, microBusinessOrigin: true });
    expect(result.address).toEqual(ORIGIN);
    expect(result.reason).toBe("micro_business_origin");
    expect(result.basisUsed).toBe("origin");
  });

  it("changes nothing for a domestic sale", () => {
    const result = place({ shipping: { countryCode: "IT" }, microBusinessOrigin: true });
    expect(result.address.countryCode).toBe("IT");
    expect(result.reason).toBe("basis");
  });

  it("applies to a digital supply too", () => {
    const result = place({
      supplyKind: "DIGITAL",
      microBusinessOrigin: true,
      evidence: { billingCountry: "FR", ipCountry: "FR" },
    });
    expect(result.reason).toBe("micro_business_origin");
    // The evidence is still weighed and recorded — it is why the sale was
    // cross-border in the first place.
    expect(result.evidence.countryCode).toBe("FR");
  });
});

describe("place of supply — digital and services", () => {
  it("uses the customer's location once two items agree", () => {
    const result = place({
      supplyKind: "DIGITAL",
      evidence: { billingCountry: "FR", ipCountry: "FR", paymentCountry: "BE" },
    });
    expect(result.address.countryCode).toBe("FR");
    expect(result.reason).toBe("digital_evidence");
    expect(result.evidence).toMatchObject({ satisfied: true, agreeing: 2, conflict: true });
  });

  it("ignores the shipping address for a service", () => {
    const result = place({
      supplyKind: "SERVICE",
      shipping: { countryCode: "DE" },
      evidence: { billingCountry: "FR", paymentCountry: "FR" },
    });
    expect(result.address.countryCode).toBe("FR");
  });

  it("falls back to billing, recorded as unsatisfied, when the evidence disagrees", () => {
    const result = place({
      supplyKind: "DIGITAL",
      evidence: { billingCountry: "FR", ipCountry: "DE" },
    });
    expect(result.address.countryCode).toBe("FR");
    expect(result.reason).toBe("digital_evidence_fallback");
    expect(result.evidence).toMatchObject({ satisfied: false, conflict: true, agreeing: 1 });
    expect(result.evidence.items).toEqual([
      { source: "billingCountry", countryCode: "FR" },
      { source: "ipCountry", countryCode: "DE" },
    ]);
  });

  it("takes billing outright under prefer_billing, even against two other items", () => {
    const result = place({
      supplyKind: "DIGITAL",
      evidencePolicy: "prefer_billing",
      evidence: { billingCountry: "FR", ipCountry: "DE", paymentCountry: "DE" },
    });
    expect(result.address.countryCode).toBe("FR");
    expect(result.reason).toBe("digital_evidence");
    expect(result.evidence.satisfied).toBe(true);
  });

  it("uses the strongest remaining item when there is no billing country", () => {
    const result = place({
      supplyKind: "DIGITAL",
      evidencePolicy: "prefer_billing",
      evidence: { ipCountry: "DE", paymentCountry: "DE" },
    });
    expect(result.address.countryCode).toBe("DE");
    expect(result.evidence.satisfied).toBe(false); // no billing item — recorded
  });

  it("carries the billing region when the evidence lands on the billing country", () => {
    const result = place({
      supplyKind: "DIGITAL",
      billing: { countryCode: "US", regionCode: "US-NY", postcode: "10001" },
      evidence: { billingCountry: "US", ipCountry: "US" },
    });
    expect(result.address).toEqual({ countryCode: "US", regionCode: "US-NY", postcode: "10001" });
  });

  it("does not borrow the billing region when the evidence points elsewhere", () => {
    const result = place({
      supplyKind: "DIGITAL",
      billing: { countryCode: "US", regionCode: "US-NY" },
      evidence: { billingCountry: "US", ipCountry: "DE", paymentCountry: "DE" },
    });
    expect(result.address).toEqual({ countryCode: "DE" });
  });

  it("falls back to the seller's country when there is no evidence at all", () => {
    const result = place({ supplyKind: "DIGITAL", evidence: {} });
    expect(result.address).toEqual(ORIGIN);
    expect(result.reason).toBe("fallback_origin");
    expect(result.evidence.items).toEqual([]);
  });

  it("derives evidence from the addresses when the caller supplies none", () => {
    const result = place({ supplyKind: "DIGITAL", billing: { countryCode: "fr" } });
    expect(result.address.countryCode).toBe("FR");
  });
});

describe("weighEvidence", () => {
  it("upper-cases, drops blanks, and keeps the source of each item", () => {
    const result = weighEvidence(
      { billingCountry: " fr ", ipCountry: "", paymentCountry: null, shippingCountry: "fr" },
      "require_two_matching",
    );
    expect(result.items).toEqual([
      { source: "billingCountry", countryCode: "FR" },
      { source: "shippingCountry", countryCode: "FR" },
    ]);
    expect(result).toMatchObject({ countryCode: "FR", agreeing: 2, conflict: false });
  });

  it("breaks a tie towards billing, then IP, then payment", () => {
    const result = weighEvidence({ ipCountry: "DE", paymentCountry: "FR" }, "require_two_matching");
    expect(result.countryCode).toBe("DE");
    expect(result.satisfied).toBe(false);
  });

  it("reports no conflict when every item agrees", () => {
    const result = weighEvidence(
      { billingCountry: "IT", ipCountry: "IT", paymentCountry: "IT" },
      "require_two_matching",
    );
    expect(result).toMatchObject({ conflict: false, agreeing: 3, satisfied: true });
  });
});

describe("place of supply — a service supplied in person (#1322)", () => {
  const inPerson = (overrides: Partial<PlaceOfSupplyInput>) =>
    place({ supplyKind: "SERVICE_IN_PERSON", ...overrides });

  it("to a consumer: the supplier's establishment, wherever the customer lives (Art. 45)", () => {
    const result = inPerson({
      billing: { countryCode: "FR" },
      evidence: { billingCountry: "FR", ipCountry: "FR" },
    });
    expect(result.address).toEqual(ORIGIN);
    expect(result.basisUsed).toBe("origin");
    expect(result.reason).toBe("service_supplier_establishment");
    // The evidence is recorded, and decides nothing.
    expect(result.evidence.items).toHaveLength(2);
  });

  it("to a taxable person: the customer's establishment (Art. 44)", () => {
    const billing = { countryCode: "DE", postcode: "10115" };
    const result = inPerson({ billing, buyerIsTaxable: true });
    expect(result.address).toEqual(billing);
    expect(result.basisUsed).toBe("billing");
    expect(result.reason).toBe("service_customer_establishment");
  });

  it("to a taxable person whose establishment is not known: the supplier's, not a guess", () => {
    const result = inPerson({ buyerIsTaxable: true, shipping: { countryCode: "DE" } });
    expect(result.address).toEqual(ORIGIN);
    expect(result.reason).toBe("service_supplier_establishment");
  });

  it("tied to a place: where it is performed, for either customer (Art. 53 and 54)", () => {
    const performedAt = { countryCode: "ES" };
    for (const buyerIsTaxable of [false, true]) {
      const result = inPerson({ performedAt, billing: { countryCode: "DE" }, buyerIsTaxable });
      expect(result.address).toEqual(performedAt);
      expect(result.basisUsed).toBe("destination");
      expect(result.reason).toBe("service_performed");
    }
  });

  it("is not moved by the cross-border threshold, which is a rule about the customer's state", () => {
    const result = inPerson({ performedAt: { countryCode: "ES" }, microBusinessOrigin: true });
    expect(result.address.countryCode).toBe("ES");
  });

  it("the other supplies are where they were: where it is performed is not read for them", () => {
    const digital = place({
      supplyKind: "SERVICE",
      billing: { countryCode: "FR" },
      performedAt: { countryCode: "ES" },
      buyerIsTaxable: true,
    });
    expect(digital.address.countryCode).toBe("FR");
    expect(digital.reason).toBe("digital_evidence_fallback");
    const goods = place({ shipping: { countryCode: "DE" }, performedAt: { countryCode: "ES" } });
    expect(goods.address.countryCode).toBe("DE");
  });
});
