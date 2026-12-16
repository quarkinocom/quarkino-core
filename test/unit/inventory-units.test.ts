import { describe, expect, it } from "vitest";
import {
  convertQuantity,
  formatQuantity,
  scaleRatio,
  toQuantity,
  type UnitOfMeasureLike,
} from "../../src/services/inventory/units.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * Unit arithmetic (M38 T38.1a).
 *
 * AC1 and AC3 exist specifically to prevent the precedent's float choice, and
 * the breakdown says to write them first. They are the first two tests here.
 */

const PIECE: UnitOfMeasureLike = {
  key: "piece",
  concept: "count",
  ratioToBase: "1",
  decimals: 0,
};
const GRAM: UnitOfMeasureLike = { key: "g", concept: "weight", ratioToBase: "1", decimals: 0 };
const KILOGRAM: UnitOfMeasureLike = {
  key: "kg",
  concept: "weight",
  ratioToBase: "1000",
  decimals: 3,
};
const POUND: UnitOfMeasureLike = {
  key: "lb",
  concept: "weight",
  ratioToBase: "453.59237",
  decimals: 3,
};

/** The message key a refusal carries, so a test asserts the key not the prose. */
function keyOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.messageKey ?? "(no key)";
    throw error;
  }
  throw new Error("expected a refusal, got a value");
}

describe("quantity arithmetic is exact (M38 T38.1a, D38.1)", () => {
  it("adds 0.1 kg and 0.2 kg to exactly 0.3 kg — the sum a float gets wrong (AC1)", () => {
    // The canonical float surprise, stated in the units the API accepts.
    expect(0.1 + 0.2).not.toBe(0.3); // the thing being avoided, asserted so the test says why
    const a = toQuantity("0.1", KILOGRAM);
    const b = toQuantity("0.2", KILOGRAM);
    expect(a).toBe(100);
    expect(b).toBe(200);
    expect(a + b).toBe(300);
    expect(formatQuantity(a + b, KILOGRAM)).toBe("0.300");
    // And the same mass read in the base unit is exactly 300 g, not 299.999….
    expect(convertQuantity(a + b, KILOGRAM, GRAM)).toBe(300);
  });

  it("converts exactly in both directions within a concept (AC1)", () => {
    expect(convertQuantity(2000, KILOGRAM, GRAM)).toBe(2000); // 2.000 kg → 2000 g
    expect(convertQuantity(2000, GRAM, KILOGRAM)).toBe(2000); // 2000 g → 2.000 kg
    expect(convertQuantity(1, KILOGRAM, GRAM)).toBe(1); // 0.001 kg → 1 g
    expect(convertQuantity(500, KILOGRAM, GRAM)).toBe(500);
  });

  it("refuses a conversion across concepts, with a keyed error (AC2)", () => {
    expect(keyOf(() => convertQuantity(1, PIECE, KILOGRAM))).toBe(
      "inventory.unit_concept_mismatch",
    );
    expect(keyOf(() => convertQuantity(1, GRAM, PIECE))).toBe("inventory.unit_concept_mismatch");
  });

  it("refuses a conversion that would round rather than rounding it (AC7)", () => {
    // 1 lb is 453.59237 g exactly — not a whole number of grams. The honest
    // answer is a refusal naming both units; "454" would be a stock figure the
    // ledger could never reconcile against.
    expect(keyOf(() => convertQuantity(1000, POUND, GRAM))).toBe(
      "inventory.unit_conversion_inexact",
    );
    // The same mass in a unit that CAN express it exactly is not refused:
    // 100000 lb-thousandths = 100 lb = 45359237 mg… but in grams it is
    // 45359.237, still fractional. A whole number of pounds lands exactly only
    // at multiples of 100000 lb-thousandths.
    expect(convertQuantity(100000, POUND, POUND)).toBe(100000);
  });

  it("refuses a quantity finer than the unit declares (AC5)", () => {
    expect(keyOf(() => toQuantity("0.0001", KILOGRAM))).toBe("inventory.quantity_too_precise");
    expect(toQuantity("0.001", KILOGRAM)).toBe(1);
  });

  it("makes a piece indivisible with no configuration at all (AC8)", () => {
    expect(toQuantity("1", PIECE)).toBe(1);
    expect(toQuantity("3", PIECE)).toBe(3);
    expect(keyOf(() => toQuantity("0.5", PIECE))).toBe("inventory.quantity_too_precise");
    expect(formatQuantity(1, PIECE)).toBe("1");
  });

  it("refuses a non-integer quantity outright", () => {
    expect(keyOf(() => convertQuantity(1.5, KILOGRAM, GRAM))).toBe(
      "inventory.quantity_not_integer",
    );
    expect(keyOf(() => toQuantity("nope", PIECE))).toBe("inventory.quantity_not_a_number");
  });

  it("reads a ratio as an exact scaled integer, and refuses one it cannot", () => {
    expect(scaleRatio("1")).toBe(1_000_000_000_000n);
    expect(scaleRatio("1000")).toBe(1_000_000_000_000_000n);
    // The ratio a float would round, held exactly.
    expect(scaleRatio("453.59237")).toBe(453_592_370_000_000n);
    expect(() => scaleRatio("1e3")).toThrow(/exact positive decimal/);
    expect(() => scaleRatio("-1")).toThrow(/exact positive decimal/);
    expect(() => scaleRatio("0")).toThrow(/positive/);
  });

  it("formats a stored integer back to the decimal an operator reads", () => {
    expect(formatQuantity(300, KILOGRAM)).toBe("0.300");
    expect(formatQuantity(2500, KILOGRAM)).toBe("2.500");
    expect(formatQuantity(0, KILOGRAM)).toBe("0.000");
    expect(formatQuantity(-250, KILOGRAM)).toBe("-0.250");
    expect(formatQuantity(7, PIECE)).toBe("7");
  });
});
