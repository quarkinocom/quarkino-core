import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/** F-517: the customer filter of the order list needs no supervision. */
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
});

const orderFor = (userId: string | null) =>
  createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 10000 }],
  });

describe("GET /admin/orders — F-517: ?ownerId is the customer, open to whoever may list orders", () => {
  it("🔴 an operator without supervision lists one customer's orders, and still cannot name another operator in createdBy", async () => {
    const customer = await prisma.user.create({ data: { email: "c@x.com" } });
    const other = await prisma.user.create({ data: { email: "d@x.com" } });
    const mine = await orderFor(customer.id);
    await orderFor(other.id);
    const support = await asAdminWithCapability(app, ["orders:manage"]);

    const res = await app.inject({
      method: "GET",
      url: `/admin/orders?ownerId=${customer.id}`,
      headers: { cookie: support.cookie },
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(res.json().orders.map((o: { id: string }) => o.id)).toEqual([mine.id]);

    const colleague = await app.inject({
      method: "GET",
      url: `/admin/orders?createdBy=${other.id}`,
      headers: { cookie: support.cookie },
    });
    expectError(colleague, 403);
  });
});

describe("an operator's search for an order's number (#364)", () => {
  it("🔴 finds it typed on a Persian or an Arabic keyboard, in the list and in the panel's search", async () => {
    const order = await orderFor(null);
    await orderFor(null);
    await prisma.featureFlag.updateMany({ where: { key: "checkout" }, data: { enabled: true } });
    const support = await asAdminWithCapability(app, ["orders:manage"]);
    const get = async (url: string) => {
      const res = await app.inject({ method: "GET", url, headers: { cookie: support.cookie } });
      expect([res.statusCode, res.body]).toEqual([200, res.body]);
      return res.json();
    };
    for (const zero of [0x06f0, 0x0660]) {
      const typed = order.orderNumber.replace(/\d/g, (d) => String.fromCharCode(zero + Number(d)));
      const listed = await get(`/admin/orders?q=${encodeURIComponent(` ${typed} `)}`);
      expect(listed.orders.map((o: { id: string }) => o.id)).toEqual([order.id]);
      const found = await get(`/admin/search?q=${encodeURIComponent(typed)}`);
      expect(JSON.stringify(found)).toContain(order.id);
    }
    // Marks a right-to-left text leaves behind are no number, and match nothing.
    expect((await get(`/admin/orders?q=${encodeURIComponent("\u200f")}`)).orders).toEqual([]);
  });
});
