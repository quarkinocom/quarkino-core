import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { rootAccess, rootReach } from "../helpers/access.js";

/**
 * The admin price write and its bar commit together (M55 T55.1b AC12, #556).
 *
 * ## Why this file exists separately from `price-history-fold.test.ts`
 *
 * That file proves the fold PARTICIPATES in a transaction it is handed. It says
 * nothing about whether the admin write path hands it one — and that wiring is
 * the whole of AC12. A fold moved outside `prisma.$transaction` would leave
 * every one of those cases green while the guarantee was gone, which is the
 * shape the lane contract calls a break that fails no test.
 *
 * So the assertion here is the one that cannot be satisfied by the two halves
 * working separately: **when the fold throws, the PRICE is not there either.**
 */

const observe = vi.hoisted(() => ({ fn: vi.fn() }));

vi.mock("../../src/services/catalog/price-history.service.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/catalog/price-history.service.js")>();
  return { ...actual, observePrice: observe.fn };
});

const { saveEntryPriceForAdmin } =
  await import("../../src/services/catalog/entry-price-admin.service.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// A price write states `commerce.price.changed`, and an event is read from the
// composed units: this file builds no app, so it composes them.
await composeFirstParty();

beforeEach(async () => {
  await resetDatabase();
  observe.fn.mockReset();
  observe.fn.mockResolvedValue(undefined);
});

async function seedProduct() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
  });
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Products", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Chair",
      slug: "chair",
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
}

describe("M55 T55.1b — the admin write folds, in its own transaction (AC12)", () => {
  it("observes the price it just wrote", async () => {
    const entry = await seedProduct();
    await saveEntryPriceForAdmin(
      entry.id,
      { currencyCode: "EUR", amountMinor: 1200 },
      rootAccess(rootReach()),
    );

    expect(observe.fn).toHaveBeenCalledTimes(1);
    expect(observe.fn.mock.calls[0]?.[1]).toMatchObject({
      entryId: entry.id,
      currencyCode: "EUR",
      listMinor: 1200,
    });
  });

  it("rolls the PRICE back when the fold throws", async () => {
    // The load-bearing case. If the fold were enqueued, or awaited outside the
    // transaction, this price would survive and the bar would not — which is
    // the exact asymmetry the design refuses, because the old amount is
    // overwritten in place and recorded nowhere else.
    const entry = await seedProduct();
    observe.fn.mockRejectedValueOnce(new Error("the fold failed"));

    await expect(
      saveEntryPriceForAdmin(
        entry.id,
        { currencyCode: "EUR", amountMinor: 1200 },
        rootAccess(rootReach()),
      ),
    ).rejects.toThrow("the fold failed");

    const prices = await prisma.entryPrice.findMany({ where: { entryId: entry.id } });
    expect(prices, "the price survived a failed fold — they are not in one transaction").toEqual(
      [],
    );
  });

  it("does not observe a price-list row — only the public price is a bar", async () => {
    const entry = await seedProduct();
    const list = await prisma.priceList.create({
      data: { key: "wholesale", name: "Wholesale", currencyCode: "EUR" },
    });
    await saveEntryPriceForAdmin(
      entry.id,
      {
        currencyCode: "EUR",
        amountMinor: 1000,
        priceListId: list.id,
      },
      rootAccess(rootReach()),
    );

    expect(observe.fn).not.toHaveBeenCalled();
    // And the price itself is still written: the exclusion is about the SERIES,
    // not about whether the shop may have a wholesale price.
    expect(await prisma.entryPrice.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("does not observe a price staged to start later", async () => {
    const entry = await seedProduct();
    await saveEntryPriceForAdmin(
      entry.id,
      {
        currencyCode: "EUR",
        amountMinor: 1200,
        validFrom: "2099-01-01T00:00:00.000Z",
      },
      rootAccess(rootReach()),
    );

    expect(observe.fn).not.toHaveBeenCalled();
  });
});

describe("#1293 — the admin write is the product's price, never a unit's override", () => {
  it("writes the product's row beside a unit's override, and folds it", async () => {
    const entry = await seedProduct();
    const unit = await ensureImplicitUnit(entry.id);
    // The unit's own EUR price, as the price import writes one, and the
    // product has none yet: the only row a loose lookup could find.
    await prisma.entryPrice.create({
      data: { entryId: entry.id, currencyCode: "EUR", productUnitId: unit.id, amountMinor: 900 },
    });

    await saveEntryPriceForAdmin(
      entry.id,
      { currencyCode: "EUR", amountMinor: 1200 },
      rootAccess(rootReach()),
    );

    expect(
      await prisma.entryPrice.findMany({
        where: { entryId: entry.id },
        orderBy: { amountMinor: "asc" },
        select: { productUnitId: true, amountMinor: true },
      }),
    ).toEqual([
      { productUnitId: unit.id, amountMinor: 900 },
      { productUnitId: null, amountMinor: 1200 },
    ]);
    // The product's price is the public one, so it is a bar in the series.
    expect(observe.fn).toHaveBeenCalledTimes(1);
  });
});
