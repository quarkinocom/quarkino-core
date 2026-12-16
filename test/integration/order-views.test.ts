import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

// T6.7 — customer order views + guest lookup.

describe("order views (T6.7)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  function order(userId: string | null, email: string) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId,
      email,
      subtotalCents: 120000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 120000,
      netCents: 98361,
      vatCents: 21639,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ title: "Bag", unitPriceCents: 120000 }],
    });
  }

  it("requires auth for /me/orders", async () => {
    expect((await app.inject({ method: "GET", url: "/me/orders" })).statusCode).toBe(401);
  });

  it("lists only the caller's own orders and hides the payment intent", async () => {
    const me = await prisma.user.create({ data: { email: "me@x.com" } });
    const other = await prisma.user.create({ data: { email: "other@x.com" } });
    const mine = await order(me.id, "me@x.com");
    await prisma.order.update({ where: { id: mine.id }, data: { paymentIntentId: "pi_secret" } });
    await order(other.id, "other@x.com");

    const cookie = `access_token=${app.jwt.sign({ userId: me.id })}`;
    const list = await app.inject({ method: "GET", url: "/me/orders", headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().orders).toHaveLength(1);
    expect(list.body).not.toContain("pi_secret"); // no PaymentIntent leak

    const detail = await app.inject({
      method: "GET",
      url: `/me/orders/${mine.id}`,
      headers: { cookie },
    });
    expect(detail.json().order.orderNumber).toBe(mine.orderNumber);
  });

  it("returns 404 for another user's order id (no cross-user read)", async () => {
    const me = await prisma.user.create({ data: { email: "me@x.com" } });
    const other = await prisma.user.create({ data: { email: "other@x.com" } });
    const theirs = await order(other.id, "other@x.com");

    const res = await app.inject({
      method: "GET",
      url: `/me/orders/${theirs.id}`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: me.id })}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it("guest lookup matches on number + email, 404 on a mismatch", async () => {
    const guest = await order(null, "guest@x.com");

    const ok = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: guest.orderNumber, email: "GUEST@x.com" }, // case-insensitive
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().order.orderNumber).toBe(guest.orderNumber);

    const wrong = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: guest.orderNumber, email: "someone@else.com" },
    });
    expect(wrong.statusCode).toBe(404);
  });
});
