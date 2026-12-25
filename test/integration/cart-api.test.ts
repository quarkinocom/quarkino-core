import { makeCoupon, makeCoupons } from "../helpers/coupons.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");

// T5.7 — the public cart API: cookie-keyed guest carts, endpoints, login merge.

describe("public cart API (T5.7)", () => {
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
    await bustCurrencyCache();
    await bustSaleRules();
  });

  /** The 22% that used to live in the code, stated as configuration (T29.12). */
  async function seedItalianVat() {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "\u20ac", minorUnit: 2, isDefault: true },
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
        name: "IT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
  }

  /** Set a shop rule on the product type and drop the cached bundle. */
  async function setSaleRule(values: Prisma.InputJsonObject) {
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values } } },
    });
    await bustSaleRules();
  }

  async function makeProduct(slug: string, priceCents: number, availability = "in_stock") {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability },
      },
    });
  }

  const cartCookie = (res: Awaited<ReturnType<FastifyInstance["inject"]>>): string => {
    const c = res.cookies.find((x) => x.name === "cart_token");
    return c ? `cart_token=${c.value}` : "";
  };

  it("creates a guest cart on first GET and keeps it via the cart_token cookie", async () => {
    await seedItalianVat();
    const first = await app.inject({ method: "GET", url: "/cart" });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toContain("no-store");
    const cookie = cartCookie(first);
    expect(cookie).toContain("cart_token=");
    // The cookie is HttpOnly.
    expect(first.headers["set-cookie"]?.toString()).toMatch(/httponly/i);

    const p = await makeProduct("house", 120000);
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json().cart.lines).toHaveLength(1);
    expect(added.json().cart.money).toMatchObject({ subtotalMinor: 120000, netMinor: 98361 });

    // Same cookie → same cart.
    const again = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
    expect(again.json().cart.lines).toHaveLength(1);
  });

  it("guards adds: sold piece → 409, unknown product → 404", async () => {
    const sold = await makeProduct("sold", 50000, "sold");
    const r1 = await app.inject({
      method: "POST",
      url: "/cart/lines",
      payload: { productId: sold.id },
    });
    expect(r1.statusCode).toBe(409);
    const r2 = await app.inject({
      method: "POST",
      url: "/cart/lines",
      payload: { productId: "nope" },
    });
    expect(r2.statusCode).toBe(404);
  });

  it("toggles gift, applies + removes a coupon", async () => {
    const p = await makeProduct("bag", 200000);
    await makeCoupon({
      data: { code: "TEN", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });

    const gift = await app.inject({
      method: "POST",
      url: "/cart/gift",
      headers: { cookie },
      payload: { giftPackaging: true, note: "Please wrap" },
    });
    expect(gift.json().cart.giftPackaging).toBe(true);

    const applied = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "ten" },
    });
    expect(applied.json().cart.coupons).toMatchObject([{ code: "TEN", discountMinor: 20000 }]);
    expect(applied.json().cart.money.totalMinor).toBe(180000);

    const removed = await app.inject({
      method: "DELETE",
      url: "/cart/coupon",
      headers: { cookie },
    });
    expect(removed.json().cart.coupons).toEqual([]);
    expect(removed.json().cart.money.totalMinor).toBe(200000);
  });

  it("AC10 — the golden response shape, exactly as the schema declares it", async () => {
    await seedItalianVat();
    const p = await makeProduct("golden", 120000);
    await makeCoupon({
      data: {
        code: "TEN",
        description: "Ten off",
        rules: [{ type: "PERCENTAGE", config: { percent: 10 } }],
      },
    });
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });
    const res = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "TEN" },
    });
    const { cart } = res.json();

    expect(Object.keys(cart).sort()).toEqual([
      "coupons",
      "couponsDropped",
      "giftPackaging",
      // Gift packaging options: what the basket is offered, the one it gets,
      // and a choice taken off because it is no longer offered.
      "giftPackagingDropped",
      "giftPackagingOption",
      "giftPackagingOptions",
      "id",
      "lines",
      "money",
      "note",
      "removed",
      "repriced",
      // Added in W7.12 (#840): computed on every cart read since M29 and
      // stripped by the schema, so this list was pinning a payload that was
      // missing a field the service had always produced.
      "requiresShipping",
      // The lines saved for later, out of the basket.
      "saved",
    ]);
    expect(Object.keys(cart.money).sort()).toEqual([
      "chargesMinor",
      "currency",
      "discountMinor",
      "giftPackaging",
      "netMinor",
      "subtotalMinor",
      "tax",
      "totalMinor",
    ]);
    expect(cart.money.currency).toEqual({
      code: "EUR",
      minorUnit: 2,
      symbol: "\u20ac",
      symbolPosition: "BEFORE",
    });
    expect(cart.money.tax.breakdown).toEqual([
      { key: "vat", label: "VAT", percent: 22, amountMinor: 19475 },
    ]);
    expect(cart.lines[0]).toMatchObject({ unitPriceMinor: 120000, onSale: false });
    // 🔒 AC9 — nothing about how the shop is configured leaks to the customer.
    const wire = JSON.stringify(cart);
    for (const secret of ["standard", "world", "zoneKey", "priceListId", "source"]) {
      expect(wire).not.toContain(secret);
    }
  });

  describe("AC4/AC5 — several codes on one basket", () => {
    async function basketWithCodes() {
      const p = await makeProduct("stackable", 100000);
      await makeCoupons({
        data: [
          { code: "HALF", rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
          { code: "TENTH", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
          { code: "FIFTH", rules: [{ type: "PERCENTAGE", config: { percent: 20 } }] },
        ],
      });
      const start = await app.inject({ method: "GET", url: "/cart" });
      const cookie = cartCookie(start);
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: p.id },
      });
      return cookie;
    }

    const apply = (cookie: string, code: string) =>
      app.inject({ method: "POST", url: "/cart/coupon", headers: { cookie }, payload: { code } });

    it("takes a second code up to the limit, itemizing what each one took off", async () => {
      const cookie = await basketWithCodes();
      await setSaleRule({ coupons_max_per_cart: 2 });

      await apply(cookie, "HALF");
      const second = await apply(cookie, "TENTH");
      expect(second.statusCode).toBe(200);

      // Compounded, in application order: 100000 → −50000 → −5000 of the rest.
      expect(second.json().cart.coupons).toMatchObject([
        { code: "HALF", discountMinor: 50000 },
        { code: "TENTH", discountMinor: 5000 },
      ]);
      expect(second.json().cart.money).toMatchObject({
        discountMinor: 55000,
        totalMinor: 45000,
      });
    });

    it("refuses a third code, naming the limit", async () => {
      const cookie = await basketWithCodes();
      await setSaleRule({ coupons_max_per_cart: 2 });
      await apply(cookie, "HALF");
      await apply(cookie, "TENTH");

      const third = await apply(cookie, "FIFTH");
      expect(third.statusCode).toBe(422);
      expect(third.json().error?.message ?? third.json().message).toContain("2");
      // The basket is untouched — the two that were valid still apply.
      const after = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
      expect(after.json().cart.coupons).toHaveLength(2);
    });

    it("refuses the same code twice", async () => {
      const cookie = await basketWithCodes();
      await setSaleRule({ coupons_max_per_cart: 3 });
      await apply(cookie, "HALF");
      expect((await apply(cookie, "half")).statusCode).toBe(422);
    });

    it("refuses every code when the limit is zero, and leaves the basket alone", async () => {
      const cookie = await basketWithCodes();
      await setSaleRule({ coupons_max_per_cart: 0 });

      expect((await apply(cookie, "HALF")).statusCode).toBe(422);
      const after = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
      expect(after.json().cart.coupons).toEqual([]);
      expect(after.json().cart.money.totalMinor).toBe(100000);
    });

    it("removes one named code and leaves the others in place", async () => {
      const cookie = await basketWithCodes();
      await setSaleRule({ coupons_max_per_cart: 2 });
      await apply(cookie, "HALF");
      await apply(cookie, "TENTH");

      const removed = await app.inject({
        method: "DELETE",
        url: "/cart/coupon/HALF",
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json().cart.coupons).toMatchObject([{ code: "TENTH", discountMinor: 10000 }]);

      // A code the basket is not carrying is a 404, never a "remove them all".
      const missing = await app.inject({
        method: "DELETE",
        url: "/cart/coupon/HALF",
        headers: { cookie },
      });
      expect(missing.statusCode).toBe(404);
      const after = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
      expect(after.json().cart.coupons).toHaveLength(1);
    });
  });

  it("rejects an ineligible code with 422", async () => {
    const p = await makeProduct("ring", 100000);
    await makeCoupon({
      data: { code: "BIG", rules: [{ type: "MIN_TOTAL", config: { cents: 500000 } }] },
    });
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "BIG" },
    });
    expect(res.statusCode).toBe(422);
  });

  it("reserves the whole cart atomically, and a second reserve keeps the holds (#1137)", async () => {
    const p1 = await makeProduct("a", 100000);
    const p2 = await makeProduct("b", 200000);
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    for (const id of [p1.id, p2.id]) {
      await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: id },
      });
    }

    const reserve = await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } });
    expect(reserve.statusCode).toBe(200);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(2);

    // Reserving again keeps what the cart holds: not refused, and nothing
    // double-booked. It was a 409 telling the buyer their own pieces were no
    // longer available (#1137).
    const held = await prisma.reservation.findMany({
      where: { status: "ACTIVE" },
      orderBy: { id: "asc" },
    });
    const again = await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } });
    expect(again.statusCode).toBe(200);
    const after = await prisma.reservation.findMany({
      where: { status: "ACTIVE" },
      orderBy: { id: "asc" },
    });
    expect(after.map((r) => [r.id, r.expiresAt.getTime()])).toEqual(
      held.map((r) => [r.id, r.expiresAt.getTime()]),
    );
  });

  it("merges a guest cart into the user's on the first authenticated request", async () => {
    const p = await makeProduct("piece", 300000);
    const start = await app.inject({ method: "GET", url: "/cart" });
    const guestCookie = cartCookie(start);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: guestCookie },
      payload: { productId: p.id },
    });

    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const merged = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { cookie: `${auth}; ${guestCookie}` },
    });
    expect(merged.json().cart.lines).toHaveLength(1);
    // The user now owns a cart with the merged line.
    const userCart = await prisma.cart.findFirst({
      where: { userId: user.id },
      include: { lines: true },
    });
    expect(userCart?.lines).toHaveLength(1);
  });
});
