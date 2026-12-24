import { makeCoupon, makeCoupons } from "../helpers/coupons.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/**
 * Counters wrapped around the two repository reads whose call count would grow
 * with the basket if the cart resolved anything per line. The originals still
 * run, so behaviour is untouched — this only watches (AC8).
 */
const calls = vi.hoisted(() => ({ prices: 0, entries: 0 }));

vi.mock("../../src/repositories/catalog/entry-price.repository.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/repositories/catalog/entry-price.repository.js")
    >();
  return {
    ...actual,
    findEntryPricesForEntries: (...args: Parameters<typeof actual.findEntryPricesForEntries>) => {
      calls.prices += 1;
      return actual.findEntryPricesForEntries(...args);
    },
  };
});

vi.mock("../../src/repositories/cart/cart.repository.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/repositories/cart/cart.repository.js")>();
  return {
    ...actual,
    findProductEntriesByIds: (...args: Parameters<typeof actual.findProductEntriesByIds>) => {
      calls.entries += 1;
      return actual.findProductEntriesByIds(...args);
    },
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

/**
 * M29 T29.12 — the cart's money read end to end: tax comes from configuration,
 * codes stack in a stated order, and a basket of three costs what a basket of
 * one costs.
 */
describe("cart money & tax (T29.12)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    calls.prices = 0;
    calls.entries = 0;
    await bustCurrencyCache();
    await bustSaleRules();
  });

  async function seedShop(values: Prisma.InputJsonObject = {}, percent = 22) {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values } },
      },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: world.id,
        name: `VAT ${percent}%`,
        components: [{ key: "vat", label: "VAT", percent }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();
  }

  let nextSlug = 0;

  async function makeProduct(slug: string, priceCents: number) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock" },
      },
    });
  }

  const cartCookie = (res: Awaited<ReturnType<FastifyInstance["inject"]>>): string => {
    const c = res.cookies.find((x) => x.name === "cart_token");
    return c ? `cart_token=${c.value}` : "";
  };

  async function basket(prices: number[]): Promise<string> {
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    for (const [i, price] of prices.entries()) {
      const product = await makeProduct(`piece-${i}-${(nextSlug += 1)}`, price);
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: product.id },
      });
    }
    return cookie;
  }

  const read = (cookie: string) => app.inject({ method: "GET", url: "/cart", headers: { cookie } });

  describe("the tax block comes from configuration", () => {
    it("backs an inclusive rate out of the price", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });
      const cookie = await basket([120000]);
      const { money } = (await read(cookie)).json().cart;
      expect(money).toMatchObject({ totalMinor: 120000, netMinor: 98361 });
      expect(money.tax).toMatchObject({ totalMinor: 21639, exemptAmountMinor: 0 });
    });

    it("adds an exclusive rate on top of it", async () => {
      await seedShop({ tax_behavior: "EXCLUSIVE" });
      const cookie = await basket([100000]);
      const { money } = (await read(cookie)).json().cart;
      expect(money).toMatchObject({ subtotalMinor: 100000, netMinor: 100000, totalMinor: 122000 });
      expect(money.tax.totalMinor).toBe(22000);
    });

    it("AC2 — produces no tax block at all under NONE", async () => {
      await seedShop({ tax_behavior: "NONE" });
      const cookie = await basket([100000]);
      const { money } = (await read(cookie)).json().cart;
      expect(money.tax).toBeNull(); // present as null, never as a €0 row
      expect(money).toMatchObject({ totalMinor: 100000, netMinor: 100000 });
    });

    it("follows the rate when the shop changes it", async () => {
      await seedShop({ tax_behavior: "EXCLUSIVE" }, 10);
      const cookie = await basket([100000]);
      expect((await read(cookie)).json().cart.money.tax.totalMinor).toBe(10000);
    });
  });

  describe("AC3 — a coupon's currency gate is decided by data", () => {
    it("refuses a USD-only code on a euro basket", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });
      const cookie = await basket([100000]);
      await makeCoupon({
        data: {
          code: "USDONLY",
          rules: [
            { type: "CURRENCY", config: { in: ["USD"] } },
            { type: "PERCENTAGE", config: { percent: 10 } },
          ],
        },
      });
      const res = await app.inject({
        method: "POST",
        url: "/cart/coupon",
        headers: { cookie },
        payload: { code: "USDONLY" },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error?.message ?? res.json().message).toMatch(/currency/i);
    });

    it("admits a EUR code on the same basket", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });
      const cookie = await basket([100000]);
      await makeCoupon({
        data: {
          code: "EURONLY",
          rules: [
            { type: "CURRENCY", config: { in: ["EUR"] } },
            { type: "PERCENTAGE", config: { percent: 10 } },
          ],
        },
      });
      const res = await app.inject({
        method: "POST",
        url: "/cart/coupon",
        headers: { cookie },
        payload: { code: "EURONLY" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().cart.money.discountMinor).toBe(10000);
    });

    it("constrains nothing when the rule names no currency at all", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });
      const cookie = await basket([100000]);
      await makeCoupon({
        data: {
          code: "ANY",
          rules: [
            { type: "CURRENCY", config: {} },
            { type: "PERCENTAGE", config: { percent: 10 } },
          ],
        },
      });
      const res = await app.inject({
        method: "POST",
        url: "/cart/coupon",
        headers: { cookie },
        payload: { code: "ANY" },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  describe("AC5 — two codes reaching the same line", () => {
    it("compounds them in application order and never goes below zero", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE", coupons_max_per_cart: 3 });
      const cookie = await basket([100000]);
      await makeCoupons({
        data: [
          { code: "HALF", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
          { code: "ALSOHALF", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
          { code: "HUGE", rules: [{ type: "FIXED", config: { cents: 9_999_999 } }] },
        ],
      });
      const apply = (code: string) =>
        app.inject({ method: "POST", url: "/cart/coupon", headers: { cookie }, payload: { code } });

      await apply("HALF");
      await apply("ALSOHALF");
      const { cart } = (await read(cookie)).json();

      // 100000 → −50000 → −25000 of what was left: a quarter still stands.
      expect(cart.coupons).toMatchObject([
        { code: "HALF", discountMinor: 50000 },
        { code: "ALSOHALF", discountMinor: 25000 },
      ]);
      expect(cart.money).toMatchObject({ discountMinor: 75000, totalMinor: 25000 });

      await apply("HUGE");
      const after = (await read(cookie)).json().cart;
      expect(after.money.totalMinor).toBe(0);
      expect(after.money.discountMinor).toBe(100000);
      expect(after.coupons.at(-1)).toMatchObject({ code: "HUGE", discountMinor: 25000 });
    });
  });

  describe("prices follow the catalog (T29.10 AC2)", () => {
    it("re-prices a line when a campaign starts, and says the price changed", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });
      const cookie = await basket([100000]);
      expect((await read(cookie)).json().cart.repriced).toEqual([]);

      await prisma.campaign.create({
        data: {
          key: "flash",
          name: "Flash sale",
          discountKind: "PERCENT",
          value: 2000, // 20.00%
          badgeLabel: "-20%",
        },
      });

      const { cart } = (await read(cookie)).json();
      expect(cart.repriced).toMatchObject([{ fromMinor: 100000, toMinor: 80000 }]);
      expect(cart.lines[0]).toMatchObject({
        unitPriceMinor: 80000,
        quantity: 1,
        lineTotalMinor: 80000,
        compareAtMinor: 100000,
        onSale: true,
      });
      expect(cart.money.totalMinor).toBe(80000);

      // The snapshot followed, so the same read does not report it forever.
      expect((await read(cookie)).json().cart.repriced).toEqual([]);
    });
  });

  describe("AC8 — the read does not grow with the basket", () => {
    it("costs a three-piece basket exactly what it costs a one-piece one", async () => {
      await seedShop({ tax_behavior: "INCLUSIVE" });

      const one = await basket([100000]);
      calls.prices = 0;
      calls.entries = 0;
      await read(one);
      const single = { ...calls };

      const three = await basket([100000, 200000, 300000]);
      calls.prices = 0;
      calls.entries = 0;
      await read(three);

      expect(calls.prices).toBe(single.prices);
      expect(calls.entries).toBe(single.entries);
    });
  });
});
