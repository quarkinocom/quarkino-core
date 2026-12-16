import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";

/**
 * One price row per (entry, unit or none, currency, price list or none) —
 * #1294.
 *
 * Asserted against the migrated database, because the rule IS the index:
 * `test/setup` builds an empty database from the migrations on every run, so
 * this reads what a fresh install gets. Every case writes through Prisma
 * directly: the application's find-then-update is exactly what a race gets
 * past, and it is not what is being tested.
 */

let entryId: string;
let unitId: string;
let listId: string;

beforeEach(async () => {
  await resetDatabase();
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2 },
  });
  const type = await prisma.contentType.create({
    data: { key: "priced", name: "Priced", kind: "COLLECTION" },
  });
  entryId = (
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Lamp",
        slug: "lamp",
        status: "PUBLISHED",
        data: { reference: "LAMP-1" },
      },
    })
  ).id;
  unitId = (await ensureImplicitUnit(entryId)).id;
  listId = (
    await prisma.priceList.create({ data: { key: "trade", name: "Trade", currencyCode: "EUR" } })
  ).id;
});

const row = (productUnitId: string | null, priceListId: string | null, amountMinor = 1000) =>
  prisma.entryPrice.create({
    data: { entryId, currencyCode: "EUR", productUnitId, priceListId, amountMinor },
  });

describe("a price row's key (#1294)", () => {
  it("lets a product's base price and its unit's base override coexist", async () => {
    await row(null, null, 1000);
    await row(unitId, null, 900);
    expect(await prisma.entryPrice.count({ where: { entryId } })).toBe(2);
  });

  it("refuses a second row for every combination of unit and price list", async () => {
    for (const [unit, list] of [
      [null, null],
      [null, "list"],
      ["unit", null],
      ["unit", "list"],
    ] as const) {
      const productUnitId = unit ? unitId : null;
      const priceListId = list ? listId : null;
      await row(productUnitId, priceListId);
      await expect(row(productUnitId, priceListId, 1), `${unit}/${list}`).rejects.toMatchObject({
        code: "P2002",
      });
    }
    // Four rows, one of each, and none twice.
    expect(await prisma.entryPrice.count({ where: { entryId } })).toBe(4);
  });

  it("is one index, NULLS NOT DISTINCT, under the name the schema gives it", async () => {
    const indexes = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'entry_prices' AND indexdef LIKE 'CREATE UNIQUE INDEX%'
      ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "entry_prices_entry_id_product_unit_id_currency_code_price_l_key",
      "entry_prices_pkey",
    ]);
    expect(indexes[0]!.indexdef).toContain("NULLS NOT DISTINCT");
  });
});
