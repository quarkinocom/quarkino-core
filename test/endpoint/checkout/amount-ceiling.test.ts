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
const { seedShop, setSetting, makeProduct, cartCookie, ADDRESS } = await import("./_fixtures.js");

/**
 * The amount ceiling on the way out of a cart (B2).
 *
 * Every money column of an order is a signed 32-bit integer, 2,147,483,647
 * minor units, and a Rial total gets there. Until now the database was the only
 * thing that said so: the order insert failed with "integer out of range" and
 * the shopper was answered with a 500, the answer given for a defect.
 */
describe("POST /checkout — a total the columns cannot hold", () => {
  let app: FastifyInstance;
  let shop: Awaited<ReturnType<typeof seedShop>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  /** A cart of one-of-one pieces, one per price. */
  async function cartOf(...prices: number[]): Promise<string> {
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    for (const [index, price] of prices.entries()) {
      const product = await makeProduct(`big-${price}-${index}`, price);
      const added = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: product.id },
      });
      expect(added.statusCode, added.body.slice(0, 200)).toBeLessThan(400);
    }
    return cookie;
  }

  const checkout = (cookie: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: "198.51.100.77",
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email: "guest@example.com",
        consentAccepted: true,
      },
    });

  it("refuses, in the cart, the piece that would take the total past the ceiling", async () => {
    const cookie = await cartOf(1_200_000_000);
    const second = await makeProduct("big-second", 1_200_000_000);
    const res = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: second.id },
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    expect(res.json().error.details.fieldKeys.productEntryId).toBe("money.amount_too_large");
    const cart = await app.inject({ method: "GET", url: "/cart", headers: { cookie } });
    expect(cart.json().cart.lines).toHaveLength(1);
  });

  it("refuses a piece priced past the ceiling, whatever else is in the cart", async () => {
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    const huge = await makeProduct("big-huge", 3_000_000_000);
    const res = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: huge.id },
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("money.amount_too_large");
  });

  it("answers a checkout whose total passes the ceiling with a 422, never a 500", async () => {
    // A cart that fits when it is built and grows past the columns afterwards:
    // a piece's price raised while it sat in the cart. The cart's own refusal
    // cannot see it, the checkout's total can.
    const cookie = await cartOf(1_200_000_000);
    const second = await makeProduct("big-late", 1_000_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: second.id },
    });
    await prisma.entry.update({
      where: { id: second.id },
      data: {
        data: { price_cents: 1_200_000_000, availability: "in_stock", reference: "REF-late" },
      },
    });
    const res = await checkout(cookie);
    expectError(res, 422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    expect(await prisma.order.count()).toBe(0);
  });

  it("still takes an order well inside the ceiling", async () => {
    const cookie = await cartOf(1_000_000, 1_000_000);
    const res = await checkout(cookie);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  });
});
