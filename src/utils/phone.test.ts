import { describe, expect, it } from "vitest";
import { completePhoneNumber, normalisePhoneNumber, phoneSearchDigits } from "./phone.js";
import { normalise } from "../services/auth/identifiers.js";

/**
 * The one E.164 normaliser (M54 T54.1 AC3).
 *
 * `sms-twilio.provider.test.ts` already covers the cases this function was
 * written for and keeps covering them through the re-export. What is tested
 * HERE is what M54 added: that storing a contact number and looking up a login
 * identifier are two different questions, answered by two functions that do not
 * agree — and that the difference is the point rather than a bug somebody will
 * later "fix" by pointing both at one of them.
 */
describe("normalisePhoneNumber (the storage form)", () => {
  it("strips the punctuation a contacts app pastes", () => {
    expect(normalisePhoneNumber("+39 340 123 4567")).toBe("+393401234567");
    expect(normalisePhoneNumber("+1 (415) 555-0132")).toBe("+14155550132");
    // A non-breaking hyphen and a figure dash, which is what actually arrives
    // when somebody copies a number out of a phone's address book.
    expect(normalisePhoneNumber("+44‐7700‐900123")).toBe("+447700900123");
  });

  it("reads a leading 00 as the same number written the other way", () => {
    expect(normalisePhoneNumber("00393401234567")).toBe("+393401234567");
  });

  it("refuses a number it would have to guess a country code for", () => {
    expect(normalisePhoneNumber("3401234567")).toBeNull();
    expect(normalisePhoneNumber("0340 123 4567")).toBeNull();
    expect(normalisePhoneNumber("+0123456789")).toBeNull();
    expect(normalisePhoneNumber("")).toBeNull();
    expect(normalisePhoneNumber("not a number")).toBeNull();
  });

  it("holds the E.164 length bounds at both ends", () => {
    // Seven digits after the `+` is the shortest E.164 number; sixteen is one
    // past the longest. Both bounds, because an off-by-one here refuses real
    // numbers in a handful of countries and nobody would look at the regex.
    expect(normalisePhoneNumber("+1234567")).toBe("+1234567");
    expect(normalisePhoneNumber("+123456")).toBeNull();
    expect(normalisePhoneNumber("+123456789012345")).toBe("+123456789012345");
    expect(normalisePhoneNumber("+1234567890123456")).toBeNull();
  });

  it("is STRICTER than the login-identifier normaliser, deliberately", () => {
    // The case that makes the two functions worth keeping apart. A national
    // format is a legitimate way to name an existing account and a useless way
    // to store a number a courier will dial, so the lookup accepts it and the
    // storage form does not. Pointing both at one implementation breaks one of
    // the two, and which one depends on which was chosen.
    const national = "3401234567";
    expect(normalise("phone", national)).toBe(national);
    expect(normalisePhoneNumber(national)).toBeNull();
  });
});

describe("completePhoneNumber (a number as somebody wrote it)", () => {
  it("takes a number written with its country code as written, whatever the instance's is", () => {
    expect(completePhoneNumber("+39 340 123 4567", "98")).toBe("+393401234567");
    expect(completePhoneNumber("00393401234567", null)).toBe("+393401234567");
  });

  it("completes a national number with the instance's calling code, dropping the trunk zero", () => {
    expect(completePhoneNumber("0912 123 4567", "98")).toBe("+989121234567");
    expect(completePhoneNumber("(0912) 123-4567", "98")).toBe("+989121234567");
  });

  it("reads Persian and Arabic digits as the digits they are", () => {
    expect(completePhoneNumber("۰۹۱۲ ۱۲۳ ۴۵۶۷", "98")).toBe("+989121234567");
    expect(completePhoneNumber("٠٩١٢١٢٣٤٥٦٧", "98")).toBe("+989121234567");
    expect(completePhoneNumber("+۹۸۹۱۲۱۲۳۴۵۶۷", null)).toBe("+989121234567");
    // A number copied out of a right-to-left contacts app carries direction marks.
    expect(completePhoneNumber("\u200e+98 912 123 4567\u200f", null)).toBe("+989121234567");
    expect(normalisePhoneNumber("۰۰۹۸۹۱۲۱۲۳۴۵۶۷")).toBe("+989121234567");
  });

  it("guesses no country: with no calling code a national number is not a number", () => {
    expect(completePhoneNumber("0912 123 4567", null)).toBeNull();
  });

  it("completes only the national form, never a bare run of digits", () => {
    // No trunk zero: it may be a subscriber number, or a country code somebody
    // wrote without the plus. Prefixing the calling code would decide which.
    expect(completePhoneNumber("9121234567", "98")).toBeNull();
    expect(completePhoneNumber("", "98")).toBeNull();
    expect(completePhoneNumber("not a number", "98")).toBeNull();
  });
});

describe('normalise("phone") (the lookup form) folds the digits too', () => {
  it("reads Persian and Arabic digits as ASCII", () => {
    expect(normalise("phone", "۰۹۱۲۱۲۳۴۵۶۷")).toBe("09121234567");
    expect(normalise("phone", "٠٩١٢-١٢٣-٤٥٦٧")).toBe("09121234567");
    expect(normalise("phone", "+۹۸ ۹۱۲ ۱۲۳ ۴۵۶۷")).toBe("+989121234567");
  });
});

describe("the digits an operator's search looks for in a stored number", () => {
  it.each([
    ["0912 123 4567", "98", ["09121234567", "9121234567"]],
    ["۰۹۱۲۱۲۳۴۵۶۷", "98", ["09121234567", "9121234567"]],
    ["+98 912 123 4567", "98", ["989121234567", "9121234567"]],
    ["00989121234567", "98", ["00989121234567", "9121234567"]],
    ["9121234567", "98", ["9121234567"]],
    // A part of one: its own digits, never the calling code's to drop.
    ["0912 1", "98", ["09121", "9121"]],
    ["98912", "98", ["98912"]],
    ["012", "98", ["012"]],
    // Another country's number, and a shop that has set no code.
    ["+393401234567", "98", ["393401234567"]],
    ["0912 123 4567", null, ["09121234567", "9121234567"]],
  ])("%s with %s", (typed, code, digits) => {
    expect(phoneSearchDigits(typed, code)).toEqual(digits);
  });

  it.each(["", "+", "sara", "sara 0912", "INV-2027-1", "a@b.test"])("%j is no number", (typed) => {
    expect(phoneSearchDigits(typed, "98")).toEqual([]);
  });
});
