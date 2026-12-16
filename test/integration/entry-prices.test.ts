import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.9 — a price that knows its currency.
 *
 * The thread running through this file: an **authored** price is a decision the
 * shop made and is returned verbatim; a **converted** one is arithmetic and is
 * always labelled as such. Plus the two silent bugs this task closes — a
 * `compare_at` below the price, and a fractional "minor unit" amount.
 */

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

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { buildPriceContext, resolvePricesFor } =
  await import("../../src/services/catalog/price.service.js");
const priceRepo = await import("../../src/repositories/catalog/entry-price.repository.js");

describe("authored prices & the price resolver (M29 T29.9)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let productTypeId: string;
  let entryId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await bustSaleRules();
    await bustCurrencyCache();

    const admin = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    await prisma.currency.createMany({
      data: [
        { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
        { code: "USD", name: "US Dollar", symbol: "$" },
        { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0 },
      ],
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
    productTypeId = type.id;
    await prisma.contentTypeField.createMany({
      data: await priceFields(type.id),
    });

    entryId = (await makeProduct("bag-one", "Bag One", 120000)).id;
    await bustSaleRules();
  });

  afterEach(async () => {
    await bustSaleRules();
    await bustCurrencyCache();
  });

  /** The catalog's price fields, declared so entry data validates. */
  async function priceFields(contentTypeId: string) {
    const defs = await Promise.all(
      [
        { key: "price_cents", type: "NUMBER" as const },
        { key: "compare_at_cents", type: "NUMBER" as const },
        { key: "availability", type: "TEXT" as const },
      ].map((f) =>
        prisma.contentFieldDefinition.create({
          data: { key: f.key, label: f.key, type: f.type },
        }),
      ),
    );
    return defs.map((def, index) => ({ contentTypeId, fieldId: def.id, sortOrder: index }));
  }

  async function makeProduct(slug: string, title: string, priceCents: number | null) {
    return prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title,
        slug,
        urlEncode: slug,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {
          ...(priceCents === null ? {} : { price_cents: priceCents }),
          availability: "in_stock",
        },
      },
    });
  }

  const listProducts = (query = "") =>
    app.inject({ method: "GET", url: `/catalog/products${query}` });

  const putPrice = (payload: Record<string, unknown>, id = entryId) =>
    app.inject({
      method: "PUT",
      url: `/admin/entries/${id}/prices`,
      headers: { cookie },
      payload,
    });

  describe("the catalog card", () => {
    it("AC1 — a base price comes back in the shop's own currency", async () => {
      const card = (await listProducts()).json().products[0];
      expect(card.price).toMatchObject({
        amountMinor: 120000,
        currency: { code: "EUR", minorUnit: 2, symbol: "€" },
        source: "base",
        transactionCurrency: "EUR",
      });
      // The deprecated flat fields still answer, for clients that predate M29.
      expect(card.priceCents).toBe(120000);
    });

    it("AC2 — an authored USD price is returned as-is, not converted", async () => {
      await prisma.exchangeRate.create({
        data: { fromCode: "EUR", toCode: "USD", rate: "1.1", effectiveAt: new Date("2020-01-01") },
      });
      expect((await putPrice({ currencyCode: "USD", amountMinor: 139000 })).statusCode).toBe(200);

      const card = (await listProducts("?currency=USD")).json().products[0];
      expect(card.price).toMatchObject({
        amountMinor: 139000,
        currency: { code: "USD" },
        source: "authored",
        transactionCurrency: "USD",
      });
      expect(card.price.approximate).toBeUndefined();
    });

    it("AC3 — with no authored row the base price is converted and flagged", async () => {
      await prisma.exchangeRate.create({
        data: { fromCode: "EUR", toCode: "USD", rate: "1.1", effectiveAt: new Date("2020-01-01") },
      });
      const card = (await listProducts("?currency=USD")).json().products[0];
      expect(card.price).toMatchObject({
        amountMinor: 132000,
        source: "converted",
        approximate: true,
        // Converting the display never changes what would be charged.
        transactionCurrency: "EUR",
      });
    });

    it("shows the honest base price when the pair has no rate at all", async () => {
      const card = (await listProducts("?currency=USD")).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 120000, currency: { code: "EUR" } });
    });

    it("refuses a currency the instance does not have", async () => {
      expect((await listProducts("?currency=GBP")).statusCode).toBe(404);
    });

    it("carries the currency's own minor unit — ¥ has no cents", async () => {
      await putPrice({ currencyCode: "JPY", amountMinor: 192000 });
      const card = (await listProducts("?currency=JPY")).json().products[0];
      expect(card.price).toMatchObject({
        amountMinor: 192000,
        currency: { code: "JPY", minorUnit: 0 },
        source: "authored",
      });
    });

    it("AC8 — with pricing switched off, no card carries a price", async () => {
      await prisma.contentType.update({
        where: { id: productTypeId },
        data: { config: { sale: { enabled: true, values: { pricing_enabled: false } } } },
      });
      await bustSaleRules();

      const card = (await listProducts()).json().products[0];
      expect(card.price).toBeNull();
      expect(card.priceCents).toBeNull();
      expect(card.onSale).toBe(false);
    });
  });

  describe("batching", () => {
    it("AC9 — a page of products costs exactly ONE price query", async () => {
      for (let i = 0; i < 24; i += 1) await makeProduct(`bag-${i}`, `Bag ${i}`, 100000 + i);
      const spy = vi.spyOn(priceRepo, "findEntryPricesForEntries");
      try {
        const response = await listProducts("?pageSize=25");
        expect(response.json().products).toHaveLength(25);
        // One call, carrying every id — not one call per card.
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]?.[0]).toHaveLength(25);
      } finally {
        spy.mockRestore();
      }
    });

    it("resolves a whole page against one prepared context", async () => {
      const second = await makeProduct("bag-two", "Bag Two", 90000);
      const ctx = await buildPriceContext({ typeKey: "product" });
      const prices = await resolvePricesFor(
        [
          { id: entryId, data: { price_cents: 120000 } },
          { id: second.id, data: { price_cents: 90000 } },
        ],
        ctx,
      );
      expect(prices.get(entryId)?.amountMinor).toBe(120000);
      expect(prices.get(second.id)?.amountMinor).toBe(90000);
    });
  });

  describe("authoring", () => {
    it("lists an entry's authored prices next to the base one", async () => {
      await putPrice({ currencyCode: "USD", amountMinor: 139000, compareAtMinor: 159000 });
      const response = await app.inject({
        method: "GET",
        url: `/admin/entries/${entryId}/prices`,
        headers: { cookie },
      });
      expect(response.json()).toMatchObject({
        prices: [{ currencyCode: "USD", amountMinor: 139000, onSale: true }],
        base: { amountMinor: 120000 },
      });
    });

    it("replaces rather than duplicates when the same currency is saved twice", async () => {
      await putPrice({ currencyCode: "USD", amountMinor: 139000 });
      await putPrice({ currencyCode: "USD", amountMinor: 129000 });
      const rows = await prisma.entryPrice.findMany({ where: { entryId } });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.amountMinor).toBe(129000);
    });

    it("AC4 — refuses a “was” price below the price", async () => {
      const response = await putPrice({
        currencyCode: "USD",
        amountMinor: 139000,
        compareAtMinor: 100000,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.details.fields.compareAtMinor).toBeTruthy();
      expect(await prisma.entryPrice.count()).toBe(0);
    });

    it("AC5 — refuses a negative or fractional amount, and persists nothing", async () => {
      expect((await putPrice({ currencyCode: "USD", amountMinor: -1 })).statusCode).toBe(422);
      // A fractional amount is refused by the schema itself (integer type).
      expect((await putPrice({ currencyCode: "USD", amountMinor: 19.99 })).statusCode).toBe(400);
      expect(await prisma.entryPrice.count()).toBe(0);
    });

    it("refuses an unknown currency and an inverted validity window", async () => {
      // #859/#833: a currency NAMED in the body is a field error, not a missing resource — the
      // validator names `currencyCode` rather than reaching for a lookup that 404s.
      const unknown = await putPrice({ currencyCode: "GBP", amountMinor: 100 });
      expect(unknown.statusCode).toBe(422);
      expect(unknown.json().error.details.fields).toHaveProperty("currencyCode");
      const inverted = await putPrice({
        currencyCode: "USD",
        amountMinor: 100,
        validFrom: "2026-06-01T00:00:00.000Z",
        validTo: "2026-01-01T00:00:00.000Z",
      });
      expect(inverted.statusCode).toBe(422);
    });

    it("deletes a price, and the base one takes over again", async () => {
      const created = (await putPrice({ currencyCode: "USD", amountMinor: 139000 })).json().price;
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/entries/${entryId}/prices/${created.id}`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(204);
      expect(await prisma.entryPrice.count()).toBe(0);
    });

    it("404s for a price belonging to another entry", async () => {
      const other = await makeProduct("bag-other", "Other", 50000);
      const created = (await putPrice({ currencyCode: "USD", amountMinor: 139000 })).json().price;
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/entries/${other.id}/prices/${created.id}`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(404);
      expect(await prisma.entryPrice.count()).toBe(1);
    });

    it("is closed to an anonymous caller", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/admin/entries/${entryId}/prices`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("audits a price write", async () => {
      await putPrice({ currencyCode: "USD", amountMinor: 139000 });
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: "entry_price.write" },
      });
      expect(entry.targetId).toBe(entryId);
    });
  });

  describe("the entry write guard", () => {
    const writeEntry = (data: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/admin/entries",
        headers: { cookie },
        payload: { contentTypeId: productTypeId, title: "New", slug: "new-bag", data },
      });

    it("AC4 — refuses `compare_at_cents` below `price_cents` on the entry itself", async () => {
      const response = await writeEntry({ price_cents: 100000, compare_at_cents: 90000 });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.details.fields.compare_at_cents).toBeTruthy();
    });

    it("AC5 — refuses a negative or fractional base price", async () => {
      expect((await writeEntry({ price_cents: -100 })).statusCode).toBe(422);
      expect((await writeEntry({ price_cents: 1999.5 })).statusCode).toBe(422);
    });

    it("accepts a valid pair", async () => {
      const response = await writeEntry({ price_cents: 100000, compare_at_cents: 130000 });
      expect(response.statusCode).toBe(201);
    });
  });

  describe("the product page & its JSON-LD", () => {
    it("AC7 — the Offer states the resolved currency, not a hardcoded one", async () => {
      await prisma.exchangeRate.create({
        data: { fromCode: "EUR", toCode: "USD", rate: "1.1", effectiveAt: new Date("2020-01-01") },
      });
      await putPrice({ currencyCode: "USD", amountMinor: 139000 });

      const response = await app.inject({
        method: "GET",
        url: "/catalog/products/bag-one?currency=USD",
      });
      const body = response.json();
      expect(body.price).toMatchObject({ amountMinor: 139000, source: "authored" });

      const offer = body.seo.jsonLd.find(
        (n: { "@type": string }) => n["@type"] === "Product",
      )?.offers;
      expect(offer).toMatchObject({ price: "1390.00", priceCurrency: "USD" });
    });

    it("states a zero-decimal currency without inventing cents", async () => {
      await putPrice({ currencyCode: "JPY", amountMinor: 192000 });
      const body = (
        await app.inject({ method: "GET", url: "/catalog/products/bag-one?currency=JPY" })
      ).json();
      const offer = body.seo.jsonLd.find(
        (n: { "@type": string }) => n["@type"] === "Product",
      )?.offers;
      expect(offer).toMatchObject({ price: "192000", priceCurrency: "JPY" });
    });

    it("carries no price on a type that does not sell", async () => {
      const articleType = await prisma.contentType.create({
        data: { key: "article", name: "Articles", kind: "COLLECTION", isRoutable: true },
      });
      await prisma.entry.create({
        data: {
          contentTypeId: articleType.id,
          title: "A story",
          slug: "a-story",
          urlEncode: "a-story",
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: {},
        },
      });
      const body = (await app.inject({ method: "GET", url: "/content/article/a-story" })).json();
      expect(body.price).toBeNull();
    });
  });

  describe("the cart", () => {
    async function cartWith(productId: string) {
      const response = await app.inject({
        method: "POST",
        url: "/cart/lines",
        payload: { productId },
      });
      return response;
    }

    it("prices a line through the seam", async () => {
      const response = await cartWith(entryId);
      expect(response.statusCode).toBe(201);
      const line = await prisma.cartLine.findFirstOrThrow();
      expect(line.unitPriceCents).toBe(120000);
    });

    it("AC8 — refuses to add anything while pricing is switched off", async () => {
      await prisma.contentType.update({
        where: { id: productTypeId },
        data: { config: { sale: { enabled: true, values: { pricing_enabled: false } } } },
      });
      await bustSaleRules();

      const response = await cartWith(entryId);
      expect(response.statusCode).toBe(422);
      // The handler localizes a field value that resolves to a catalog key.
      expect(response.json().error.details.fields.productEntryId).toMatch(/not selling/i);
    });

    it("refuses a piece with no price at all", async () => {
      const unpriced = await makeProduct("no-price", "No price", null);
      expect((await cartWith(unpriced.id)).statusCode).toBe(409);
    });
  });

  describe("the M2 jsonb indexes survive", () => {
    it("AC6 — the catalog's price expression indexes are still in place", async () => {
      const rows = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'entries'`,
      );
      const defs = rows.map((r) => r.indexdef).join("\n");
      expect(defs).toContain("price_cents");
      expect(defs).toContain("data_gin_idx");
    });

    it("still filters and sorts by the base price", async () => {
      await makeProduct("cheap", "Cheap", 50000);
      const asc = (await listProducts("?sort=price_asc")).json().products;
      expect(asc.map((p: { priceCents: number }) => p.priceCents)).toEqual([50000, 120000]);

      const filtered = (await listProducts("?priceMin=100000")).json().products;
      expect(filtered).toHaveLength(1);
    });
  });
});
