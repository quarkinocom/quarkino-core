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
const { resetDatabase } = await import("../../../helpers/db.js");
const gw = await import("../../../helpers/iran-gateways.js");

/**
 * Pasargad (PEP), through the real routes (#157): Dorsa's JWT, the payer back
 * by GET, then inquiry, verify and confirm.
 */
const PAGE = "https://pep.shaparak.ir/dorsa1/payment/x7f3";
const URL_ID = "5f3c1a2b9e";

const signedIn = { body: { resultCode: 0, resultMsg: "Successful", token: "jwt-1" } };
const inquiry = (amount: number, status = 0) => ({
  body: {
    resultCode: 0,
    data: { status, amount, url: URL_ID, referenceNumber: "142536124562", trackId: "123456" },
  },
});
const done = (resultCode = 0) => ({ body: { resultCode, resultMsg: "ok", data: {} } });
const path = (url: string) => new URL(url).pathname;

describe("GET /payments/return/{providerKey} — Pasargad (PEP), start to return", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
    await gw.configureGateway("pasargad", {
      username: "shop",
      password: "secret",
      terminal_number: "1234567",
    });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays(signedIn, {
      body: { resultCode: 0, data: { urlId: URL_ID, url: PAGE } },
    });
    const deposit = await gw.startDeposit(app, "pasargad", amount);
    return { deposit, calls };
  }

  const back = (invoice: string, extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "pasargad", {
      invoiceId: invoice,
      status: "success",
      referenceNumber: "142536124562",
      trackId: "123456",
      ...extra,
    });

  it("signs in, asks for a purchase in rials with a JWT, and sends the payer to its page", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls.map((c) => path(c.url))).toEqual([
      "/dorsa1/token/getToken",
      "/dorsa1/api/payment/purchase",
    ]);
    expect(calls[0]!.json).toEqual({ username: "shop", password: "secret" });
    expect(calls[1]!.headers.authorization).toBe("Bearer jwt-1");
    expect(calls[1]!.json).toMatchObject({
      invoice: deposit.providerRef,
      amount: 250_000,
      serviceCode: "8",
      serviceType: "PURCHASE",
      terminalNumber: 1234567,
    });
    expect(deposit.redirectUrl).toBe(PAGE);
  });

  it("the service address is the terminal's own where one is set", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    await prisma.paymentMethod.update({
      where: { key: "pasargad" },
      data: { settings: { service_url: "https://pep.shaparak.ir/dorsa2/" } },
    });
    const { calls } = await started();
    expect(calls[0]!.url).toBe("https://pep.shaparak.ir/dorsa2/token/getToken");
  });

  it("a sign-in Pasargad refuses is the instance's to fix", async () => {
    gw.gatewaySays({ status: 401, body: { resultCode: 13303, resultMsg: "bad password" } });
    const res = await gw.tryDeposit(app, "pasargad", 250_000);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_unavailable" } });
  });

  it("a paid return is looked up, verified and confirmed, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(signedIn, inquiry(250_000), done(), done());

    expect(gw.resultOf(await back(deposit.providerRef))).toBe("paid");
    expect(calls.map((c) => path(c.url))).toEqual([
      "/dorsa1/token/getToken",
      "/dorsa1/api/payment/payment-inquiry",
      "/dorsa1/api/payment/verify-payment",
      "/dorsa1/api/payment/confirm-transactions",
    ]);
    expect(calls[2]!.json).toEqual({ invoice: deposit.providerRef, urlId: URL_ID });
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", bankRef: "142536124562" });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' closes the attempt only by the gateway's word", async () => {
    const { deposit } = await started();
    // Nobody could be asked: the payer is told what their return says, and nothing is written.
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back(deposit.providerRef, { status: "cancel" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays(signedIn, inquiry(250_000, 13025));
    expect(gw.resultOf(await back(deposit.providerRef, { status: "cancel" }))).toBe("cancelled");
    expect(calls.length).toBeGreaterThan(0);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("a payment Pasargad reports failed is not verified", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(signedIn, inquiry(250_000, 13025));

    expect(gw.resultOf(await back(deposit.providerRef))).toBe("failed");
    expect(calls).toHaveLength(2);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a lookup that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays(signedIn, { timeout: true });

    expect(gw.resultOf(await back(deposit.providerRef))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a confirm that times out is finished by the next return (13029)", async () => {
    const { deposit } = await started();
    gw.gatewaySays(signedIn, inquiry(250_000), done(), { timeout: true });
    expect(gw.resultOf(await back(deposit.providerRef))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    gw.gatewaySays(signedIn, inquiry(250_000, 13034), done(), done(13029));
    expect(gw.resultOf(await back(deposit.providerRef))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(signedIn, inquiry(250_000), done(), done());
    expect(gw.resultOf(await back(deposit.providerRef))).toBe("paid");
    const calls = gw.gatewaySays(signedIn, inquiry(250_000, 13029));
    expect(gw.resultOf(await back(deposit.providerRef))).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 an amount that is not the attempt's is never verified, so the bank gives it back", async () => {
    const { deposit } = await started(250_000);
    const calls = gw.gatewaySays(signedIn, inquiry(2_500), done(), done());

    expect(gw.resultOf(await back(deposit.providerRef))).toBe("failed");
    expect(calls.map((c) => path(c.url))).toEqual([
      "/dorsa1/token/getToken",
      "/dorsa1/api/payment/payment-inquiry",
    ]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });
});
