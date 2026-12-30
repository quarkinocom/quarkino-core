import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectFieldValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { seedShop, setSetting, cartCookie, makeProduct, ADDRESS } = await import("./_fixtures.js");
const { transitionOrder } =
  await import("../../../src/services/order/workflow/transition.service.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * The purchase path acts on the variant a line names (M79 T79.5).
 *
 * Every scenario has two sizes of one shirt, M and L, and asserts on BOTH:
 * what happened to the one acted on, and that the other stood still. A path
 * that still resolved the product to one unit would pass any single-size test.
 */

const SYSTEM = { kind: "system", reason: "test" } as const;

describe("POST /checkout — a product sold by variant, from cart to order", () => {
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

  /** A shirt with sizes M and L, one piece of each in stock. */
  async function shirt(slug = "shirt", priceCents = 1000) {
    const product = await makeProduct(slug, priceCents);
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const field = await prisma.contentFieldDefinition.upsert({
      where: { key: "size" },
      update: {},
      create: {
        key: "size",
        label: "Size",
        type: "SELECT",
        config: { options: [{ value: "m" }, { value: "l" }], variantOption: true },
      },
    });
    await prisma.contentTypeField.upsert({
      where: { contentTypeId_fieldId: { contentTypeId: type.id, fieldId: field.id } },
      update: {},
      create: { contentTypeId: type.id, fieldId: field.id },
    });
    const variant = async (size: string) => {
      const res = await app.inject({
        method: "POST",
        url: `/admin/inventory/products/${product.id}/units`,
        headers: { cookie: operator },
        payload: { optionValues: { size }, code: `${slug}-${size}` },
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().unit.id as string;
    };
    const m = await variant("m");
    const l = await variant("l");
    const stocked = await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${l}/movements`,
      headers: { cookie: operator },
      payload: { quantity: 1, reasonKey: "delivery" },
    });
    expect(stocked.statusCode, stocked.body).toBe(201);
    return { productId: product.id, m, l };
  }

  const newCart = async () => cartCookie(await app.inject({ method: "GET", url: "/cart" }));
  const add = (cookie: string, productId: string, productUnitId?: string) =>
    app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId, ...(productUnitId ? { productUnitId } : {}) },
    });
  const checkout = (cookie: string, email = "buyer@example.com") =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email,
        consentAccepted: true,
      },
    });
  const availabilityOf = async (...ids: string[]) =>
    (await prisma.productUnit.findMany({ where: { id: { in: ids } } }))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
      .map((unit) => unit.availability);

  it("AC1 — both sizes are two lines of one cart, and checkout holds and orders both", async () => {
    const { productId, m, l } = await shirt();
    const option = (value: string) => ({ key: "size", label: "Size", value, valueLabel: value });
    const cookie = await newCart();
    expect((await add(cookie, productId, m)).statusCode).toBe(201);
    const second = await add(cookie, productId, l);
    expect(second.statusCode).toBe(201);
    expect(
      second
        .json()
        .cart.lines.map((line: Record<string, unknown>) => [line.productId, line.variant]),
    ).toEqual([
      [productId, { productUnitId: m, optionValues: { size: "m" }, options: [option("m")] }],
      [productId, { productUnitId: l, optionValues: { size: "l" }, options: [option("l")] }],
    ]);
    expect(second.json().cart.money.subtotalMinor).toBe(2000);
    // The same size twice is still one line.
    expectError(await add(cookie, productId, m), 409, "CONFLICT");

    const res = await checkout(cookie);
    expect(res.statusCode, res.body).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: res.json().order.id },
      include: { lines: { orderBy: { id: "asc" } }, reservations: true },
    });
    expect(order.lines.map((line) => line.productUnitId).sort()).toEqual([m, l].sort());
    expect(order.lines.every((line) => line.netCents !== null)).toBe(true);
    expect(order.reservations.map((hold) => hold.productUnitId).sort()).toEqual([m, l].sort());
    expect(await availabilityOf(m, l)).toEqual(["reserved", "reserved"]);
  });

  it("AC2 — held, sold and restocked, M moves alone and L stands still", async () => {
    const { productId, m, l } = await shirt();
    const cookie = await newCart();
    await add(cookie, productId, m);
    const res = await checkout(cookie);
    expect(res.statusCode, res.body).toBe(201);
    const orderId = res.json().order.id as string;
    expect(await availabilityOf(m, l)).toEqual(["reserved", "in_stock"]);

    await transitionOrder(orderId, "paid", SYSTEM);
    expect(await availabilityOf(m, l)).toEqual(["sold", "in_stock"]);
    const quantities = async () =>
      (await prisma.productUnit.findMany({ where: { id: { in: [m, l] } } }))
        .sort((a) => (a.id === m ? -1 : 1))
        .map((unit) => unit.quantity);
    expect(await quantities()).toEqual([0, 1]);
    // The product is still on sale: L is.
    const product = await prisma.entry.findUniqueOrThrow({ where: { id: productId } });
    expect((product.data as { availability: string }).availability).toBe("in_stock");

    await transitionOrder(orderId, "cancelled", SYSTEM, { confirm: true });
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "in_stock"]);
    expect(await quantities()).toEqual([1, 1]);
    expect(
      await prisma.stockMovement.count({ where: { productUnitId: l, kind: { not: "stock_in" } } }),
    ).toBe(0);
  });

  it("AC2 — another cart's hold on M does not stop this one taking L", async () => {
    const { productId, m, l } = await shirt();
    const first = await newCart();
    await add(first, productId, m);
    expect((await checkout(first, "first@example.com")).statusCode).toBe(201);

    const second = await newCart();
    // M is held: it cannot be added. L can, and is bought.
    expectError(await add(second, productId, m), 409, "CONFLICT");
    expect((await add(second, productId, l)).statusCode).toBe(201);
    const res = await checkout(second, "second@example.com");
    expect(res.statusCode, res.body).toBe(201);
    expect(await availabilityOf(m, l)).toEqual(["reserved", "reserved"]);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(2);

    // The first order is paid: its hold on M is consumed, and the second
    // order's hold on L, a hold on the same PRODUCT, is not.
    const holds = async () =>
      (await prisma.reservation.findMany({ where: { productUnitId: { in: [m, l] } } }))
        .sort((a) => (a.productUnitId === m ? -1 : 1))
        .map((hold) => hold.status);
    const [firstOrder] = await prisma.order.findMany({ where: { email: "first@example.com" } });
    await transitionOrder(firstOrder!.id, "paid", SYSTEM);
    expect(await holds()).toEqual(["CONSUMED", "ACTIVE"]);
    expect(await availabilityOf(m, l)).toEqual(["sold", "reserved"]);
    // And cancelled: M's consumed hold is released, L's is still its order's.
    await transitionOrder(firstOrder!.id, "cancelled", SYSTEM, { confirm: true });
    expect(await holds()).toEqual(["RELEASED", "ACTIVE"]);
    expect(await availabilityOf(m, l)).toEqual(["in_stock", "reserved"]);
  });

  it("AC3 — no variant named is a 422; another product's unit, a retired one and a stranger are 404", async () => {
    const { productId, m } = await shirt();
    const other = await shirt("jacket");
    const cookie = await newCart();
    const bare = await add(cookie, productId);
    expectFieldValidationError(bare, "productUnitId");
    expectError(await add(cookie, productId, other.m), 404, "NOT_FOUND");
    expectError(await add(cookie, productId, "no-such-unit"), 404, "NOT_FOUND");
    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });
    expectError(await add(cookie, productId, m), 404, "NOT_FOUND");
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("AC4 — M's own price is charged for M, and the product's for L", async () => {
    const { productId, m, l } = await shirt();
    const admin = (await asAdmin(app)).cookie;
    for (const payload of [
      { currencyCode: "EUR", amountMinor: 1000 },
      { currencyCode: "EUR", amountMinor: 900, productUnitId: m },
    ]) {
      const saved = await app.inject({
        method: "PUT",
        url: `/admin/entries/${productId}/prices`,
        headers: { cookie: admin },
        payload,
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    const cookie = await newCart();
    await add(cookie, productId, m);
    const cart = (await add(cookie, productId, l)).json().cart;
    expect(
      cart.lines.map((line: { variant: { productUnitId: string }; unitPriceMinor: number }) => [
        line.variant.productUnitId,
        line.unitPriceMinor,
      ]),
    ).toEqual([
      [m, 900],
      [l, 1000],
    ]);
    expect(cart.money.subtotalMinor).toBe(1900);

    const res = await checkout(cookie);
    expect(res.statusCode, res.body).toBe(201);
    const lines = await prisma.orderLine.findMany({ where: { orderId: res.json().order.id } });
    expect(
      lines
        .sort((a, b) => a.unitPriceCents - b.unitPriceCents)
        .map((line) => [line.productUnitId, line.unitPriceCents]),
    ).toEqual([
      [m, 900],
      [l, 1000],
    ]);

    // A product's own unit takes no override: it is priced by the product.
    const plain = await makeProduct("lamp", 5000);
    const own = (
      await app.inject({
        method: "GET",
        url: `/admin/inventory/products/${plain.id}/units`,
        headers: { cookie: operator },
      })
    ).json().units[0].id as string;
    expectError(
      await app.inject({
        method: "PUT",
        url: `/admin/entries/${plain.id}/prices`,
        headers: { cookie: admin },
        payload: { currencyCode: "EUR", amountMinor: 1, productUnitId: own },
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("AC5 — a variant retired while in a cart: checkout refuses, naming the line; the cart then drops it", async () => {
    const { productId, m, l } = await shirt("coat");
    const cookie = await newCart();
    await add(cookie, productId, m);
    await add(cookie, productId, l);
    await app.inject({
      method: "POST",
      url: `/admin/inventory/units/${m}/retire`,
      headers: { cookie: operator },
      payload: { reason: "Discontinued." },
    });

    const refused = await checkout(cookie);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(/coat/);
    expect(await prisma.order.count()).toBe(0);

    const cart = (await app.inject({ method: "GET", url: "/cart", headers: { cookie } })).json()
      .cart;
    expect(
      cart.lines.map((line: { variant: { productUnitId: string } }) => line.variant.productUnitId),
    ).toEqual([l]);
    expect(cart.removed).toEqual([
      { productEntryId: productId, productUnitId: m, reason: "removed" },
    ]);
    expect((await checkout(cookie)).statusCode).toBe(201);
  });

  it("removes one size's line by its unit, and every line of the product without one", async () => {
    const { productId, m, l } = await shirt();
    const cookie = await newCart();
    await add(cookie, productId, m);
    await add(cookie, productId, l);
    const one = await app.inject({
      method: "DELETE",
      url: `/cart/lines/${productId}?productUnitId=${m}`,
      headers: { cookie },
    });
    expect(
      one
        .json()
        .cart.lines.map(
          (line: { variant: { productUnitId: string } }) => line.variant.productUnitId,
        ),
    ).toEqual([l]);
    await add(cookie, productId, m);
    const all = await app.inject({
      method: "DELETE",
      url: `/cart/lines/${productId}`,
      headers: { cookie },
    });
    expect(all.json().cart.lines).toEqual([]);
  });

  it("AC6 — an order placed before its product had variants still settles on the unit it named", async () => {
    const product = await makeProduct("vase", 4000);
    const cookie = await newCart();
    await add(cookie, product.id);
    const res = await checkout(cookie);
    expect(res.statusCode, res.body).toBe(201);
    const orderId = res.json().order.id as string;
    const [line] = await prisma.orderLine.findMany({ where: { orderId } });

    // The operator gives the product a variant: the order's unit is promoted.
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: "size",
        label: "Size",
        type: "SELECT",
        config: { options: [{ value: "m" }], variantOption: true },
      },
    });
    await prisma.contentTypeField.create({ data: { contentTypeId: type.id, fieldId: field.id } });
    const promoted = await app.inject({
      method: "POST",
      url: `/admin/inventory/products/${product.id}/units`,
      headers: { cookie: operator },
      payload: { optionValues: { size: "m" } },
    });
    expect(promoted.json().unit.id).toBe(line!.productUnitId);

    await transitionOrder(orderId, "paid", SYSTEM);
    expect(await availabilityOf(line!.productUnitId!)).toEqual(["sold"]);
    await transitionOrder(orderId, "cancelled", SYSTEM, { confirm: true });
    expect(await availabilityOf(line!.productUnitId!)).toEqual(["in_stock"]);
  });

  it("AC7 🔒 — a unit of an unpublished product is refused as the product is", async () => {
    const { productId, m } = await shirt();
    await prisma.entry.update({ where: { id: productId }, data: { status: "DRAFT" } });
    const cookie = await newCart();
    expectError(await add(cookie, productId, m), 404, "NOT_FOUND");
    expectError(await add(cookie, productId), 404, "NOT_FOUND");
  });
});
