import { describe, expect, it } from "vitest";
import { lineTotalMinor } from "../../src/services/inventory/unit-price.js";
import {
  validateOptionValues,
  optionFieldsOf,
  optionSignature,
} from "../../src/services/inventory/options.js";
import { AppError } from "../../src/utils/app-error.js";
import type { ResolvedContentField } from "../../src/models/content/field.types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * Price per quantity, and the option axes a unit varies along (M38 T38.1c).
 *
 * AC1 is the test that catches a float creeping back in: 12.00 per 1000 g,
 * 250 g bought, 3.00 charged — asserted to the minor unit.
 */

const EUR = { code: "EUR", minorUnit: 2, roundingMode: "HALF_UP" as const };

describe("price per quantity (M38 T38.1c)", () => {
  it("charges exactly 3.00 for 250 g of something priced 12.00 per 1000 g (AC1)", () => {
    expect(lineTotalMinor(1200, 250, 1000, EUR)).toBe(300);
  });

  it("leaves an implicit unit's price exactly as it was (AC2)", () => {
    // `priceQuantity = 1` is what every unit the T38.1b backfill minted carries.
    for (const amount of [0, 1, 999, 1_500_000]) {
      expect(lineTotalMinor(amount, 1, 1, EUR)).toBe(amount);
    }
    // …and a quantity of N is simply N times it, with nothing to round.
    expect(lineTotalMinor(1_500_000, 3, 1, EUR)).toBe(4_500_000);
  });

  it("rounds once at the line total, in the currency's own mode (AC5)", () => {
    // 12.00 per 8 g, 1 g bought = 1.50 exactly.
    expect(lineTotalMinor(1200, 1, 8, EUR)).toBe(150);
    // 1.00 per 8 g, 1 g bought = 12.5 minor units — the half-unit boundary.
    expect(lineTotalMinor(100, 1, 8, EUR)).toBe(13); // HALF_UP
    expect(lineTotalMinor(100, 1, 8, { ...EUR, roundingMode: "HALF_EVEN" })).toBe(12);
    expect(lineTotalMinor(100, 1, 8, { ...EUR, roundingMode: "DOWN" })).toBe(12);
    expect(lineTotalMinor(100, 1, 8, { ...EUR, roundingMode: "UP" })).toBe(13);
  });

  it("rounds the TOTAL, never the per-unit price", () => {
    // 1.00 per 3 g. Rounding per unit first gives 33 × 3 = 99; rounding once at
    // the total gives 100, which is what the customer is actually charged and
    // what the shop's own arithmetic must agree with.
    expect(lineTotalMinor(100, 3, 3, EUR)).toBe(100);
    expect(Math.round(100 / 3) * 3).toBe(99); // the mistake, stated so the test says why
  });

  it("does not lose precision on a total a double could not hold", () => {
    // amountMinor × quantity here exceeds 2^53; the BigInt path keeps it exact.
    expect(lineTotalMinor(1_000_000_007, 9_007_199, 1, EUR)).toBe(9_007_199_063_050_393);
  });

  it("refuses a nonsensical quantity or price basis", () => {
    expect(() => lineTotalMinor(100, -1, 1, EUR)).toThrow(/non-negative integer/);
    expect(() => lineTotalMinor(100, 1.5, 1, EUR)).toThrow(/non-negative integer/);
    expect(() => lineTotalMinor(100, 1, 0, EUR)).toThrow(/positive integer/);
  });
});

describe("variant options come from the field registry (M38 T38.1c)", () => {
  const size: ResolvedContentField = {
    key: "size",
    label: "Size",
    type: "SELECT",
    required: false,
    config: {
      variantOption: true,
      options: [
        { value: "41", label: "41" },
        { value: "42", label: "42" },
      ],
    },
  };
  const colour: ResolvedContentField = {
    key: "colour",
    label: "Colour",
    type: "SELECT",
    required: false,
    config: {
      variantOption: true,
      options: [{ value: "black", label: "Black" }],
    },
  };
  const tagline: ResolvedContentField = {
    key: "tagline",
    label: "Tagline",
    type: "TEXT",
    required: false,
    config: null,
  };

  /** The message key a refusal carries for one field. */
  function fieldsOf(run: () => unknown): Record<string, string> {
    try {
      run();
    } catch (error) {
      if (error instanceof AppError) return (error.details?.fields ?? {}) as Record<string, string>;
      throw error;
    }
    throw new Error("expected a refusal");
  }

  it("picks out exactly the fields declaring themselves an axis", () => {
    expect(optionFieldsOf([tagline, size, colour]).map((f) => f.key)).toEqual(["size", "colour"]);
    expect(optionFieldsOf([tagline])).toEqual([]);
  });

  it("accepts a value for every declared axis", () => {
    expect(validateOptionValues({ size: "42", colour: "black" }, [size, colour])).toEqual({
      size: "42",
      colour: "black",
    });
  });

  it("refuses a value the field's own options do not contain", () => {
    // The same refusal the content editor would give — one engine, one answer.
    expect(
      fieldsOf(() => validateOptionValues({ size: "44", colour: "black" }, [size, colour])),
    ).toHaveProperty("size");
  });

  it("refuses a unit that does not say which variant it is", () => {
    expect(fieldsOf(() => validateOptionValues({ size: "42" }, [size, colour]))).toHaveProperty(
      "colour",
    );
  });

  it("refuses a key nobody declared as an axis", () => {
    expect(
      fieldsOf(() =>
        validateOptionValues({ size: "42", colour: "black", finish: "matte" }, [size, colour]),
      ),
      // The RENDERED sentence, not the key (#1099). These values go into
      // `details.fields`, which the error handler localises with the ERROR's
      // params — and this refusal is thrown with none, so a key carrying
      // `{field}` would reach the panel with the brace in it. Asserting the
      // sentence also asserts the binding.
    ).toMatchObject({
      finish: "“finish” is not one of the options this product's units vary by.",
    });
  });

  it("treats a product with no axes as having exactly one combination", () => {
    expect(validateOptionValues({}, [])).toEqual({});
    expect(validateOptionValues(undefined, [])).toEqual({});
  });

  it("identifies a combination independently of key order", () => {
    expect(optionSignature({ size: "42", colour: "black" })).toBe(
      optionSignature({ colour: "black", size: "42" }),
    );
    expect(optionSignature({ size: "41" })).not.toBe(optionSignature({ size: "42" }));
  });
});
