import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const { asUser } = await import("../../helpers/actors.js");
const { seedShop, setSetting, guestCartWith, makeProduct, ADDRESS } =
  await import("./_fixtures.js");
const { createRulebook } =
  await import("../../../src/repositories/coupon/coupon-rulebook.repository.js");
const { createCouponsOnRulebook } =
  await import("../../../src/repositories/coupon/coupon.repository.js");
const { publishRulebookForAdmin } =
  await import("../../../src/services/coupon/rulebook-admin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * A second checkout of a basket replaces the buyer's unpaid order from it.
 *
 * A buyer goes back, changes the delivery or the address, and checks out
 * again. The earlier order was holding the basket's pieces, so the new one was
 * refused on the buyer's own piece. Now the earlier one is cancelled as
 * `superseded`, gives back what it held, and the new one is placed. It is
 * refused, with the earlier order's id, when money for that order may still
 * arrive.
 *
 * The race is made with a rendezvous, not a delay: both checkouts are let go
 * only once each has read the earlier order.
 */
describe("POST /checkout/ — a new checkout of a basket supersedes its unpaid order", () => {
  let app: FastifyInstance;
  let shop: Shop;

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
  afterEach(() => vi.restoreAllMocks());

  // `/checkout` allows 20 a minute per address, and the limiter is not reset
  // between tests: each request comes from its own.
  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;

  const payload = (over: Record<string, unknown> = {}) => ({
    shippingMethodId: shop.homeMethodId,
    address: ADDRESS,
    email: "guest@example.com",
    consentAccepted: true,
    ...over,
  });
  const checkout = (cookie: string, body = payload()) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: anIp(),
      payload: body,
    });
  const orderIdOf = (res: { json: () => unknown }) =>
    (res.json() as { order: { id: string } }).order.id;
  const cartOf = async (cookie: string) =>
    prisma.cart.findFirstOrThrow({ where: { token: cookie.split("=")[1]! } });
  /** A refusal with its status and its message key. */
  const refusal = (res: Parameters<typeof expectError>[0], status: number, key: string) =>
    expect(expectError(res, status).key).toBe(key);
  const detailsOf = (res: { json: () => unknown }) =>
    (res.json() as { error: { details?: Record<string, unknown> } }).error.details ?? {};
  /** What was queued to tell somebody, as one string to search. */
  const queued = () =>
    JSON.stringify([
      ...mockQueues.transactionalEmailQueue.add.mock.calls,
      ...mockQueues.notificationDeliveryQueue.add.mock.calls,
    ]);

  it("U1 201 — the earlier order is cancelled as superseded and the new one holds the piece", async () => {
    const { cookie, productId } = await guestCartWith(app, "kettle");
    const first = await checkout(cookie);
    expect(first.statusCode, first.body).toBe(201);
    const earlierId = orderIdOf(first);
    vi.clearAllMocks();

    // The buyer went back and changed the email.
    const second = await checkout(cookie, payload({ email: "other@example.com" }));
    expect(second.statusCode, second.body).toBe(201);
    const newId = orderIdOf(second);
    expect(newId).not.toBe(earlierId);

    const earlier = await prisma.order.findUniqueOrThrow({
      where: { id: earlierId },
      include: { events: { orderBy: { createdAt: "asc" } } },
    });
    expect(earlier).toMatchObject({ stateKey: "cancelled", cancelReason: "superseded" });
    expect(earlier.cancelledAt).toBeInstanceOf(Date);
    // Its timeline says who moved it, why, and which order replaced it.
    expect(earlier.events.find((e) => e.type === "cancelled")?.metadata).toMatchObject({
      actor: "system",
      from: "pending_payment",
      to: "cancelled",
    });
    const replaced = await prisma.order.findUniqueOrThrow({ where: { id: newId } });
    expect(earlier.events.find((e) => e.type === "superseded")?.metadata).toMatchObject({
      supersededBy: newId,
      orderNumber: replaced.orderNumber,
    });
    // Its buyer is told the system replaced it, in a ready reason.
    const looked = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      remoteAddress: anIp(),
      payload: { orderNumber: earlier.orderNumber, email: "guest@example.com" },
    });
    expect(looked.statusCode, looked.body).toBe(200);
    expect(looked.json().order.cancellation).toMatchObject({
      by: "system",
      reasonKey: "superseded",
    });

    // One piece, one hold, the new order's.
    const holds = await prisma.reservation.findMany({ where: { status: "ACTIVE" } });
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ orderId: newId });
    expect(
      await prisma.order.count({
        where: { stateKey: "pending_payment", lines: { some: { productEntryId: productId } } },
      }),
    ).toBe(1);
    // Nobody is told the earlier order was cancelled: the buyer replaced it.
    expect(queued()).not.toContain("order.cancelled");
  });

  it("U2 201 — a signed-in buyer's earlier order gives its coupon use back to the new one", async () => {
    const buyer = await asUser(app);
    const product = await makeProduct("lamp", 100_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: buyer.cookie },
      payload: { productId: product.id },
    });
    // A published code that can be used once, by anybody.
    const rulebook = await createRulebook({
      organizationId: ROOT_ORGANIZATION_ID,
      name: "Once",
      draftRules: [
        { type: "PERCENTAGE", config: { percent: 10 } },
        { type: "USAGE_LIMIT", config: { maxTotal: 1 } },
      ] as never,
    });
    const published = await publishRulebookForAdmin(rulebook.id, ROOT_ORGANIZATION_ID, null);
    const [coupon] = await createCouponsOnRulebook({
      rulebookId: rulebook.id,
      organizationId: ROOT_ORGANIZATION_ID,
      codes: ["ONCE"],
    });
    const cart = await prisma.cart.findFirstOrThrow({ where: { userId: buyer.id } });
    await prisma.cartCoupon.create({
      data: { cartId: cart.id, couponId: coupon!.id, rulebookVersionId: published.version.id },
    });

    const first = await checkout(buyer.cookie, payload({ email: undefined }));
    expect(first.statusCode, first.body).toBe(201);
    const second = await checkout(buyer.cookie, payload({ email: undefined }));
    expect(second.statusCode, second.body).toBe(201);

    // The only use of the code went back with the earlier order and is the new one's.
    const placed = await prisma.order.findUniqueOrThrow({ where: { id: orderIdOf(second) } });
    const earlierPlaced = await prisma.order.findUniqueOrThrow({ where: { id: orderIdOf(first) } });
    expect(earlierPlaced.discountCents).toBe(10_000);
    expect(placed.discountCents).toBe(10_000);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderIdOf(first) } })).toMatchObject(
      { stateKey: "cancelled", cancelReason: "superseded" },
    );
  });

  it("U3 409 — a payment started at a gateway keeps the earlier order, and names it", async () => {
    const { cookie } = await guestCartWith(app, "teapot");
    const first = await checkout(cookie);
    const earlierId = orderIdOf(first);
    // The buyer is at the gateway's page: the attempt is still PENDING.
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "test",
        amountMinor: 120_000,
        currencyCode: "EUR",
        status: "PENDING",
        relatedType: "order",
        relatedId: earlierId,
      },
    });

    const second = await checkout(cookie);
    refusal(second, 409, "checkout.payment_in_flight");
    expect(second.json().error.details).toMatchObject({ orderId: earlierId });

    expect(await prisma.order.findUniqueOrThrow({ where: { id: earlierId } })).toMatchObject({
      stateKey: "pending_payment",
      cancelReason: null,
    });
    expect(await prisma.order.count()).toBe(1);
  });

  it("U4 409 — a receipt waiting for an operator keeps the earlier order too", async () => {
    const { cookie } = await guestCartWith(app, "jug");
    const earlierId = orderIdOf(await checkout(cookie));
    await prisma.paymentTransaction.create({
      data: {
        providerKey: "offline",
        amountMinor: 120_000,
        currencyCode: "EUR",
        status: "CLAIMED",
        relatedType: "order",
        relatedId: earlierId,
      },
    });

    refusal(await checkout(cookie), 409, "checkout.payment_in_flight");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: earlierId } })).toMatchObject({
      stateKey: "pending_payment",
    });
  });

  it("U5 400 — a second checkout refused for its consent leaves the earlier order as it was", async () => {
    const { cookie } = await guestCartWith(app, "cup");
    const earlierId = orderIdOf(await checkout(cookie));

    const refused = await checkout(cookie, payload({ consentAccepted: false }));
    refusal(refused, 400, "checkout.terms_required");

    expect(await prisma.order.findUniqueOrThrow({ where: { id: earlierId } })).toMatchObject({
      stateKey: "pending_payment",
    });
    expect(
      await prisma.reservation.findFirstOrThrow({ where: { status: "ACTIVE" } }),
    ).toMatchObject({ orderId: earlierId });
  });

  it("U6 201 — another basket's order is not this checkout's to supersede", async () => {
    const one = await guestCartWith(app, "bowl");
    const other = await guestCartWith(app, "plate");
    const theirs = orderIdOf(await checkout(other.cookie));

    expect((await checkout(one.cookie)).statusCode).toBe(201);
    expect((await checkout(one.cookie)).statusCode).toBe(201);

    expect(await prisma.order.findUniqueOrThrow({ where: { id: theirs } })).toMatchObject({
      stateKey: "pending_payment",
    });
  });

  it("U7 🔴 two second checkouts at once, met at a rendezvous: one order replaces the first", async () => {
    const { cookie, productId } = await guestCartWith(app, "vase");
    const earlierId = orderIdOf(await checkout(cookie));
    const cart = await cartOf(cookie);

    // Both are let go only once both have read the earlier order as unpaid.
    let arrived = 0;
    let openBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => (openBarrier = resolve));
    const findMany = prisma.order.findMany.bind(prisma.order);
    vi.spyOn(prisma.order, "findMany").mockImplementation((async (args: never) => {
      const rows = await findMany(args);
      const where = (args as { where?: { cartId?: string } } | undefined)?.where;
      if (where?.cartId === cart.id) {
        arrived += 1;
        if (arrived === 2) openBarrier();
        await barrier;
      }
      return rows;
    }) as never);

    const [a, b] = await Promise.all([checkout(cookie), checkout(cookie)]);
    expect(arrived).toBe(2);
    const statuses = [a.statusCode, b.statusCode].sort();
    expect(statuses, `${a.body.slice(0, 200)} | ${b.body.slice(0, 200)}`).toEqual([201, 409]);
    const loser = a.statusCode === 409 ? a : b;
    refusal(loser, 409, "checkout.in_progress");
    // The other request has cancelled the earlier order and not placed its own: no order to name.
    expect(detailsOf(loser)).not.toHaveProperty("orderId");

    expect(await prisma.order.findUniqueOrThrow({ where: { id: earlierId } })).toMatchObject({
      stateKey: "cancelled",
      cancelReason: "superseded",
    });
    expect(
      await prisma.order.count({
        where: { stateKey: "pending_payment", lines: { some: { productEntryId: productId } } },
      }),
    ).toBe(1);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("U8 🔴 two first checkouts at once of a basket that holds no stock: one order (#356)", async () => {
    // A service: nothing is held, so no hold can refuse the second.
    const { cookie, productId } = await guestCartWith(app, "tuning");
    await prisma.entry.update({
      where: { id: productId },
      data: { data: { price_cents: 120_000, availability: "in_stock", product_kind: "SERVICE" } },
    });
    const cart = await cartOf(cookie);

    // The orders table admits reads and no write until both are at their insert.
    let bothWaiting = 0;
    const answers = await prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE "orders" IN SHARE MODE`;
          const both = [checkout(cookie), checkout(cookie)];
          await vi.waitFor(
            async () => {
              const [row] = await tx.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_locks l
              WHERE NOT l.granted AND l.relation = '"orders"'::regclass`;
              bothWaiting = row!.n;
              expect(bothWaiting).toBe(2);
            },
            { timeout: 10_000, interval: 20 },
          );
          return both;
        },
        { timeout: 15_000 },
      )
      .then((both) => Promise.all(both));

    expect(bothWaiting).toBe(2);
    expect(
      answers.map((r) => r.statusCode).sort(),
      answers.map((r) => r.body.slice(0, 200)).join(" | "),
    ).toEqual([201, 409]);
    const loser = answers.find((r) => r.statusCode === 409)!;
    refusal(loser, 409, "checkout.in_progress");
    expect(await prisma.order.count({ where: { cartId: cart.id } })).toBe(1);
    // The order the other request placed: the page goes to it.
    const placed = (
      answers.find((r) => r.statusCode === 201)!.json() as {
        order: { id: string; orderNumber: string };
      }
    ).order;
    expect(detailsOf(loser)).toMatchObject({
      orderId: placed.id,
      orderNumber: placed.orderNumber,
    });
  });

  it("U9 🔒 an order of the basket that is another person's is not named", async () => {
    const { cookie, productId } = await guestCartWith(app, "tuning");
    await prisma.entry.update({
      where: { id: productId },
      data: { data: { price_cents: 120_000, availability: "in_stock", product_kind: "SERVICE" } },
    });
    const cart = await cartOf(cookie);
    // Written after this checkout read the basket's orders, by nobody this request knows.
    const findMany = prisma.order.findMany.bind(prisma.order);
    let foreign: { id: string; orderNumber: string } | null = null;
    vi.spyOn(prisma.order, "findMany").mockImplementation((async (args: never) => {
      const rows = await findMany(args);
      const where = (args as { where?: { cartId?: string } } | undefined)?.where;
      if (where?.cartId === cart.id && !foreign) {
        const other = await guestCartWith(app, "other-tuning");
        await prisma.entry.update({
          where: { id: other.productId },
          data: {
            data: { price_cents: 120_000, availability: "in_stock", product_kind: "SERVICE" },
          },
        });
        const placed = await checkout(other.cookie);
        foreign = await prisma.order.update({
          where: { id: orderIdOf(placed) },
          data: { cartId: cart.id },
        });
      }
      return rows;
    }) as never);

    const res = await checkout(cookie);
    expect(foreign).not.toBeNull();
    refusal(res, 409, "checkout.in_progress");
    expect(res.body).not.toContain(foreign!.id);
    expect(res.body).not.toContain(foreign!.orderNumber);
  });
});
