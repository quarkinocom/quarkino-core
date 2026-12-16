import { describe, expect, it } from "vitest";
import { describeUnconvertible } from "./spend.js";

/**
 * The line an alert body carries for spend that could not be converted (M68
 * T68.3, #686 AC 2). What `convertSpend` puts in the list is
 * `test/integration/spend-conversion.test.ts`'s; this is only the rendering.
 */
describe("describeUnconvertible", () => {
  it("is empty when there is nothing, so an alert never says 'unconvertible' about none", () => {
    expect(describeUnconvertible([])).toBe("");
  });

  it("names every amount with its currency, in one stable order whatever the input's", () => {
    const line = describeUnconvertible([
      { currencyCode: "USD", costMinor: 500, reason: "no_rate" },
      { currencyCode: "GBP", costMinor: 120, reason: "unknown_currency" },
      { currencyCode: "USD", costMinor: 30, reason: "no_rate" },
    ]);
    // Sorted as text, so two runs over the same period read the same line.
    expect(line).toBe("120 GBP, 30 USD, 500 USD");
  });
});
