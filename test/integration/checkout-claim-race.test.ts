import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #126 — eight simultaneous checkouts of one cart: a loser answered 500.
 *
 * The order is written in an interactive transaction, and `nextOrderNumber` read
 * the order-number prefix from the settings table through the shared pool from
 * INSIDE it. Each concurrent order transaction therefore held one connection
 * while asking for a second: with as many of them as the pool has connections,
 * every one waits for a connection another holds, until Prisma gives the
 * transaction up (`P2028`) and the caller answers 500. The pool is small in the
 * tests (`DATABASE_POOL_MAX`), and whether eight requests overlap enough to empty
 * it depends on their ordering: S4b of `test/endpoint/checkout/create.test.ts`
 * answers 500 on the unfixed code with `DATABASE_POOL_MAX=3`.
 *
 * The test makes the moment exact instead of hoping for it: all but one pool
 * connection is held by a transaction the test owns, so the checkout's order
 * transaction has the last connection and nothing to borrow. A checkout that
 * stays inside its own connection completes; one that asks the pool for another
 * waits until the transaction times out.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { seedShop, setSetting, guestCartWith, ADDRESS } = await import(
  "../endpoint/checkout/_fixtures.js"
);

describe("POST /checkout — #126: concurrent checkouts of one cart never run the pool dry", () => {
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
  });

  const checkout = (cookie: string, ip: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: ip,
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: ADDRESS,
        email: "guest@example.com",
        consentAccepted: true,
      },
    });

  it("🔴 #126: a checkout whose order transaction holds the last free connection still completes", async () => {
    await setSetting("checkout_guest_enabled", true);
    const { cookie, productId } = await guestCartWith(app, "claim-race");

    // Every connection but one is taken by a transaction the test holds open.
    const poolMax = Number(process.env.DATABASE_POOL_MAX ?? 10);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    let allHeld!: () => void;
    const ready = new Promise<void>((resolve) => (allHeld = resolve));
    const holders = Array.from({ length: poolMax - 1 }, () =>
      prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          if (++held === poolMax - 1) allHeld();
          await gate;
        },
        { timeout: 60_000 },
      ),
    );
    await ready;

    try {
      const res = await checkout(cookie, "198.51.100.10");
      expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    } finally {
      release();
      await Promise.all(holders);
    }
    expect(
      await prisma.order.count({ where: { lines: { some: { productEntryId: productId } } } }),
    ).toBe(1);
  }, 30_000);
});
