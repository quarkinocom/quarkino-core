/**
 * VAT identification numbers (M29 T29.8) — parsing, format and checksum, all
 * **offline**.
 *
 * This module decides one thing: does this string look like a real VAT number
 * for its member state? It never reaches the network. Confirming that the number
 * is *registered* is a separate, remote question answered by the VIES port
 * (`vat-id-validator.ts`), and the two answers are deliberately kept apart —
 * granting a reverse charge on a merely well-formed number is how a seller ends
 * up owing the tax they did not collect.
 *
 * Checksums are implemented for the 18 member states whose algorithm is
 * published and stable. The rest are format-checked only and report
 * `checksumVerified: false` so a caller can tell "we could not disprove it" from
 * "we verified it".
 */

/** ISO country codes as they appear in a VAT number (Greece uses EL, not GR). */
export const EU_VAT_COUNTRIES = [
  "AT",
  "BE",
  "BG",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "EL",
  "ES",
  "FI",
  "FR",
  "HR",
  "HU",
  "IE",
  "IT",
  "LT",
  "LU",
  "LV",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SE",
  "SI",
  "SK",
] as const;

export type EuVatCountry = (typeof EU_VAT_COUNTRIES)[number];

/**
 * Northern Ireland keeps an EU VAT prefix for goods under the Windsor Framework,
 * so it validates and reverse-charges like a member state even though the UK
 * left the union. Listed apart because it is not an EU country.
 */
export const NORTHERN_IRELAND = "XI";

const VAT_PREFIXES = new Set<string>([...EU_VAT_COUNTRIES, NORTHERN_IRELAND]);

/** The ISO 3166-1 code an address carries, for the VAT prefix it uses. */
export function vatPrefixForCountry(countryCode: string): string {
  const upper = countryCode.trim().toUpperCase();
  return upper === "GR" ? "EL" : upper;
}

/** The ISO 3166-1 code for a VAT prefix — the inverse of the above. */
export function countryForVatPrefix(prefix: string): string {
  const upper = prefix.trim().toUpperCase();
  return upper === "EL" ? "GR" : upper;
}

/** Whether a country (ISO or VAT prefix) is inside the EU VAT area. */
export function isEuVatCountry(countryCode: string | null | undefined): boolean {
  if (!countryCode) return false;
  return VAT_PREFIXES.has(vatPrefixForCountry(countryCode));
}

/** Upper-cased, stripped of spaces, dots and dashes — the storable form. */
export function normalizeVatId(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * A VAT id masked for a log line or a non-privileged reader: the country and
 * the last two characters survive, which is enough to recognise a record
 * without disclosing it.
 */
export function maskVatId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = normalizeVatId(raw);
  if (normalized.length <= 4) return "•".repeat(normalized.length);
  return `${normalized.slice(0, 2)}${"•".repeat(normalized.length - 4)}${normalized.slice(-2)}`;
}

export type VatIdInvalidReason = "empty" | "unknown_country" | "bad_format" | "bad_checksum";

export interface VatIdFormatResult {
  valid: boolean;
  /** Upper-cased, punctuation-free. Present even when invalid, for the record. */
  normalized: string;
  /** The VAT prefix (`EL` for Greece), or null when it names no known state. */
  countryCode: string | null;
  /** True only when a checksum algorithm ran AND passed. */
  checksumVerified: boolean;
  reason?: VatIdInvalidReason;
}

/** Per-state syntax; the checksum (when we have one) runs after this passes. */
const FORMATS: Record<string, RegExp> = {
  AT: /^U[0-9]{8}$/,
  BE: /^[01][0-9]{9}$/,
  BG: /^[0-9]{9,10}$/,
  CY: /^[0-9]{8}[A-Z]$/,
  CZ: /^[0-9]{8,10}$/,
  DE: /^[0-9]{9}$/,
  DK: /^[0-9]{8}$/,
  EE: /^[0-9]{9}$/,
  EL: /^[0-9]{9}$/,
  ES: /^[A-Z0-9][0-9]{7}[A-Z0-9]$/,
  FI: /^[0-9]{8}$/,
  FR: /^[A-Z0-9]{2}[0-9]{9}$/,
  HR: /^[0-9]{11}$/,
  HU: /^[0-9]{8}$/,
  IE: /^([0-9]{7}[A-W]|[0-9]{7}[A-W][A-IW]|[0-9][A-Z*+][0-9]{5}[A-W])$/,
  IT: /^[0-9]{11}$/,
  LT: /^([0-9]{9}|[0-9]{12})$/,
  LU: /^[0-9]{8}$/,
  LV: /^[0-9]{11}$/,
  MT: /^[0-9]{8}$/,
  NL: /^[0-9]{9}B[0-9]{2}$/,
  PL: /^[0-9]{10}$/,
  PT: /^[0-9]{9}$/,
  RO: /^[0-9]{2,10}$/,
  SE: /^[0-9]{12}$/,
  SI: /^[0-9]{8}$/,
  SK: /^[0-9]{10}$/,
  XI: /^([0-9]{9}|[0-9]{12}|(GD|HA)[0-9]{3})$/,
};

