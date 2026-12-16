import { describe, expect, it } from "vitest";
import { parseAcceptLanguage } from "../../src/i18n/accept-language.js";

/** M27 T27.2 — the pure Accept-Language parser (RFC 7231, malformed-tolerant). */
describe("parseAcceptLanguage", () => {
  it("orders by q-value, emits regional tag then its base", () => {
    expect(parseAcceptLanguage("fa-IR,fa;q=0.9,en;q=0.5")).toEqual(["fa-ir", "fa", "en"]);
    expect(parseAcceptLanguage("en-US,en;q=0.9")).toEqual(["en-us", "en"]);
  });

  it("sorts strictly by q descending (not header order)", () => {
    expect(parseAcceptLanguage("en;q=0.5,fa;q=0.9")).toEqual(["fa", "en"]);
  });

  it("lower-cases and de-dupes", () => {
    expect(parseAcceptLanguage("EN, en, En")).toEqual(["en"]);
  });

  it("drops q=0 and the wildcard", () => {
    expect(parseAcceptLanguage("en;q=0, fa")).toEqual(["fa"]);
    expect(parseAcceptLanguage("*")).toEqual([]);
    expect(parseAcceptLanguage("*;q=0.5, de")).toEqual(["de"]);
  });

  it("never throws on garbage / empty input", () => {
    expect(parseAcceptLanguage(undefined)).toEqual([]);
    expect(parseAcceptLanguage("")).toEqual([]);
    expect(parseAcceptLanguage(";;;q=x")).toEqual([]);
    expect(parseAcceptLanguage("   ")).toEqual([]);
    // an out-of-range q clamps rather than throwing
    expect(parseAcceptLanguage("en;q=9.9")).toEqual(["en"]);
  });

  it("accepts an array header (joins it)", () => {
    expect(parseAcceptLanguage(["fa", "en;q=0.1"])).toEqual(["fa", "en"]);
  });
});
