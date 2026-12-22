import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectValidationError } = await import("../../helpers/contract.js");
const { seedShop, guestCartWith, makeProduct } = await import("../checkout/_fixtures.js");

interface Quote {
  offers: { methodId: string; amountMinor: number }[];
  pickup: { methodId: string; amountMinor: number }[];
}

/**
 * GET /cart/shipping-quote — F-494: what shipping this basket costs at a destination.
 *
 * `GET /shipping/offers` answers a destination alone, with no lines and no sum, so a rule that prices
 * the basket (per item, by weight, by value) could not be seen before the order existed. This asks the
 * same question checkout asks, with the cart's own lines.
 */
describe("GET /cart/shipping-quote — F-494: the basket's own shipping price", () => {
  let app: FastifyInstance;
  let expressId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const shop = await seedShop();
    expressId = shop.homeMethodId;
    // The express courier charges 5.00 per piece, whatever the zone's flat rate says.
    await prisma.shippingMethod.update({
      where: { id: expressId },
      data: { rules: [{ type: "per_item", config: { amountMinor: 500 } }] },
    });
  });

  const quote = (cookie: string | undefined, query: string) =>
    app.inject({
      method: "GET",
      url: `/cart/shipping-quote${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
  const price = (body: Quote) => body.offers.find((o) => o.methodId === expressId)?.amountMinor;

  it("🔴 S1 200 — the price follows the basket: one piece, then two", async () => {
    const { cookie } = await guestCartWith(app, "bag-a", 10_000);
    const one = await quote(cookie, "?country=IT");
    expect(one.statusCode, one.body.slice(0, 300)).toBe(200);
    expect(price(one.json())).toBe(500);

    const second = await makeProduct("bag-b", 10_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: second.id },
    });
    expect(price((await quote(cookie, "?country=IT")).json())).toBe(1000);
  });

  it("S2 — never cached, and an empty basket is priced as an empty basket", async () => {
    const res = await quote(undefined, "?country=IT");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(price(res.json())).toBe(0);
  });

  it("S3 400 — a destination the schema refuses", async () => {
    expectValidationError(await quote(undefined, "?country=ITA"), "country");
    expect((await quote(undefined, "")).statusCode).toBe(400);
  });
});