/** Split a normalized id into its country prefix and the national number. */
export function parseVatId(raw: string): { countryCode: string; number: string } | null {
  const normalized = normalizeVatId(raw);
  if (normalized.length < 3) return null;
  const prefix = normalized.slice(0, 2);
  if (!VAT_PREFIXES.has(prefix)) return null;
  return { countryCode: prefix, number: normalized.slice(2) };
}

/**
 * Format + checksum, offline. A country we know but cannot checksum returns
 * `valid: true, checksumVerified: false` — honest about what was proven.
 */
export function validateVatIdFormat(raw: string | null | undefined): VatIdFormatResult {
  const normalized = raw ? normalizeVatId(raw) : "";
  if (normalized.length === 0) {
    return {
      valid: false,
      normalized,
      countryCode: null,
      checksumVerified: false,
      reason: "empty",
    };
  }
  const parsed = parseVatId(normalized);
  if (!parsed) {
    return {
      valid: false,
      normalized,
      countryCode: null,
      checksumVerified: false,
      reason: "unknown_country",
    };
  }
  const { countryCode, number } = parsed;
  const format = FORMATS[countryCode];
  if (!format?.test(number)) {
    return { valid: false, normalized, countryCode, checksumVerified: false, reason: "bad_format" };
  }
  // `null` means this particular form has no checksum we can apply — a Spanish
  // legal-entity id, a French alphanumeric key. It passes, but unverified.
  const outcome = CHECKSUMS[countryCode]?.(number) ?? null;
  if (outcome === false) {
    return {
      valid: false,
      normalized,
      countryCode,
      checksumVerified: false,
      reason: "bad_checksum",
    };
  }
  return { valid: true, normalized, countryCode, checksumVerified: outcome === true };
}

// ---------------------------------------------------------------------------
// Checksums. Each takes the national number (no country prefix) that has
// already passed its country's format test.
// ---------------------------------------------------------------------------

const digits = (value: string): number[] => [...value].map((c) => c.charCodeAt(0) - 48);

/** Σ(dᵢ × wᵢ) over the first `weights.length` digits. */
function weighted(value: string, weights: number[]): number {
  const d = digits(value);
  return weights.reduce((sum, weight, index) => sum + (d[index] ?? 0) * weight, 0);
}

/** Digit sum of a doubled digit (16 → 7), the Luhn reduction. */
const reduce = (n: number): number => (n > 9 ? n - 9 : n);

/** Austria: U + 8, weights 1,2,1,2,1,2,1 with Luhn reduction; (96 − Σ) mod 10. */
function austria(number: string): boolean {
  const body = number.slice(1);
  const d = digits(body);
  let sum = 0;
  for (let i = 0; i < 7; i += 1) sum += i % 2 === 1 ? reduce((d[i] ?? 0) * 2) : (d[i] ?? 0);
  return (96 - sum) % 10 === d[7];
}

/** Belgium: 97 − (first 8 mod 97) equals the last two digits. */
function belgium(number: string): boolean {
  const head = Number(number.slice(0, 8));
  const check = Number(number.slice(8));
  return 97 - (head % 97) === check;
}

/** Germany: the ISO 7064 MOD 11,10 chain used by the Steuernummer. */
function germany(number: string): boolean {
  const d = digits(number);
  let product = 10;
  for (let i = 0; i < 8; i += 1) {
    const sum = ((d[i] ?? 0) + product) % 10 || 10;
    product = (sum * 2) % 11;
  }
  return (11 - product) % 10 === d[8];
}

/** Denmark: Σ with weights 2,7,6,5,4,3,2,1 must be divisible by 11. */
function denmark(number: string): boolean {
  return weighted(number, [2, 7, 6, 5, 4, 3, 2, 1]) % 11 === 0;
}

/** Estonia: weights 3,7,1 repeating; check = (10 − Σ mod 10) mod 10. */
function estonia(number: string): boolean {
  const sum = weighted(number, [3, 7, 1, 3, 7, 1, 3, 7]);
  return (10 - (sum % 10)) % 10 === digits(number)[8];
}

/** Greece: weights are powers of two, descending; Σ mod 11, ≥10 folds to 0. */
function greece(number: string): boolean {
  const sum = weighted(number, [256, 128, 64, 32, 16, 8, 4, 2]);
  const check = sum % 11;
  return (check > 9 ? 0 : check) === digits(number)[8];
}

/**
 * Spain: only the natural-person form (8 digits + letter) has a checksum we can
 * rely on; the several legal-entity forms report "not applicable".
 */
