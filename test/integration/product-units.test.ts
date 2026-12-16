import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { PIECE_UNIT_KEY } from "../../src/services/inventory/constants.js";
import {
  ensureImplicitUnit,
  listUnitsForEntry,
} from "../../src/repositories/catalog/product-unit.repository.js";
import {
  markProductSold,
  releaseProduct,
  reserveProduct,
  restockSoldProduct,
} from "../../src/repositories/cart/reservation.repository.js";
import { updateEntry } from "../../src/repositories/content/entry.repository.js";
import { ledgerBalanceOf } from "../../src/services/inventory/ledger.js";
import { optionSignature } from "../../src/services/inventory/options.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The sellable unit beneath a product (M38 T38.1b).
 *
 * The migration's own backfill is proved by the suite passing unmodified and by
 * the golden master next door; what this file pins is the behaviour that keeps
 * the unit true from here on — that a product has exactly one implicit unit
 * carrying its own values, that every availability transition reaches it inside
 * the transaction that moved it, and that a one-of-one shop is unchanged.
 */
describe("product units (M38 T38.1b)", () => {
  let productTypeId: string;

  async function product(slug: string, data: Record<string, unknown> = {}) {
    return prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, ...data },
      },
    });
  }

  beforeEach(async () => {
    // The reset restores the unit vocabulary (M38 T38.1a).
    await resetDatabase();
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    productTypeId = type.id;
  });

  it("mints exactly one implicit unit carrying the entry's code and availability (AC1)", async () => {
    const entry = await product("birch", { reference: "HRM-1", availability: "reserved" });
    const unit = await ensureImplicitUnit(entry.id);

    expect(unit.code).toBe("HRM-1");
    expect(unit.availability).toBe("reserved");
    expect(unit.isImplicit).toBe(true);

    const measure = await prisma.unitOfMeasure.findUniqueOrThrow({
      where: { key: PIECE_UNIT_KEY },
    });
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
    expect(row.unitOfMeasureId).toBe(measure.id); // piece is the default (T38.1a AC4)
    // 1, not 0: since T38.3b a minted unit records its opening balance, so the
    // cached figure is the ledger's running total from the very first row.
    expect(row.quantity).toBe(1);
    expect(row.optionValues).toEqual({}); // no variants is what an implicit unit means
  });

  it("is idempotent — calling it twice yields one unit, not two (AC1)", async () => {
    const entry = await product("kite");
    const first = await ensureImplicitUnit(entry.id);
    const second = await ensureImplicitUnit(entry.id);
    expect(second.id).toBe(first.id);
    expect(
      await prisma.productUnit.count({
        where: { translationGroupId: entry.translationGroupId },
      }),
    ).toBe(1);
  });

  it("refuses a second implicit unit at the database, not in code (AC1)", async () => {
    const entry = await product("constance");
    const unit = await ensureImplicitUnit(entry.id);
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
    await expect(
      prisma.productUnit.create({
        data: {
          organizationId: entry.organizationId,
          translationGroupId: entry.translationGroupId,
          unitOfMeasureId: row.unitOfMeasureId,
          isImplicit: true,
        },
      }),
    ).rejects.toThrow();
  });

  it("gives a product with three units its own code and availability each (AC3)", async () => {
    const entry = await product("sneaker", { reference: "SNK" });
    const implicit = await ensureImplicitUnit(entry.id);
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: implicit.id } });

    for (const [index, size] of ["41", "42"].entries()) {
      await prisma.productUnit.create({
        data: {
          organizationId: entry.organizationId,
          translationGroupId: entry.translationGroupId,
          code: `SNK-${size}`,
          availability: size === "41" ? "sold" : "in_stock",
          optionValues: { size },
          optionSignature: optionSignature({ size }),
          unitOfMeasureId: row.unitOfMeasureId,
          isImplicit: false,
          position: index + 1,
        },
      });
    }

    const units = await listUnitsForEntry(entry.id);
    expect(units).toHaveLength(3);
    expect(units.map((u) => u.code)).toEqual(["SNK", "SNK-41", "SNK-42"]);
    expect(units.map((u) => u.availability)).toEqual(["in_stock", "sold", "in_stock"]);
  });

  it("gives two sisters ONE unit, because they are one product (D38.5, AC4)", async () => {
    // #533 established that a product's sisters share one `reference`. D38.5
    // takes the next step: they share one piece of STOCK. Two rows describing
    // one handbag cannot each hold it, or selling from both sells it twice.
    const en = await product("bag-en", { reference: "SHARED-1" });
    const fa = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: "bag-fa",
        slug: "bag-fa",
        locale: "fa",
        status: "PUBLISHED",
        translationGroupId: en.translationGroupId,
        data: { availability: "in_stock", reference: "SHARED-1" },
      },
    });
    const a = await ensureImplicitUnit(en.id);
    const b = await ensureImplicitUnit(fa.id);

    expect(b.id).toBe(a.id); // the same unit, reached through either language
    expect(a.code).toBe("SHARED-1");
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: en.translationGroupId } }),
    ).toBe(1);
    // And one opening balance, not two — the ledger says there is one piece.
    expect(await ledgerBalanceOf(a.id)).toBe(1);
  });

  describe("every availability transition reaches the unit (AC5)", () => {
    it("reserve → release → sold → restock", async () => {
      const entry = await product("piece");
      await ensureImplicitUnit(entry.id);
      const read = async () =>
        (
          await prisma.productUnit.findFirstOrThrow({
            where: { translationGroupId: entry.translationGroupId },
          })
        ).availability;

      expect(await read()).toBe("in_stock");

      expect(await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000))).not.toBeNull();
      expect(await read()).toBe("reserved");

      expect(await releaseProduct(entry.id)).toBe(true);
      expect(await read()).toBe("in_stock");

      expect(await markProductSold(entry.id)).toBe(true);
      expect(await read()).toBe("sold");

      expect(await restockSoldProduct(entry.id)).toBe(true);
      expect(await read()).toBe("in_stock");
    });

    it("mints the unit on first transition when the product predates none", async () => {
      // No `ensureImplicitUnit` call: a product created straight through Prisma
      // has no unit until something needs one, and reserving is one of those.
      const entry = await product("fresh");
      expect(
        await prisma.productUnit.count({
          where: { translationGroupId: entry.translationGroupId },
        }),
      ).toBe(0);
      await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000));
      const units = await listUnitsForEntry(entry.id);
      expect(units).toHaveLength(1);
      expect(units[0]!.availability).toBe("reserved");
    });

    it("an operator's manual edit of the field reaches the unit too", async () => {
      const entry = await product("manual");
      await ensureImplicitUnit(entry.id);
      await updateEntry(entry.id, { data: { availability: "sold", price_cents: 1000 } });
      const units = await listUnitsForEntry(entry.id);
      expect(units[0]!.availability).toBe("sold");
    });

    it("ignores an availability token the vocabulary does not contain", async () => {
      const entry = await product("odd");
      await ensureImplicitUnit(entry.id);
      // A content type free-typing its options must not take the save down.
      await expect(
        updateEntry(entry.id, { data: { availability: "backorder" } }),
      ).resolves.toBeTruthy();
      const units = await listUnitsForEntry(entry.id);
      expect(units[0]!.availability).toBe("in_stock");
    });
  });
});
