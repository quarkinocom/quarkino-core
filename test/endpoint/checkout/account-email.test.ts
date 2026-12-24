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
const { asUser } = await import("../../helpers/actors.js");
const { seedShop, makeProduct, ADDRESS } = await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * The email of a signed-in buyer's order, when the account has none.
 *
 * An account made by phone alone has no email, and checkout read the order's
 * email from the account only: such a buyer could not check out at all (400
 * `checkout.email_required`). The body's `email` now stands in for it, on the
 * order only: the account is never given an email it was not given by its
 * owner. An account that has one keeps it, whatever the body says.
 */
describe("POST /checkout/ — the email of an order placed by an account without one", () => {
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
  });

  let addressCounter = 0;
  const anIp = () => `198.51.100.${++addressCounter}`;
  const payload = (over: Record<string, unknown> = {}) => ({
    shippingMethodId: shop.homeMethodId,
    address: ADDRESS,
    consentAccepted: true,
    ...over,
  });
  const buyerWithCart = async (email: string | null) => {
    const buyer = await asUser(app, { email, phone: "+989120000001" } as never);
    const product = await makeProduct(`item-${addressCounter}`, 50_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: buyer.cookie },
      payload: { productId: product.id },
    });
    return buyer;
  };
  const checkout = (cookie: string, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: anIp(),
      payload: body,
    });

  it("E1 201 — a phone-only account sends an email; the order has it and the account does not", async () => {
    const buyer = await buyerWithCart(null);
    const res = await checkout(buyer.cookie, payload({ email: "Buyer@Example.com" }));
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const id = (res.json() as { order: { id: string } }).order.id;

    expect(await prisma.order.findUniqueOrThrow({ where: { id } })).toMatchObject({
      email: "buyer@example.com",
      userId: buyer.id,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } })).email).toBeNull();
  });

  it("E2 422 — a phone-only account that sends no email is told which field to fill in", async () => {
    const buyer = await buyerWithCart(null);
    const res = await checkout(buyer.cookie, payload());
    const envelope = expectError(res, 422);
    expect(envelope.key).toBe("checkout.account_email_required");
    expect(envelope.details?.fieldKeys).toMatchObject({ email: "checkout.account_email_required" });
    expect(await prisma.order.count()).toBe(0);
  });

  it("E3 201 — an account that has an email keeps it, and a body email beside it is ignored", async () => {
    const buyer = await buyerWithCart("owner@example.com");
    const res = await checkout(buyer.cookie, payload({ email: "someone-else@example.com" }));
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const id = (res.json() as { order: { id: string } }).order.id;
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).email).toBe(
      "owner@example.com",
    );
  });

  it("E4 400 — a guest without an email is answered as before", async () => {
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = String(start.headers["set-cookie"]).split(";")[0]!;
    await prisma.setting.upsert({
      where: { key: "checkout_guest_enabled" },
      update: { value: true as never },
      create: {
        key: "checkout_guest_enabled",
        group: "commerce",
        label: "x",
        type: "BOOLEAN",
        value: true as never,
      },
    });
    const product = await makeProduct("guest-item", 50_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    expect(expectError(await checkout(cookie, payload()), 400).key).toBe("checkout.email_required");
  });
});
