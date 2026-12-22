import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { buildPriceContext, resolvePricesFor } =
  await import("../../src/services/catalog/price.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A buyer has several price lists (F-470): the first that prices an item wins,
 * and a short list does not hide the prices of the one beneath it.
 */
describe("every price list a person has is consulted in priority order (F-470)", () => {
  let userId: string;
  let listedFirst: string;
  let listedSecond: string;
  let onlyInSecond: string;
  let inBoth: string;
  let inNeither: string;

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustSaleRules();
    await bustCurrencyCache();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values: {} } },
      },
    });
    const product = (slug: string) =>
      prisma.entry
        .create({
          data: {
            contentTypeId: type.id,
            title: slug,
            slug,
            urlEncode: slug,
            locale: "en",
            status: "PUBLISHED",
            publishedAt: new Date(),
            data: { price_cents: 100_000 },
          },
        })
        .then((entry) => entry.id);
    onlyInSecond = await product("only-second");
    inBoth = await product("in-both");
    inNeither = await product("in-neither");

    const group = await prisma.customerGroup.create({
      data: { key: "staff", name: "Staff", sortOrder: 10 },
    });
    const first = await prisma.priceList.create({
      data: {
        key: "staff-short",
        name: "Short",
        currencyCode: "EUR",
        groupId: group.id,
        priority: 20,
      },
    });
    const second = await prisma.priceList.create({
      data: { key: "everyone", name: "Everyone", currencyCode: "EUR", priority: 5 },
    });
    listedFirst = first.id;
    listedSecond = second.id;
    // The short list prices one product; the one beneath it prices two.
    await prisma.entryPrice.createMany({
      data: [
        { entryId: inBoth, currencyCode: "EUR", priceListId: first.id, amountMinor: 70_000 },
        { entryId: inBoth, currencyCode: "EUR", priceListId: second.id, amountMinor: 90_000 },
        { entryId: onlyInSecond, currencyCode: "EUR", priceListId: second.id, amountMinor: 80_000 },
      ],
    });
    userId = (await prisma.user.create({ data: { email: "staff@example.test" } })).id;
    await prisma.userCustomerGroup.create({ data: { userId, groupId: group.id } });
  });

  it("🔴 F-470: a product missing from the first list is priced by the list beneath it", async () => {
    const ctx = await buildPriceContext({ typeKey: "product", userId });
    const prices = await resolvePricesFor(
      [onlyInSecond, inBoth, inNeither].map((id) => ({
        id,
        data: { price_cents: 100_000 },
        typeKey: "product",
      })),
      ctx,
    );
    expect(prices.get(onlyInSecond)).toMatchObject({
      amountMinor: 80_000,
      source: "price_list",
      priceListId: listedSecond,
    });
    // Both list it: the first in priority wins.
    expect(prices.get(inBoth)).toMatchObject({
      amountMinor: 70_000,
      source: "price_list",
      priceListId: listedFirst,
    });
    // Neither lists it: the shelf price.
    expect(prices.get(inNeither)).toMatchObject({ amountMinor: 100_000, source: "base" });
  });

  it("F-470: a guest has only the lists that belong to everybody", async () => {
    const ctx = await buildPriceContext({ typeKey: "product" });
    const prices = await resolvePricesFor(
      [inBoth].map((id) => ({ id, data: { price_cents: 100_000 }, typeKey: "product" })),
      ctx,
    );
    expect(prices.get(inBoth)).toMatchObject({ amountMinor: 90_000, priceListId: listedSecond });
  });
});
