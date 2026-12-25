import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { seedShop, setSetting, cartCookie, makeProduct, ADDRESS } =
  await import("../checkout/_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * The most one order may take of a unit (`maxPerOrder`): set by an operator on
 * the unit, said on the product's page and on each variant, and refused at every
 * door that sets a quantity, with the cap and never the stock.
 */
describe("maxPerOrder — the most one order may take of a unit", () => {
  let app: FastifyInstance;
  let shop: Shop;
  let operator: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    bustWorkflowCache();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    await bustCurrencyCache();
    operator = (await asAdminWithCapability(app, ["settings:manage"])).cookie;
  });

  /** A product sold by the bag: one counted unit with 50 on the shelf. */
  async function bags(slug = "flour") {
    const product = await makeProduct(slug, 500);
    const { id } = await ensureImplicitUnit(product.id);
    await prisma.productUnit.update({
      where: { id },
      data: { tracksQuantity: true, quantity: 50, availability: "in_stock" },
    });
    return { productId: product.id, unitId: id, slug };
  }
  const setCap = (unitId: string, maxPerOrder: number | null) =>
    app.inject({
      method: "PATCH",
      url: `/admin/inventory/units/${unitId}/thresholds`,
      headers: { cookie: operator },
      payload: { maxPerOrder },
    });
  const newCart = async () => cartCookie(await app.inject({ method: "GET", url: "/cart" }));
  const add = (cookie: string, productId: string, quantity: number) =>
    app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId, quantity },
    });
  const keyOf = (res: { json: () => { error: { key: string; params?: unknown } } }) =>
    res.json().error;

  it("S1 200 — no cap is the default: nothing on the page, 30 bags go in", async () => {
    const { productId, slug } = await bags();
    const page = await app.inject({ method: "GET", url: `/catalog/products/${slug}` });
    expect(page.statusCode, page.body).toBe(200);
    expect(JSON.stringify(page.json())).not.toContain("maxPerOrder");
    expect((await add(await newCart(), productId, 30)).statusCode).toBe(201);
  });

  it("S2 422 — 🔴 a cap of 5: the page says 5, 6 is refused with the cap and no stock figure, 5 goes in", async () => {
    const { productId, unitId, slug } = await bags();
    const set = await setCap(unitId, 5);
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().unit.maxPerOrder).toBe(5);

    const page = await app.inject({ method: "GET", url: `/catalog/products/${slug}` });
    expect(JSON.stringify(page.json())).toContain('"maxPerOrder":5');

    const cookie = await newCart();
    const over = await add(cookie, productId, 6);
    expectError(over, 422, "VALIDATION_FAILED");
    expect(keyOf(over)).toMatchObject({ key: "cart.max_per_order" });
    expect(over.body).toContain("5");
    expect(over.body).not.toContain("50");
    expect(await prisma.cartLine.count()).toBe(0);
    expect((await add(cookie, productId, 5)).statusCode).toBe(201);
  });

  it("S2b — the page reads its own cap in the read that finds its variants: no statement of its own", async () => {
    const { unitId, slug } = await bags();
    await setCap(unitId, 5);
    const page = () => app.inject({ method: "GET", url: `/catalog/products/${slug}` });
    await page(); // warm the caches, so the count is the read's and not a first boot's
    // Spied where a separate read of the unit, or of the entry for its group,
    // would go: by delegate, so a regression is a number and not a stopwatch.
    const spies = [
      vi.spyOn(prisma.productUnit, "findFirst"),
      vi.spyOn(prisma.productUnit, "findUnique"),
      vi.spyOn(prisma.entry, "findUnique"),
    ];
    const raw = vi.spyOn(prisma, "$queryRaw");
    try {
      const capped = await page();
      expect(JSON.stringify(capped.json())).toContain('"maxPerOrder":5');
      const reads = spies.map((spy) => spy.mock.calls.length);
      const rawReads = raw.mock.calls.length;

      // An uncapped page costs the same: the cap is a column of a read it
      // already makes, not a read of its own.
      await setCap(unitId, null);
      raw.mockClear();
      for (const spy of spies) spy.mockClear();
      await page();
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual(reads);
      expect(raw.mock.calls.length).toBe(rawReads);
      expect(
        reads.every((count) => count === 0),
        `separate unit or entry reads: ${reads}`,
      ).toBe(true);
    } finally {
      raw.mockRestore();
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("S3 422 — the quantity door refuses past the cap too, and the line keeps its number", async () => {
    const { productId, unitId } = await bags();
    await setCap(unitId, 3);
    const cookie = await newCart();
    await add(cookie, productId, 2);
    const res = await app.inject({
      method: "PATCH",
      url: `/cart/lines/${productId}`,
      headers: { cookie },
      payload: { quantity: 4 },
    });
    expect(keyOf(res)).toMatchObject({ key: "cart.max_per_order" });
    expect((await prisma.cartLine.findFirstOrThrow()).quantity).toBe(2);
  });

  it("S4 422 — 🔴 a cap lowered while the line sat in the cart: checkout refuses it, nothing is ordered", async () => {
    const { productId, unitId } = await bags();
    const cookie = await newCart();
    expect((await add(cookie, productId, 8)).statusCode).toBe(201);
    await setCap(unitId, 4);
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email: "buyer@example.com",
        consentAccepted: true,
      },
    });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(keyOf(res)).toMatchObject({ key: "cart.max_per_order" });
    expect(await prisma.order.count()).toBe(0);
  });

  it("S5 — null clears it; 0 and 1000 are 400", async () => {
    const { productId, unitId } = await bags();
    await setCap(unitId, 2);
    expect((await setCap(unitId, 0)).statusCode).toBe(400);
    expect((await setCap(unitId, 1000)).statusCode).toBe(400);
    const cleared = await setCap(unitId, null);
    expect(cleared.json().unit.maxPerOrder).toBeNull();
    expect((await add(await newCart(), productId, 10)).statusCode).toBe(201);
  });
});
