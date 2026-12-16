import { describe, expect, it } from "vitest";
import {
  CHECKSUM_COUNTRIES,
  countryForVatPrefix,
  isEuVatCountry,
  maskVatId,
  normalizeVatId,
  parseVatId,
  validateVatIdFormat,
  vatPrefixForCountry,
} from "./vat-id.js";

/**
 * The VAT-id battery (M29 T29.8 AC10) — entirely offline: no VIES, no network.
 *
 * Every "valid" sample below was checked by hand against the published
 * algorithm for its state. The mutation sweep is what stops a checksum that
 * silently returns `true` from passing this file: for each sample, corrupting a
 * digit MUST be rejected by a state we claim to checksum.
 */

/** [vat id, the state's VAT prefix] — one per checksummed member state. */
const VALID: [string, string][] = [
  ["ATU13585627", "AT"],
  ["BE0776091951", "BE"],
  ["DE136695976", "DE"],
  ["DK13585628", "DK"],
  ["EE100931558", "EE"],
  ["EL094259216", "EL"],
  ["ES12345678Z", "ES"],
  ["FI20774740", "FI"],
  ["FR40303265045", "FR"],
  ["HU12892312", "HU"],
  ["IE1234567T", "IE"],
  ["IT00000010215", "IT"],
  ["LU10000356", "LU"],
  ["PL5260001246", "PL"],
  ["PT501442600", "PT"],
  ["SE556188840401", "SE"],
  ["SI15012557", "SI"],
  ["SK2020317068", "SK"],
];

describe("VAT id — normalization", () => {
  it("upper-cases and strips punctuation and spaces", () => {
    expect(normalizeVatId(" it 000-000.102 15 ")).toBe("IT00000010215");
  });

  it("splits a country prefix from the national number", () => {
    expect(parseVatId("IT00000010215")).toEqual({ countryCode: "IT", number: "00000010215" });
  });

  it("refuses a prefix that names no member state", () => {
    expect(parseVatId("ZZ123456789")).toBeNull();
  });

  it("maps Greece between its ISO code and its VAT prefix", () => {
    expect(vatPrefixForCountry("gr")).toBe("EL");
    expect(countryForVatPrefix("EL")).toBe("GR");
    expect(vatPrefixForCountry("it")).toBe("IT");
  });

  it("treats Northern Ireland as inside the VAT area, and the UK as outside", () => {
    expect(isEuVatCountry("XI")).toBe(true);
    expect(isEuVatCountry("GB")).toBe(false);
    expect(isEuVatCountry("US")).toBe(false);
    expect(isEuVatCountry(null)).toBe(false);
    expect(isEuVatCountry("GR")).toBe(true);
  });

  it("masks a stored id down to its country and last two characters", () => {
    expect(maskVatId("IT00000010215")).toBe("IT•••••••••15");
    expect(maskVatId(null)).toBeNull();
    expect(maskVatId("IT12")).toBe("••••");
  });
});

describe("VAT id — checksums (offline)", () => {
  it.each(VALID)("accepts %s and reports the checksum as verified", (vatId, country) => {
    const result = validateVatIdFormat(vatId);
    expect(result).toMatchObject({
      valid: true,
      countryCode: country,
      checksumVerified: true,
      normalized: vatId,
    });
  });

  it.each(VALID)("rejects %s once a digit is corrupted", (vatId) => {
    // Bump the last digit that isn't the sample's own check position, so the
    // number stays well-formed and only the checksum can reject it.
    const index = [...vatId].findIndex((c, i) => i > 2 && /[0-9]/.test(c));
    const digit = Number(vatId[index]);
    const mutated = `${vatId.slice(0, index)}${(digit + 1) % 10}${vatId.slice(index + 1)}`;
    expect(validateVatIdFormat(mutated)).toMatchObject({ valid: false, reason: "bad_checksum" });
  });

  it("covers at least eight member states with a real checksum", () => {
    expect(CHECKSUM_COUNTRIES.length).toBeGreaterThanOrEqual(8);
  });
});

describe("VAT id — rejection reasons", () => {
  it("reports an empty input", () => {
    expect(validateVatIdFormat("")).toMatchObject({ valid: false, reason: "empty" });
    expect(validateVatIdFormat(null)).toMatchObject({ valid: false, reason: "empty" });
    expect(validateVatIdFormat(undefined)).toMatchObject({ valid: false, reason: "empty" });
  });

  it("reports an unknown country", () => {
    expect(validateVatIdFormat("ZZ12345678")).toMatchObject({
      valid: false,
      reason: "unknown_country",
      countryCode: null,
    });
  });

  it("reports a malformed national number before trying a checksum", () => {
    expect(validateVatIdFormat("IT123")).toMatchObject({
      valid: false,
      reason: "bad_format",
      countryCode: "IT",
    });
    expect(validateVatIdFormat("DE1234567890")).toMatchObject({ reason: "bad_format" });
    expect(validateVatIdFormat("ATX13585627")).toMatchObject({ reason: "bad_format" });
  });

  it("rejects a well-formed number whose check digit is simply wrong", () => {
    expect(validateVatIdFormat("PL8888888880")).toMatchObject({
      valid: false,
      reason: "bad_checksum",
    });
  });

  it("rejects a Finnish number whose check digit would have to be 10", () => {
    // Σ ≡ 1 (mod 11) needs an unrepresentable check digit — no such id exists.
    expect(validateVatIdFormat("FI00000060")).toMatchObject({
      valid: false,
      reason: "bad_checksum",
    });
  });
});

describe("VAT id — states validated by format alone", () => {
  const formatOnly = ["NL004495445B01", "CZ12345678", "HR12345678901", "XI123456789"];

  it.each(formatOnly)("%s passes but is not claimed as checksum-verified", (vatId) => {
    expect(validateVatIdFormat(vatId)).toMatchObject({ valid: true, checksumVerified: false });
  });

  it("still enforces the syntax of a format-only state", () => {
    expect(validateVatIdFormat("NL004495445X01")).toMatchObject({
      valid: false,
      reason: "bad_format",
    });
  });

  it("passes a Spanish legal-entity id without claiming to have verified it", () => {
    expect(validateVatIdFormat("ESA28015865")).toMatchObject({
      valid: true,
      checksumVerified: false,
    });
  });

  it("passes a French alphanumeric key without claiming to have verified it", () => {
    expect(validateVatIdFormat("FR2B303265045")).toMatchObject({
      valid: true,
      checksumVerified: false,
    });
  });
});
