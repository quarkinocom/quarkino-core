import { describe, expect, it } from "vitest";
import { currencyDefaults } from "../../src/lib/money/currency-defaults.js";

/**
 * The base currency's row, derived from its code (M71 T71.4 AC2).
 *
 * Pinned, because the data comes with the runtime: a Node upgrade that
 * carries a CLDR where one of these changed must fail here, before an install
 * stores amounts in the wrong minor unit.
 */
describe("currencyDefaults", () => {
  it("reproduces the seed's euro exactly", () => {
    expect(currencyDefaults("EUR")).toEqual({
      code: "EUR",
      name: "Euro",
      symbol: "€",
      minorUnit: 2,
      symbolPosition: "BEFORE",
      roundingMode: "HALF_UP",
    });
  });

  it("takes each minor unit from CLDR, not from a guess", () => {
    const units = Object.fromEntries(
      ["USD", "GBP", "IRR", "JPY", "TND", "KWD"].map((code) => [
        code,
        currencyDefaults(code).minorUnit,
      ]),
    );
    // The rial is 2 in ISO 4217 and 0 in CLDR; 0 is how the gateway that
    // settles it already holds it.
    expect(units).toEqual({ USD: 2, GBP: 2, IRR: 0, JPY: 0, TND: 3, KWD: 3 });
  });

  it("names and places a currency's symbol", () => {
    expect(currencyDefaults("IRR")).toMatchObject({ name: "Iranian Rial", symbol: "IRR" });
    expect(currencyDefaults("GBP")).toMatchObject({ symbol: "£", symbolPosition: "BEFORE" });
  });

  it("knows the toman, which ISO does not issue", () => {
    expect(currencyDefaults("IRT")).toEqual({
      code: "IRT",
      name: "Iranian Toman",
      symbol: "IRT",
      minorUnit: 0,
      symbolPosition: "BEFORE",
      roundingMode: "HALF_UP",
    });
  });

  it("refuses a code it cannot describe, rather than guessing two digits", () => {
    expect(() => currencyDefaults("ABC")).toThrow(/not a currency this runtime knows/);
    expect(() => currencyDefaults("eur")).toThrow(/not a currency this runtime knows/);
    expect(() => currencyDefaults("")).toThrow(/not a currency this runtime knows/);
  });
});
