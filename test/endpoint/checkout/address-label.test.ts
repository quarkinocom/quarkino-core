import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser, giveSystemRole } = await import("../../helpers/actors.js");
const { seedShop, makeProduct, ADDRESS } = await import("./_fixtures.js");

/**
 * The buyer's own name for the address ("Home"), kept with the order's address
 * and read back by the buyer. An operator's reads are closed to it, and so is a
 * release that does not know the key: it is dropped, never a refusal.
 */
describe("POST /checkout/ — the label of the delivery address", () => {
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

  it("L1 🔴 the buyer reads it on the order; an operator does not, and their repeat of the address changes nothing", async () => {
    const buyer = await asUser(app);
    const product = await makeProduct("lamp", 10_000);
    const headers = { cookie: buyer.cookie };
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers,
      payload: { productId: product.id },
    });
    const placed = await app.inject({
      method: "POST",
      url: "/checkout",
      headers,
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: { ...ADDRESS, label: "Grandma's" },
        email: "buyer@example.com",
        consentAccepted: true,
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    const { id } = (placed.json() as { order: { id: string } }).order;

    const own = await app.inject({ method: "GET", url: `/me/orders/${id}`, headers });
    expect(own.json().order.shipTo).toMatchObject({ ...ADDRESS, label: "Grandma's" });

    const operator = await prisma.user.create({
      data: { email: "desk@example.test", role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "super_admin");
    const desk = { cookie: `access_token=${app.jwt.sign({ userId: operator.id })}` };
    const read = await app.inject({ method: "GET", url: `/admin/orders/${id}`, headers: desk });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json().order.shipTo).toMatchObject(ADDRESS);
    expect(read.body).not.toContain("Grandma's");

    vi.clearAllMocks();
    const put = async (address: Record<string, unknown>) => {
      const { version } = await prisma.order.findUniqueOrThrow({ where: { id } });
      const res = await app.inject({
        method: "PUT",
        url: `/admin/orders/${id}/address`,
        headers: { ...desk, "if-match": String(version) },
        payload: { address },
      });
      expect(res.statusCode, res.body).toBe(200);
      return (await prisma.order.findUniqueOrThrow({ where: { id } })).shipTo;
    };
    expect(await put(ADDRESS)).toMatchObject({ label: "Grandma's" });
    expect(mockQueues.transactionalEmailQueue.add).not.toHaveBeenCalled();
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();

    // Another address is not the one the buyer named.
    expect(await put({ ...ADDRESS, address1: "Via Milano 2" })).not.toHaveProperty("label");
  });
});
