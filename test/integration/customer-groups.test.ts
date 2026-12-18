import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.10 — who the buyer is, commercially.
 *
 * The claim this file has to prove is "one resolver, no divergence": a
 * wholesale customer sees their list price on the card, on the page, in the
 * cart and at checkout — and a guest, or someone forging a header, never does.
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
const { resolveCustomerGroup, resolvePriceListId } =
  await import("../../src/services/commerce/customer-group.service.js");
const { buildPriceContext, resolvePricesFor } =
  await import("../../src/services/catalog/price.service.js");
const { resolveTaxContext } =
  await import("../../src/services/commerce/tax/tax-context.service.js");
const { getRule } = await import("../../src/services/coupon/registry.js");
await import("../../src/services/coupon/rules/gates.js"); // self-registration
const { customerGroups } = await import("../../src/services/commerce/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");

const AT = new Date("2026-06-01T00:00:00.000Z");

describe("customer groups & price lists (M29 T29.10)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let editorCookie: string;
  let wholesaleCookie: string;
  let retailCookie: string;
  let wholesaleUserId: string;
  let retailUserId: string;
  let productTypeId: string;
  let entryId: string;
  let defaultGroupId: string;
  let wholesaleGroupId: string;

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
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const wholesale = await prisma.user.create({ data: { email: "b2b@x.com" } });
    const retail = await prisma.user.create({ data: { email: "shopper@x.com" } });
    wholesaleUserId = wholesale.id;
    retailUserId = retail.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    editorCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;
    wholesaleCookie = `access_token=${app.jwt.sign({ userId: wholesale.id })}`;
    retailCookie = `access_token=${app.jwt.sign({ userId: retail.id })}`;

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await syncReference(customerGroups);
    // A minimal tax setup so the tax context has something to resolve.
    const taxClass = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: taxClass.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    defaultGroupId = (await prisma.customerGroup.findUniqueOrThrow({ where: { key: "default" } }))
      .id;

    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    productTypeId = type.id;
    entryId = (
      await prisma.entry.create({
        data: {
          contentTypeId: productTypeId,
          title: "Bag One",
          slug: "bag-one",
          urlEncode: "bag-one",
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { price_cents: 120000, availability: "in_stock" },
        },
      })
    ).id;
    await bustSaleRules();
  });

  afterEach(async () => {
    await bustSaleRules();
    await bustCurrencyCache();
  });

  /** A wholesale group + its EUR list + a list price for the product. */
  async function setUpWholesale(
    overrides: {
      taxExempt?: boolean;
      priceDisplayMode?: "INCLUSIVE" | "EXCLUSIVE";
      amountMinor?: number;
      priority?: number;
      validFrom?: Date | null;
      validTo?: Date | null;
    } = {},
  ) {
    const group = await prisma.customerGroup.create({
      data: {
        key: "wholesale",
        name: "Wholesale",
        sortOrder: 10,
        taxExempt: overrides.taxExempt ?? false,
        priceDisplayMode: overrides.priceDisplayMode ?? "INCLUSIVE",
      },
    });
    wholesaleGroupId = group.id;
    const list = await prisma.priceList.create({
      data: {
        key: "wholesale-eur",
        name: "Wholesale (EUR)",
        currencyCode: "EUR",
        groupId: group.id,
        priority: overrides.priority ?? 10,
        validFrom: overrides.validFrom ?? null,
        validTo: overrides.validTo ?? null,
      },
    });
    await prisma.entryPrice.create({
      data: {
        entryId,
        currencyCode: "EUR",
        priceListId: list.id,
        amountMinor: overrides.amountMinor ?? 90000,
      },
    });
    await prisma.userCustomerGroup.create({
      data: { userId: wholesaleUserId, groupId: group.id },
    });
    return { group, list };
  }

  const listProducts = (cookie?: string) =>
    app.inject({
      method: "GET",
      url: "/catalog/products",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  const getProduct = (cookie?: string) =>
    app.inject({
      method: "GET",
      url: "/catalog/products/bag-one",
      ...(cookie ? { headers: { cookie } } : {}),
    });

  describe("group resolution", () => {
    it("puts a guest in the default group", async () => {
      const group = await resolveCustomerGroup(null);
      expect(group).toMatchObject({ key: "default", isDefault: true, taxExempt: false });
    });

    it("puts a user with no membership in the default group too", async () => {
      expect((await resolveCustomerGroup(retailUserId)).key).toBe("default");
    });

    it("resolves a member to their own group", async () => {
      await setUpWholesale();
      expect((await resolveCustomerGroup(wholesaleUserId)).key).toBe("wholesale");
    });

    it("picks the strongest group when a buyer belongs to several", async () => {
      await setUpWholesale();
      const vip = await prisma.customerGroup.create({
        data: { key: "vip", name: "VIP", sortOrder: 50 },
      });
      await prisma.userCustomerGroup.create({
        data: { userId: wholesaleUserId, groupId: vip.id },
      });
      expect((await resolveCustomerGroup(wholesaleUserId)).key).toBe("vip");
    });

    it("falls back to a no-group identity when the instance has none", async () => {
      await prisma.customerGroup.deleteMany();
      const group = await resolveCustomerGroup(retailUserId);
      expect(group).toMatchObject({ id: null, key: "default", priceDisplayMode: "INCLUSIVE" });
    });
  });

  describe("AC1 — one resolver, no divergence", () => {
    it("returns the list price on the card, the page and the cart", async () => {
      await setUpWholesale();

      const card = (await listProducts(wholesaleCookie)).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 90000, source: "price_list" });

      const page = (await getProduct(wholesaleCookie)).json();
      expect(page.price).toMatchObject({ amountMinor: 90000, source: "price_list" });

      const cart = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie: wholesaleCookie },
        payload: { productId: entryId },
      });
      expect(cart.statusCode).toBe(201);
      const line = await prisma.cartLine.findFirstOrThrow();
      expect(line.unitPriceCents).toBe(90000);
    });

    it("AC2 — a guest and a retail customer both get the shelf price", async () => {
      await setUpWholesale();
      for (const cookie of [undefined, retailCookie]) {
        const card = (await listProducts(cookie)).json().products[0];
        expect(card.price).toMatchObject({ amountMinor: 120000, source: "base" });
      }
    });

    it("AC10 — group membership cannot be asserted by the client", async () => {
      await setUpWholesale();
      // Every shape a client could try: a header, a query param, a cookie value.
      const forged = await app.inject({
        method: "GET",
        url: `/catalog/products?priceListId=wholesale-eur&groupKey=wholesale`,
        headers: {
          cookie: retailCookie,
          "x-customer-group": "wholesale",
          "x-price-list": "wholesale-eur",
        },
      });
      // Until BUG-API-01 the unknown query params were stripped and this
      // returned 200 at the shelf price — the forgery failed, but silently.
      // It is now refused outright.
      expect(forged.statusCode).toBe(400);

      // The property that actually mattered is asserted separately, because it
      // is a different mechanism: HEADERS are not schema-validated, so they
      // still reach the server. They must still change nothing about who the
      // server thinks is asking.
      const headersOnly = await app.inject({
        method: "GET",
        url: `/catalog/products`,
        headers: {
          cookie: retailCookie,
          "x-customer-group": "wholesale",
          "x-price-list": "wholesale-eur",
        },
      });
      expect(headersOnly.statusCode).toBe(200);
      expect(headersOnly.json().products[0].price).toMatchObject({
        amountMinor: 120000,
        source: "base",
      });
    });

    it("AC10 — an anonymous request cannot reach a group's prices at all", async () => {
      await setUpWholesale();
      const card = (await listProducts()).json().products[0];
      expect(card.price.source).toBe("base");
      expect(card.price.priceListId).toBeUndefined();
    });
  });

  describe("price-list precedence", () => {
    it("AC3 — the higher priority wins", async () => {
      const { group } = await setUpWholesale({ priority: 10 });
      const better = await prisma.priceList.create({
        data: {
          key: "wholesale-promo",
          name: "Promo",
          currencyCode: "EUR",
          groupId: group.id,
          priority: 50,
        },
      });
      await prisma.entryPrice.create({
        data: { entryId, currencyCode: "EUR", priceListId: better.id, amountMinor: 80000 },
      });

      const card = (await listProducts(wholesaleCookie)).json().products[0];
      expect(card.price.amountMinor).toBe(80000);
    });

    it("AC3 — equal priority resolves deterministically (newest first)", async () => {
      const { group } = await setUpWholesale({ priority: 10 });
      const tie = await prisma.priceList.create({
        data: {
          key: "wholesale-tie",
          name: "Tie",
          currencyCode: "EUR",
          groupId: group.id,
          priority: 10,
        },
      });
      await prisma.entryPrice.create({
        data: { entryId, currencyCode: "EUR", priceListId: tie.id, amountMinor: 70000 },
      });

      const groupCtx = await resolveCustomerGroup(wholesaleUserId);
      const first = await resolvePriceListId(groupCtx, "EUR", AT);
      const second = await resolvePriceListId(groupCtx, "EUR", AT);
      expect(first).toBe(tie.id);
      expect(second).toBe(first);
    });

    it("AC4 — an expired list is never applied", async () => {
      await setUpWholesale({ validTo: new Date("2026-01-01T00:00:00.000Z") });
      const groupCtx = await resolveCustomerGroup(wholesaleUserId);
      expect(await resolvePriceListId(groupCtx, "EUR", AT)).toBeNull();

      const card = (await listProducts(wholesaleCookie)).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 120000, source: "base" });
    });

    it("AC4 — a future list is not applied yet", async () => {
      await setUpWholesale({ validFrom: new Date("2027-01-01T00:00:00.000Z") });
      const groupCtx = await resolveCustomerGroup(wholesaleUserId);
      expect(await resolvePriceListId(groupCtx, "EUR", AT)).toBeNull();
    });

    it("an ungrouped list applies to everybody", async () => {
      const list = await prisma.priceList.create({
        data: { key: "seasonal", name: "Seasonal", currencyCode: "EUR", priority: 5 },
      });
      await prisma.entryPrice.create({
        data: { entryId, currencyCode: "EUR", priceListId: list.id, amountMinor: 110000 },
      });

      const card = (await listProducts(retailCookie)).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 110000, source: "price_list" });
    });

    it("ignores a list for another currency", async () => {
      await prisma.currency.create({ data: { code: "USD", name: "Dollar", symbol: "$" } });
      const { group } = await setUpWholesale();
      await prisma.priceList.update({
        where: { id: (await prisma.priceList.findFirstOrThrow()).id },
        data: { currencyCode: "USD" },
      });
      const groupCtx = await resolveCustomerGroup(wholesaleUserId);
      expect(await resolvePriceListId(groupCtx, "EUR", AT)).toBeNull();
      expect(group.key).toBe("wholesale");
    });
  });

  describe("group-scoped tax & display", () => {
    it("AC5 — an exempt group zero-rates the sale with a reason", async () => {
      await setUpWholesale({ taxExempt: true });
      const context = await resolveTaxContext({
        typeKey: "product",
        userId: wholesaleUserId,
        shipping: { countryCode: "IT" },
        at: AT,
      });
      expect(context.treatment.kind).toBe("exempt_customer");
      expect(context.treatment.zeroRated?.reason).toBe("customer_exempt");
      expect(context.snapshot.treatment.noteKey).toBe("tax.note.exempt_customer");
    });

    it("AC5 — a non-exempt group is taxed normally", async () => {
      await setUpWholesale({ taxExempt: false });
      const context = await resolveTaxContext({
        typeKey: "product",
        userId: wholesaleUserId,
        shipping: { countryCode: "IT" },
        at: AT,
      });
      expect(context.treatment.zeroRated).toBeNull();
    });

    it("AC6 — the display mode travels with the price", async () => {
      await setUpWholesale({ priceDisplayMode: "EXCLUSIVE" });
      const b2b = (await listProducts(wholesaleCookie)).json().products[0];
      expect(b2b.price.displayMode).toBe("EXCLUSIVE");

      const consumer = (await listProducts(retailCookie)).json().products[0];
      expect(consumer.price.displayMode).toBe("INCLUSIVE");
    });
  });

  describe("AC9 — resolution stays cheap", () => {
    it("resolves the group once for a whole page of products", async () => {
      await setUpWholesale();
      const ctx = await buildPriceContext({ typeKey: "product", userId: wholesaleUserId });
      expect(ctx.group?.key).toBe("wholesale");
      expect(ctx.priceListId).toBeTruthy();

      // The context is prepared once; resolving N entries against it adds no
      // group or list lookups at all.
      const prices = await resolvePricesFor([{ id: entryId, data: { price_cents: 120000 } }], ctx);
      expect(prices.get(entryId)?.amountMinor).toBe(90000);
    });
  });

  describe("AC7 — the CUSTOMER_GROUP coupon gate", () => {
    const ctx = (groupKey?: string) =>
      ({
        now: AT,
        currency: "EUR",
        destinationCountry: null,
        lines: [],
        subtotalCents: 10000,
        customer: groupKey ? { id: "u1", isVip: false, tags: [], groupKey } : null,
        hasPriorOrders: false,
        couponGlobalRedemptions: 0,
        couponCustomerRedemptions: 0,
        eligibleLines: [],
        eligibleSubtotalCents: 10000,
      }) as never;

    /** The gate reached ONLY through the registry — no engine change (AC7). */
    const gate = (config: Record<string, unknown>, groupKey?: string) => {
      const handler = getRule("CUSTOMER_GROUP");
      expect(handler?.kind).toBe("gate");
      return handler!.evaluate!(config, ctx(groupKey));
    };

    it("admits a member of a listed group", () => {
      expect(gate({ in: ["wholesale"] }, "wholesale")).toMatchObject({ ok: true });
    });

    it("denies everyone else, guests included", () => {
      expect(gate({ in: ["wholesale"] }, "default")).toMatchObject({
        ok: false,
        reasonKey: "coupon.wrong_customer_group",
      });
      expect(gate({ in: ["wholesale"] })).toMatchObject({ ok: false });
    });

    it("supports an exclusion list", () => {
      expect(gate({ notIn: ["staff"] }, "wholesale")).toMatchObject({ ok: true });
      expect(gate({ notIn: ["staff"] }, "staff")).toMatchObject({ ok: false });
    });
  });

  describe("the admin surface", () => {
    const post = (path: string, payload: Record<string, unknown>, cookie = adminCookie) =>
      app.inject({ method: "POST", url: `/admin/commerce${path}`, headers: { cookie }, payload });

    it("creates a group and keeps exactly one default", async () => {
      const created = await post("/groups", {
        key: "wholesale",
        name: "Wholesale",
        taxExempt: true,
        isDefault: true,
      });
      expect(created.statusCode).toBe(201);

      const listed = await app.inject({
        method: "GET",
        url: "/admin/commerce/groups",
        headers: { cookie: adminCookie },
      });
      const defaults = listed
        .json()
        .groups.filter((g: { isDefault: boolean }) => g.isDefault)
        .map((g: { key: string }) => g.key);
      expect(defaults).toEqual(["wholesale"]);
    });

    it("refuses a duplicate key and a malformed one", async () => {
      await post("/groups", { key: "wholesale", name: "Wholesale" });
      expect((await post("/groups", { key: "wholesale", name: "Again" })).statusCode).toBe(409);
      expect((await post("/groups", { key: "Whole Sale", name: "Bad" })).statusCode).toBe(422);
    });

    it("AC8 — refuses to delete a group that still has members", async () => {
      await setUpWholesale();
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/commerce/groups/${wholesaleGroupId}`,
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(409);
      expect(await prisma.customerGroup.count({ where: { id: wholesaleGroupId } })).toBe(1);
    });

    it("AC8 — refuses to delete the default group", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/commerce/groups/${defaultGroupId}`,
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(409);
    });

    it("deletes an unused group", async () => {
      const created = (await post("/groups", { key: "staff", name: "Staff" })).json().group;
      const response = await app.inject({
        method: "DELETE",
        url: `/admin/commerce/groups/${created.id}`,
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(204);
    });

    it("assigns and removes a membership, and the price follows", async () => {
      await setUpWholesale();
      await prisma.userCustomerGroup.deleteMany({ where: { userId: wholesaleUserId } });
      expect((await listProducts(wholesaleCookie)).json().products[0].price.source).toBe("base");

      const assigned = await app.inject({
        method: "PUT",
        url: `/admin/commerce/customers/${wholesaleUserId}/groups`,
        headers: { cookie: adminCookie },
        payload: { groupKey: "wholesale", member: true },
      });
      expect(assigned.json().groups[0].key).toBe("wholesale");
      expect((await listProducts(wholesaleCookie)).json().products[0].price.source).toBe(
        "price_list",
      );

      await app.inject({
        method: "PUT",
        url: `/admin/commerce/customers/${wholesaleUserId}/groups`,
        headers: { cookie: adminCookie },
        payload: { groupKey: "wholesale", member: false },
      });
      expect((await listProducts(wholesaleCookie)).json().products[0].price.source).toBe("base");
    });

    it("creates a price list and refuses an inverted window", async () => {
      const created = await post("/price-lists", {
        key: "wholesale-eur",
        name: "Wholesale (EUR)",
        currencyCode: "EUR",
        priority: 10,
      });
      expect(created.statusCode).toBe(201);

      const inverted = await post("/price-lists", {
        key: "bad",
        name: "Bad",
        currencyCode: "EUR",
        validFrom: "2026-06-01T00:00:00.000Z",
        validTo: "2026-01-01T00:00:00.000Z",
      });
      expect(inverted.statusCode).toBe(422);
    });

    it("deleting a price list takes its prices with it, leaving the base price", async () => {
      await setUpWholesale();
      const list = await prisma.priceList.findFirstOrThrow();
      const response = await app.inject({
        method: "DELETE",
        // A list holding prices is deleted only when the operator says so (F-150).
        url: `/admin/commerce/price-lists/${list.id}?force=true`,
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(204);
      expect(await prisma.entryPrice.count()).toBe(0);
      expect((await listProducts(wholesaleCookie)).json().products[0].price.amountMinor).toBe(
        120000,
      );
    });

    it("is closed to an admin without the capability, and to anonymous callers", async () => {
      expect((await post("/groups", { key: "x", name: "X" }, editorCookie)).statusCode).toBe(403);
      const anon = await app.inject({ method: "GET", url: "/admin/commerce/groups" });
      expect(anon.statusCode).toBe(401);
    });

    it("audits a membership change", async () => {
      await setUpWholesale();
      await app.inject({
        method: "PUT",
        url: `/admin/commerce/customers/${retailUserId}/groups`,
        headers: { cookie: adminCookie },
        payload: { groupKey: "wholesale", member: true },
      });
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: "customer_group.assign" },
      });
      expect(entry.targetId).toBe(retailUserId);
    });
  });

  describe("the seed", () => {
    it("ships a single default group and nothing else", async () => {
      // A fresh install: the rows gone AND the ledger's memory of them, or the
      // sync would read the deletion as an operator's and rightly keep it.
      await prisma.customerGroup.deleteMany();
      await prisma.referenceDataLedger.deleteMany({ where: { definition: customerGroups.key } });
      await syncReference(customerGroups);
      await syncReference(customerGroups);

      const groups = await prisma.customerGroup.findMany();
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({
        key: "default",
        isDefault: true,
        taxExempt: false,
        priceDisplayMode: "INCLUSIVE",
      });
    });
  });
});
