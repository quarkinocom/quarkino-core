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
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/** F-516: the order page's read says which moves its reader may make and names the customer's payment. */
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

const makeOrder = () =>
  createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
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

const read = (cookie: string, id: string) =>
  app.inject({ method: "GET", url: `/admin/orders/${id}`, headers: { cookie } });

describe("GET /admin/orders/{id} — F-516: the moves the caller may make, and the customer's payment", () => {
  it("🔴 lists the moves this operator may make now, and fewer for one who may not cancel", async () => {
    const order = await makeOrder();
    const full = await asAdminWithCapability(app, ["orders:manage"]);
    const author = await asAdminWithCapability(app, ["orders:author"]);

    const mine = (await read(full.cookie, order.id)).json();
    expect(mine.availableMoves.map((m: { status: string }) => m.status)).toEqual(["cancelled"]);
    expect(mine.availableMoves[0]).toMatchObject({ key: "cancel_unpaid" });
    expect((await read(author.cookie, order.id)).json().availableMoves).toEqual([]);
  });

  it("🔴 names the customer's payment: the paid attempt, else the latest, else null", async () => {
    const order = await makeOrder();
    const admin = await asAdminWithCapability(app, ["orders:manage"]);
    expect((await read(admin.cookie, order.id)).json().payment).toBeNull();

    const failed = await prisma.paymentTransaction.create({
      data: {
        providerKey: "stripe",
        amountMinor: 10000,
        currencyCode: "EUR",
        status: "FAILED",
        relatedType: "order",
        relatedId: order.id,
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    expect((await read(admin.cookie, order.id)).json().payment).toMatchObject({
      id: failed.id,
      status: "FAILED",
    });
    const paid = await prisma.paymentTransaction.create({
      data: {
        providerKey: "stripe",
        amountMinor: 10000,
        currencyCode: "EUR",
        status: "CONFIRMED",
        relatedType: "order",
        relatedId: order.id,
        trackingCode: "PAY-2027-000001",
        createdAt: new Date(Date.now() - 120_000),
      },
    });
    expect((await read(admin.cookie, order.id)).json().payment).toEqual({
      id: paid.id,
      trackingCode: "PAY-2027-000001",
      status: "CONFIRMED",
      providerKey: "stripe",
      methodKey: null,
    });
  });

  it("a closed order lists no moves", async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { closedAt: new Date() } });
    const admin = await asAdminWithCapability(app, ["orders:manage"]);
    expect((await read(admin.cookie, order.id)).json().availableMoves).toEqual([]);
  });
});