function spain(number: string): boolean | null {
  if (!/^[0-9]{8}[A-Z]$/.test(number)) return null;
  const letters = "TRWAGMYFPDXBNJZSQVHLCKE";
  return letters[Number(number.slice(0, 8)) % 23] === number[8];
}

/** Finland: weights 7,9,10,5,8,4,2; check = 11 − Σ mod 11 (11 → 0, 10 invalid). */
function finland(number: string): boolean {
  const remainder = weighted(number, [7, 9, 10, 5, 8, 4, 2]) % 11;
  if (remainder === 1) return false; // would need a check digit of 10
  const check = remainder === 0 ? 0 : 11 - remainder;
  return check === digits(number)[7];
}

/** France: the two-character key validates the SIREN when it is numeric. */
function france(number: string): boolean | null {
  const key = number.slice(0, 2);
  if (!/^[0-9]{2}$/.test(key)) return null; // the alphanumeric keys are opaque
  const siren = Number(number.slice(2));
  return (12 + 3 * (siren % 97)) % 97 === Number(key);
}

/** Hungary: weights 9,7,3,1,9,7,3; check = (10 − Σ mod 10) mod 10. */
function hungary(number: string): boolean {
  const sum = weighted(number, [9, 7, 3, 1, 9, 7, 3]);
  return (10 - (sum % 10)) % 10 === digits(number)[7];
}

/** Ireland: the modern 7-digit + letter form; the older 8-character ones abstain. */
function ireland(number: string): boolean | null {
  if (!/^[0-9]{7}[A-W]$/.test(number)) return null;
  const sum = weighted(number, [8, 7, 6, 5, 4, 3, 2]);
  return "WABCDEFGHIJKLMNOPQRSTUV"[sum % 23] === number[7];
}

/** Italy: Luhn over the 11-digit partita IVA. */
function italy(number: string): boolean {
  const d = digits(number);
  let sum = 0;
  for (let i = 0; i < 10; i += 1) sum += i % 2 === 1 ? reduce((d[i] ?? 0) * 2) : (d[i] ?? 0);
  return (10 - (sum % 10)) % 10 === d[10];
}

/** Luxembourg: the first six digits mod 89 equal the last two. */
function luxembourg(number: string): boolean {
  return Number(number.slice(0, 6)) % 89 === Number(number.slice(6));
}

/** Poland: weights 6,5,7,2,3,4,5,6,7; Σ mod 11 is the check digit (10 invalid). */
function poland(number: string): boolean {
  const check = weighted(number, [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11;
  return check !== 10 && check === digits(number)[9];
}

/** Portugal: weights 9…2; check = 11 − Σ mod 11, folding ≥10 to 0. */
function portugal(number: string): boolean {
  const remainder = weighted(number, [9, 8, 7, 6, 5, 4, 3, 2]) % 11;
  const check = 11 - remainder;
  return (check >= 10 ? 0 : check) === digits(number)[8];
}

/** Sweden: Luhn over the first ten digits; the trailing "01" is the branch. */
function sweden(number: string): boolean {
  const d = digits(number.slice(0, 10));
  let sum = 0;
  for (let i = 0; i < 10; i += 1) sum += i % 2 === 0 ? reduce((d[i] ?? 0) * 2) : (d[i] ?? 0);
  return sum % 10 === 0;
}

/** Slovenia: weights 8…2; check = 11 − Σ mod 11 (11 → 0, 10 invalid). */
function slovenia(number: string): boolean {
  const remainder = weighted(number, [8, 7, 6, 5, 4, 3, 2]) % 11;
  const check = 11 - remainder;
  if (check === 10) return false;
  return (check === 11 ? 0 : check) === digits(number)[7];
}

/** Slovakia: the whole ten-digit number is divisible by 11. */
function slovakia(number: string): boolean {
  return Number(number) % 11 === 0;
}

/**
 * The states whose algorithm is published and unambiguous. BG, CY, CZ, HR, LT,
 * LV, MT, NL, RO and XI are intentionally absent: each has several coexisting
 * forms (or, for NL, a post-2020 random identifier) where a checksum would
 * reject legitimate numbers. They validate by format and report
 * `checksumVerified: false`.
 */
const CHECKSUMS: Record<string, (number: string) => boolean | null> = {
  AT: austria,
  BE: belgium,
  DE: germany,
  DK: denmark,
  EE: estonia,
  EL: greece,
  ES: spain,
  FI: finland,
  FR: france,
  HU: hungary,
  IE: ireland,
  IT: italy,
  LU: luxembourg,
  PL: poland,
  PT: portugal,
  SE: sweden,
  SI: slovenia,
  SK: slovakia,
};

/** Which states this build can checksum — surfaced in the admin response. */
export const CHECKSUM_COUNTRIES: readonly string[] = Object.keys(CHECKSUMS);
