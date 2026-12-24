import { describe, expect, it } from "vitest";
import { isChecksumAlgorithm, passesCheckDigit } from "./check-digit.js";

describe("passesCheckDigit — luhn", () => {
  it("accepts the published test numbers", () => {
    // ISO/IEC 7812 test card numbers and the textbook example.
    expect(passesCheckDigit("luhn", "79927398713")).toBe(true);
    expect(passesCheckDigit("luhn", "4111111111111111")).toBe(true);
    expect(passesCheckDigit("luhn", "490154203237518")).toBe(true); // an IMEI
  });

  it("refuses a mistyped digit and two swapped neighbours", () => {
    expect(passesCheckDigit("luhn", "79927398710")).toBe(false);
    expect(passesCheckDigit("luhn", "79927398731")).toBe(false);
  });
});

describe("passesCheckDigit — mod11_descending", () => {
  it("accepts a number whose last digit is the weighted remainder's check", () => {
    // 0 0 1 3 5 4 2 8 9 x: weights 10..2 → sum 0+0+8+21+30+20+8+24+18 = 129,
    // 129 % 11 = 8, check = 11 - 8 = 3.
    expect(passesCheckDigit("mod11_descending", "0013542893")).toBe(true);
    // A remainder of 0 or 1 is its own check digit.
    // 1 0 0 0 0 0 0 0 0 x: sum 10, 10 % 11 = 10 → check 1.
    expect(passesCheckDigit("mod11_descending", "1000000001")).toBe(true);
    // 0 0 0 0 0 0 0 0 1 x: sum 2 → check 9.
    expect(passesCheckDigit("mod11_descending", "0000000019")).toBe(true);
    // 0 0 0 0 0 0 0 0 0 x: sum 0 → check 0.
    expect(passesCheckDigit("mod11_descending", "0000000000")).toBe(true);
    // 1 1 x: weights 3,2 → 5 → 6.
    expect(passesCheckDigit("mod11_descending", "116")).toBe(true);
  });

  it("refuses a mistyped digit and two swapped neighbours", () => {
    expect(passesCheckDigit("mod11_descending", "0013542894")).toBe(false);
    expect(passesCheckDigit("mod11_descending", "0013542983")).toBe(false);
  });
});

describe("passesCheckDigit — what is not a number", () => {
  it("refuses anything but a run of at least two ASCII digits", () => {
    expect(passesCheckDigit("luhn", "")).toBe(false);
    expect(passesCheckDigit("luhn", "0")).toBe(false);
    expect(passesCheckDigit("luhn", "7992 7398 713")).toBe(false);
    expect(passesCheckDigit("mod11_descending", "00135428x3")).toBe(false);
  });

  it("knows its algorithms by name and nothing else", () => {
    expect(isChecksumAlgorithm("luhn")).toBe(true);
    expect(isChecksumAlgorithm("mod11_descending")).toBe(true);
    expect(isChecksumAlgorithm("mod97")).toBe(false);
    expect(isChecksumAlgorithm(11)).toBe(false);
  });
});
