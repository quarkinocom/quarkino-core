import { describe, expect, it } from "vitest";
import { smsEncodingOf, smsPartsFor, smsPartsOf } from "./sms-parts.js";

describe("smsPartsOf — the parts a text message is sent as (#1385)", () => {
  it("GSM-7: 160 septets are one part, 161 are two of 153, and 307 are three", () => {
    expect(smsPartsOf("a".repeat(160))).toEqual({ encoding: "gsm7", units: 160, parts: 1 });
    expect(smsPartsOf("a".repeat(161))).toEqual({ encoding: "gsm7", units: 161, parts: 2 });
    expect(smsPartsFor("a".repeat(306))).toBe(2);
    expect(smsPartsFor("a".repeat(307))).toBe(3);
  });

  it("an empty text is still one message", () => {
    expect(smsPartsOf("")).toEqual({ encoding: "gsm7", units: 0, parts: 1 });
  });

  it("GSM-7's own letters outside ASCII keep a text in GSM-7: é, £, Ä, Δ, line breaks", () => {
    expect(smsEncodingOf("Café à 5£ — no")).toBe("ucs2"); // the dash is not in the alphabet
    expect(smsEncodingOf("Café à 5£, ÄΔ\r\nok")).toBe("gsm7");
    expect(smsPartsOf("é".repeat(160))).toEqual({ encoding: "gsm7", units: 160, parts: 1 });
  });

  it("an extension character counts two septets: 80 `€` fill one part, 81 need two", () => {
    expect(smsPartsOf("€".repeat(80))).toEqual({ encoding: "gsm7", units: 160, parts: 1 });
    expect(smsPartsOf("€".repeat(81))).toEqual({ encoding: "gsm7", units: 162, parts: 2 });
    for (const char of ["\f", "^", "{", "}", "\\", "[", "~", "]", "|", "€"]) {
      expect(smsPartsOf(char).units, JSON.stringify(char)).toBe(2);
    }
    // 159 letters and one `{` are 161 septets: no longer one part.
    expect(smsPartsFor("a".repeat(159) + "{")).toBe(2);
  });

  it("an escape and its character are never cut between two parts", () => {
    // 152 letters, then `€`: 154 septets would cross the 153 a part holds, so
    // the `€` begins the second part, which then holds 2 + 152 = 154: three.
    const text = "a".repeat(152) + "€" + "a".repeat(152);
    expect(smsPartsFor(text)).toBe(3);
    // Packed without that rule its 306 septets would be exactly two parts.
    expect(smsPartsOf(text).units).toBe(2 * 153);
  });

  it("UCS-2: a Persian text is 70 to one part and 67 to each of several", () => {
    expect(smsPartsOf("س".repeat(70))).toEqual({ encoding: "ucs2", units: 70, parts: 1 });
    expect(smsPartsOf("س".repeat(71))).toEqual({ encoding: "ucs2", units: 71, parts: 2 });
    expect(smsPartsFor("س".repeat(134))).toBe(2);
    expect(smsPartsFor("س".repeat(135))).toBe(3);
  });

  it("one character outside GSM-7 sends the whole text as UCS-2", () => {
    expect(smsPartsOf("a".repeat(100) + "س")).toEqual({ encoding: "ucs2", units: 101, parts: 2 });
    expect(smsEncodingOf("`")).toBe("ucs2");
    expect(smsEncodingOf("\t")).toBe("ucs2");
  });

  it("an emoji beyond the basic plane is two UTF-16 units, and a pair is never cut", () => {
    expect(smsPartsOf("😀".repeat(35))).toEqual({ encoding: "ucs2", units: 70, parts: 1 });
    expect(smsPartsOf("😀".repeat(36))).toEqual({ encoding: "ucs2", units: 72, parts: 2 });
    // 66 units, then an emoji: 68 would cross 67, so it begins the second part,
    // which then holds 2 + 66 = 68: three, where 134 units cut anywhere are two.
    const text = "س".repeat(66) + "😀" + "س".repeat(66);
    expect(smsPartsOf(text)).toEqual({ encoding: "ucs2", units: 2 * 67, parts: 3 });
  });
});
