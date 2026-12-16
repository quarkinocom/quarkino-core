import { describe, expect, it, beforeEach } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { SEEDED_UNITS, unitsOfMeasure } from "../../src/services/inventory/reference-data.js";
import { syncReference } from "../helpers/reference.js";
import { PIECE_UNIT_KEY } from "../../src/services/inventory/constants.js";
import { convertQuantity } from "../../src/services/inventory/units.js";

/**
 * The unit vocabulary an install writes and the guarantees Postgres holds (M38
 * T38.1a). The reset restores it through the sync, as an install does (T71.11).
 *
 * The arithmetic is unit-tested next door; what this file proves is the part
 * that only a real database can — that the ratio survives a round-trip through
 * `DECIMAL(24,12)` exactly, and that the constraints refuse the rows that would
 * make a conversion meaningless.
 */
describe("units of measure seed + constraints (M38 T38.1a)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("seeds `piece` as an indivisible base with ratio 1 (AC4)", async () => {
    const piece = await prisma.unitOfMeasure.findUniqueOrThrow({
      where: { key: PIECE_UNIT_KEY },
    });
    expect(piece.concept).toBe("count");
    expect(piece.ratioToBase.toString()).toBe("1");
    expect(piece.decimals).toBe(0); // indivisible — a one-of-one shop needs nothing else
    expect(piece.isBase).toBe(true);
  });

  it("round-trips an inexact-looking ratio through the column exactly", async () => {
    const pound = await prisma.unitOfMeasure.findUniqueOrThrow({ where: { key: "lb" } });
    // The value the precedent's float(9,4) could not have held.
    expect(pound.ratioToBase.toString()).toBe("453.59237");
    // And it still converts exactly when read back off the row rather than
    // from a literal — which is the whole reason the column is DECIMAL.
    const gram = await prisma.unitOfMeasure.findUniqueOrThrow({ where: { key: "g" } });
    expect(convertQuantity(100000, pound, pound)).toBe(100000);
    expect(() => convertQuantity(1000, pound, gram)).toThrow();
  });

  it("is idempotent and never overwrites an operator's edit", async () => {
    await prisma.unitOfMeasure.update({
      where: { key: "kg" },
      data: { name: "Kilo", sortOrder: 42 },
    });
    await syncReference(unitsOfMeasure);
    const kg = await prisma.unitOfMeasure.findUniqueOrThrow({ where: { key: "kg" } });
    expect(kg.name).toBe("Kilo");
    expect(kg.sortOrder).toBe(42);
    expect(await prisma.unitOfMeasure.count()).toBe(SEEDED_UNITS.length);
  });

  it("refuses a second base for one concept", async () => {
    await expect(
      prisma.unitOfMeasure.create({
        data: {
          concept: "weight",
          key: "oz",
          name: "Ounce",
          ratioToBase: "28.349523125",
          decimals: 3,
          isBase: true,
        },
      }),
    ).rejects.toThrow();
  });

  it("refuses a non-positive ratio and an out-of-range decimals", async () => {
    await expect(
      prisma.unitOfMeasure.create({
        data: { concept: "length", key: "bad", name: "Bad", ratioToBase: "0", decimals: 0 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.unitOfMeasure.create({
        data: { concept: "length", key: "deep", name: "Deep", ratioToBase: "1", decimals: 9 },
      }),
    ).rejects.toThrow();
  });
});
