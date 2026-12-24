import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { makeCustomer, makeOrder } = await import("./_fixtures.js");
const { seedShop, setFeature, makeProduct } = await import("../cart/_fixtures.js");

/**
 * "Buy again" (`POST /me/orders/{id}/reorder`): each line of the order through
 * the add's own checks, the refused ones skipped with the add's key.
 */
describe("POST /me/orders/{id}/reorder — an order's lines into the basket again", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  /** An order of `customer` whose lines are these products, plus one typed in at the desk. */
  async function orderOf(userId: string, email: string, productIds: string[]) {
    const order = await makeOrder({ userId, email, stateKey: "delivered", paid: true });
    const [typed] = await prisma.orderLine.findMany({ where: { orderId: order.id } });
    const { id: _id, ...base } = typed!;
    for (const productEntryId of productIds) {
      await prisma.orderLine.create({
        data: {
          ...base,
          productEntryId,
          productUnitId: null,
          title: productEntryId,
          origin: "catalogue",
        },
      });
    }
    await prisma.orderLine.update({
      where: { id: typed!.id },
      data: { origin: "free", reason: "x" } as never,
    });
    return order;
  }
  const reorder = (cookie: string, id: string) =>
    app.inject({ method: "POST", url: `/me/orders/${id}/reorder`, headers: { cookie } });

  it("S1 200 — 🔴 the one on sale goes in; the sold one and the typed one are skipped with the add's keys", async () => {
    const customer = await makeCustomer(app);
    const scarf = await makeProduct("scarf", 3_000);
    const lamp = await makeProduct("lamp", 9_000, "sold");
    const order = await orderOf(customer.id, customer.email, [scarf.id, lamp.id]);

    const res = await reorder(customer.cookie, order.id);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.added).toEqual([{ productId: scarf.id, productUnitId: null, quantity: 1 }]);
    expect(body.skipped).toEqual(
      expect.arrayContaining([
        { productId: lamp.id, productUnitId: null, reasonKey: "cart.piece_no_longer_available" },
        { productId: null, productUnitId: null, reasonKey: "cart.product_not_found" },
      ]),
    );
    expect(body.skipped).toHaveLength(2);
    expect(body.cart.lines.map((line: { productId: string }) => line.productId)).toEqual([
      scarf.id,
    ]);
    // At today's price, through the same door: the row says so.
    const rows = await prisma.cartLine.findMany();
    expect(rows.map((row) => [row.productEntryId, row.unitPriceCents])).toEqual([
      [scarf.id, 3_000],
    ]);
    // Into the customer's own basket, the one `GET /cart` reads for them; not
    // a guest basket with a cookie of its own.
    const carts = await prisma.cart.findMany({ select: { id: true, userId: true } });
    expect(carts).toEqual([{ id: rows[0]!.cartId, userId: customer.id }]);
    expect(String(res.headers["set-cookie"] ?? "")).not.toMatch(/cart_token/);
    const mine = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { cookie: customer.cookie },
    });
    expect(mine.json().cart.lines.map((line: { productId: string }) => line.productId)).toEqual([
      scarf.id,
    ]);
  });

  it("S5 200 — the gift packaging line is left out silently: neither added nor skipped", async () => {
    const customer = await makeCustomer(app);
    const scarf = await makeProduct("scarf", 3_000);
    const order = await orderOf(customer.id, customer.email, [scarf.id]);
    const [typed] = await prisma.orderLine.findMany({
      where: { orderId: order.id, origin: "free" },
    });
    // The packaging is a line of its own on the order, with no product.
    await prisma.orderLine.update({
      where: { id: typed!.id },
      data: { origin: "gift_packaging", productEntryId: null, title: "Gift box", reference: "box" },
    });

    const res = await reorder(customer.cookie, order.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().added).toEqual([{ productId: scarf.id, productUnitId: null, quantity: 1 }]);
    expect(res.json().skipped).toEqual([]);
  });

  it("S2 200 — a line the basket holds already is skipped, and left as it was", async () => {
    const customer = await makeCustomer(app);
    const scarf = await makeProduct("scarf", 3_000);
    const order = await orderOf(customer.id, customer.email, [scarf.id]);
    expect((await reorder(customer.cookie, order.id)).statusCode).toBe(200);

    const again = await reorder(customer.cookie, order.id);
    expect(again.json().added).toEqual([]);
    expect(again.json().skipped).toContainEqual({
      productId: scarf.id,
      productUnitId: null,
      reasonKey: "cart.piece_already_in_cart",
    });
    expect(await prisma.cartLine.count()).toBe(1);
    expect((await prisma.cartLine.findFirstOrThrow()).quantity).toBe(1);
  });

  it("S3 404 — 🔒 another customer's order: nothing goes in anybody's basket", async () => {
    const owner = await makeCustomer(app);
    const other = await makeCustomer(app);
    const scarf = await makeProduct("scarf", 3_000);
    const order = await orderOf(owner.id, owner.email, [scarf.id]);
    expectError(await reorder(other.cookie, order.id), 404, "NOT_FOUND");
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("S4 401 / 404 — no cookie; the cart feature off", async () => {
    const customer = await makeCustomer(app);
    const order = await orderOf(customer.id, customer.email, []);
    expect(
      (await app.inject({ method: "POST", url: `/me/orders/${order.id}/reorder` })).statusCode,
    ).toBe(401);
    await setFeature("cart", false);
    expectError(await reorder(customer.cookie, order.id), 404, "NOT_FOUND");
  });
});
