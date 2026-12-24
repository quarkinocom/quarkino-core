/**
 * Check-digit algorithms for identifiers written in digits (a text field's
 * `config.checksum`).
 *
 * Many identifiers a form asks for (a national identity number, a card, a
 * device's IMEI, a tax or company number) end in a digit computed from the
 * others, so a single mistyped digit or two swapped neighbours is caught at
 * the field rather than by whoever later reads the number. The algorithms are
 * generic: which one an identifier uses is the operator's to state, and none
 * is named after the identifier that uses it. python-stdnum keeps the same
 * split (`stdnum.luhn`, `stdnum.iso7064`) between the algorithm and the
 * numbers built on it.
 */

export const CHECKSUM_ALGORITHMS = ["luhn", "mod11_descending"] as const;
export type ChecksumAlgorithm = (typeof CHECKSUM_ALGORITHMS)[number];

export function isChecksumAlgorithm(value: unknown): value is ChecksumAlgorithm {
  return typeof value === "string" && (CHECKSUM_ALGORITHMS as readonly string[]).includes(value);
}

/**
 * Luhn (ISO/IEC 7812-1 Annex B): from the right, every second digit doubled
 * (less nine past nine), and the whole sum a multiple of ten.
 */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Weighted modulus 11, weights descending (`mod11_descending`). There are
 * many incompatible modulus-11 schemes (which weights, which way, what a
 * remainder of 1 or 10 means), so the name says which one: the digits before
 * the last are weighted from the number's length down to 2 and summed, and
 * the remainder of that sum by 11 is read. The check digit is the remainder
 * when it is 0 or 1, and eleven less the remainder otherwise (so it is always
 * a single digit).
 */
function mod11Descending(digits: string): boolean {
  const n = digits.length;
  let sum = 0;
  for (let i = 0; i < n - 1; i += 1) sum += (digits.charCodeAt(i) - 48) * (n - i);
  const remainder = sum % 11;
  const expected = remainder < 2 ? remainder : 11 - remainder;
  return digits.charCodeAt(n - 1) - 48 === expected;
}

/**
 * Whether `value`, all ASCII digits, passes `algorithm`. Anything that is not
 * a run of at least two digits fails: a check digit needs something to check.
 */
export function passesCheckDigit(algorithm: ChecksumAlgorithm, value: string): boolean {
  if (!/^\d{2,}$/.test(value)) return false;
  switch (algorithm) {
    case "luhn":
      return luhn(value);
    case "mod11_descending":
      return mod11Descending(value);
  }
}
