import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../../helpers/db.js");
const { shippingFixture } = await import("../../../fixtures/shipping.js");
const gw = await import("../../../helpers/iran-gateways.js");

/**
 * An ORDER paid through an Iranian gateway (#157), where every other gateway
 * test pays a wallet top-up: checkout, `POST /checkout/{orderId}/pay` with the
 * instance's default gateway set to Saman, the bank posting the payer back to
 * `POST /payments/return/saman`, and the order read back as paid.
 */
const TOKEN = "saman-order-token";

describe("POST /checkout/{orderId}/pay — an order paid through an Iranian gateway", () => {
  let app: FastifyInstance;
  let pickupMethodId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    pickupMethodId = (await shippingFixture()).methods.pickup;
    await gw.configureGateway("saman", { terminal_id: "12345678" });
    await prisma.setting.upsert({
      where: { key: "payments_default_provider" },
      update: { value: "saman" },
      create: {
        key: "payments_default_provider",
        group: "payments",
        label: "Default payment provider",
        type: "TEXT",
        value: "saman",
      },
    });
  });

  /** A signed-in customer's order, and the payment started through the real route. */
  async function orderStarted(priceMinor = 1_200_000) {
    const user = await prisma.user.create({ data: { email: "buyer@example.com" } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Kettle",
        slug: "kettle",
        status: "PUBLISHED",
        data: { price_cents: priceMinor, availability: "in_stock", reference: "R-kettle" },
      },
    });
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    const checkout = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true },
    });
    expect(checkout.statusCode, checkout.body.slice(0, 400)).toBe(201);
    const order = checkout.json().order as { id: string };

    const calls = gw.gatewaySays({ body: { status: 1, token: TOKEN } });
    const pay = await app.inject({
      method: "POST",
      url: `/checkout/${order.id}/pay`,
      headers: { cookie },
    });
    expect(pay.statusCode, pay.body.slice(0, 400)).toBe(200);
    const owed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    return { orderId: order.id, owed: owed.totalCents, calls, pay: pay.json(), cookie };
  }

  const bankPostsBack = (extra: Record<string, string> = {}) =>
    gw.returnByPost(app, "saman", {
      State: "OK",
      Status: "2",
      Token: TOKEN,
      RefNum: "ORDER-REF-1",
      ResNum: "x",
      ...extra,
    });

  const verified = (amount: number) => ({
    body: {
      ResultCode: 0,
      Success: true,
      TransactionDetail: {
        RRN: "14226761817",
        RefNum: "ORDER-REF-1",
        TerminalNumber: 12345678,
        OrginalAmount: amount,
        AffectiveAmount: amount,
      },
    },
  });

  it("the pay route asks Saman for a token for what the order owes, and redirects there", async () => {
    const { calls, pay, owed } = await orderStarted();
    expect(calls[0]!.json).toMatchObject({ action: "token", TerminalId: "12345678", Amount: owed });
    expect(pay).toMatchObject({
      redirectUrl: `https://sep.shaparak.ir/OnlinePG/SendToken?token=${TOKEN}`,
    });
  });

  it("🔴 a start Saman refuses closes its attempt alone: the order is paid by the next one", async () => {
    const { orderId, owed, cookie } = await orderStarted();
    const before = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    gw.gatewaySays({ body: { status: -1, errorCode: "5" } });
    const again = () =>
      app.inject({ method: "POST", url: `/checkout/${orderId}/pay`, headers: { cookie } });
    const refused = await again();
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json()).toMatchObject({ error: { key: "payment_gateway.gateway_refused" } });

    const attempts = () =>
      prisma.paymentTransaction.findMany({
        where: { relatedId: orderId },
        orderBy: { createdAt: "asc" },
      });
    expect((await attempts()).map((row) => row.status)).toEqual(["PENDING", "FAILED"]);
    // The order still names the attempt that is open at the bank, and owes what it owed.
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({
      paymentStatus: "PENDING",
      stateKey: before.stateKey,
      paymentIntentId: TOKEN,
      paymentProviderKey: "saman",
    });

    gw.gatewaySays({ body: { status: 1, token: "saman-second" } });
    expect((await again()).statusCode).toBe(200);
    gw.gatewaySays(verified(owed));
    expect(gw.resultOf(await bankPostsBack({ Token: "saman-second" }))).toBe("paid");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({
      paymentStatus: "PAID",
    });
    expect((await attempts()).map((row) => row.status)).toEqual(["PENDING", "FAILED", "CONFIRMED"]);
  });

  it("a start Saman does not answer leaves its attempt open", async () => {
    const { orderId, cookie } = await orderStarted();
    gw.gatewaySays({ timeout: true });
    const res = await app.inject({
      method: "POST",
      url: `/checkout/${orderId}/pay`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(502);
    const rows = await prisma.paymentTransaction.findMany({ where: { relatedId: orderId } });
    expect(rows.map((row) => row.status)).toEqual(["PENDING", "PENDING"]);
  });

  it("a verified return pays the order, once", async () => {
    const { orderId, owed } = await orderStarted();
    gw.gatewaySays(verified(owed));

    expect(gw.resultOf(await bankPostsBack())).toBe("paid");
    const replay = gw.gatewaySays(verified(owed));
    expect(gw.resultOf(await bankPostsBack())).toBe("paid");
    expect(replay).toEqual([]);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe("PAID");
    const confirmed = await prisma.paymentTransaction.count({
      where: { relatedType: "order", relatedId: orderId, status: "CONFIRMED" },
    });
    expect(confirmed).toBe(1);
  });

  it("🔴 #338: a return that says 'not paid' closes nothing, and the payer pays the same order again", async () => {
    const { orderId, owed, cookie } = await orderStarted();
    gw.gatewaySays(verified(owed));
    expect(
      gw.resultOf(await bankPostsBack({ State: "CanceledByUser", Status: "1", RefNum: "" })),
    ).toBe("cancelled");
    const attempts = () =>
      prisma.paymentTransaction.findMany({
        where: { relatedType: "order", relatedId: orderId },
        orderBy: { createdAt: "asc" },
      });
    expect((await attempts()).map((a) => a.status)).toEqual(["PENDING"]);

    gw.gatewaySays({ body: { status: 1, token: "second-token" } });
    const again = await app.inject({
      method: "POST",
      url: `/checkout/${orderId}/pay`,
      headers: { cookie },
    });
    expect(again.statusCode, again.body.slice(0, 400)).toBe(200);
    expect(again.json()).toMatchObject({
      redirectUrl: "https://sep.shaparak.ir/OnlinePG/SendToken?token=second-token",
    });
    expect((await attempts()).map((a) => [a.providerRef, a.status])).toEqual([
      [TOKEN, "PENDING"],
      ["second-token", "PENDING"],
    ]);
  });

  it("🔒 a verified amount that is not what the order owes leaves it unpaid", async () => {
    const { orderId, owed } = await orderStarted();
    gw.gatewaySays(verified(owed - 10_000), { body: { ResultCode: 0, Success: true } });

    expect(gw.resultOf(await bankPostsBack())).toBe("failed");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).not.toBe("PAID");
  });
});
