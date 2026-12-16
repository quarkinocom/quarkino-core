import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import {
  markProductSold,
  reserveProduct,
} from "../../src/repositories/cart/reservation.repository.js";
import { ledgerBalanceOf } from "../../src/services/inventory/ledger.js";

/**
 * Stock belongs to the translation GROUP (M38 D38.5, owner 2026-08-30).
 *
 * ## Why this replaced the backfill test
 *
 * Its predecessor read the T38.1b `INSERT` statement out of the migration file
 * and ran it, so the shipped SQL and the test could not drift. That stopped
 * being possible here: the D38.5 migration drops `product_units.entry_id`, so
 * neither migration's statement can be replayed against the schema they leave
 * behind. Reconstructing the pre-collapse state is impossible too — the partial
 * unique index now forbids the very shape the collapse existed to remove.
 *
 * So this asserts the OUTCOME instead, which is the durable thing: the shape the
 * chain produces, and the behaviour that shape exists to guarantee. The
 * migrations themselves are exercised end to end on every CI run, which builds
 * the test database from empty.
 */
describe("stock binds to the translation group (M38 D38.5)", () => {
  let productTypeId: string;

  async function product(slug: string, locale = "en", groupId?: string) {
    return prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale,
        status: "PUBLISHED",
        ...(groupId ? { translationGroupId: groupId } : {}),
        data: { availability: "in_stock", price_cents: 1000, reference: "SHARED-1" },
      },
    });
  }

  beforeEach(async () => {
    await resetDatabase();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  it("left the table bound to a group and not to a row", async () => {
    const columns = await prisma.$queryRawUnsafe<{ column_name: string; is_nullable: string }[]>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'product_units'`,
    );
    const names = columns.map((c) => c.column_name);
    // The row link is gone, not merely unused — nothing can quietly start
    // writing stock per translation again.
    expect(names).not.toContain("entry_id");
    expect(names).toContain("translation_group_id");
    expect(names).toContain("organization_id");
    for (const name of ["translation_group_id", "organization_id"]) {
      expect(columns.find((c) => c.column_name === name)?.is_nullable).toBe("NO");
    }
  });

  it("allows exactly one implicit unit per PRODUCT, enforced by an index", async () => {
    const indexes = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'product_units'`,
    );
    const partial = indexes.find((i) => i.indexdef.includes("is_implicit"));
    expect(partial?.indexdef).toContain("translation_group_id");
    expect(partial?.indexdef).not.toContain("entry_id");
  });

  it("resolves both sisters to the same unit, with one opening balance", async () => {
    const en = await product("bag-en");
    const fa = await product("bag-fa", "fa", en.translationGroupId);

    const viaEn = await ensureImplicitUnit(en.id);
    const viaFa = await ensureImplicitUnit(fa.id);

    expect(viaFa.id).toBe(viaEn.id);
    expect(viaEn.translationGroupId).toBe(en.translationGroupId);
    // One piece, one opening balance. Two would BE the double-sell, written down.
    expect(await ledgerBalanceOf(viaEn.id)).toBe(1);
  });

  it("cannot sell the same physical piece through both languages", async () => {
    const en = await product("bag-en");
    const fa = await product("bag-fa", "fa", en.translationGroupId);
    await ensureImplicitUnit(en.id);

    // Sold through the English row...
    expect(await markProductSold(en.id)).toBe(true);
    // ...and the Persian row cannot sell it again. Before D38.5 each sister had
    // its own stock and this second sale succeeded.
    expect(await markProductSold(fa.id)).toBe(false);
    expect(await reserveProduct(fa.id, null, new Date(Date.now() + 3_600_000))).toBeNull();

    const unit = await ensureImplicitUnit(en.id);
    expect(await ledgerBalanceOf(unit.id)).toBe(0);
  });

  it("shows the sale on BOTH sisters' public payloads", async () => {
    const en = await product("bag-en");
    const fa = await product("bag-fa", "fa", en.translationGroupId);
    await ensureImplicitUnit(en.id);

    const availabilityOf = async (id: string) =>
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id } })).data as {
          availability?: string;
        }
      ).availability;

    expect(await availabilityOf(fa.id)).toBe("in_stock");
    await markProductSold(en.id);
    // The projection reaches every sister, so a customer reading the other
    // translation is not still offered a piece that has gone.
    expect(await availabilityOf(en.id)).toBe("sold");
    expect(await availabilityOf(fa.id)).toBe("sold");
  });

  it("keeps a product sellable while any sister of it is live", async () => {
    const en = await product("bag-en");
    const fa = await product("bag-fa", "fa", en.translationGroupId);
    await ensureImplicitUnit(en.id);

    // Deleting one translation is an editorial act, not a stock act.
    await prisma.entry.update({ where: { id: fa.id }, data: { deletedAt: new Date() } });
    expect(await markProductSold(en.id)).toBe(true);
  });
});
