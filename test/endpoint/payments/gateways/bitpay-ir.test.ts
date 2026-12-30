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
 * BitPay (bitpay.ir), through the real routes (#157): form-encoded bodies, a
 * bare number for the payment id, and a verify that reports the amount.
 */
const ID_GET = 778899;
const TRANS = "55443322";

const form = (body: string) => Object.fromEntries(new URLSearchParams(body));
const verified = (amount: number, status = 1) => ({ body: { status, amount, factorId: null } });

describe("GET /payments/return/{providerKey} — BitPay (bitpay.ir), start to return", () => {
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
    await gw.configureGateway("bitpay_ir", { api_key: "bitpay-key" });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: String(ID_GET) });
    const deposit = await gw.startDeposit(app, "bitpay_ir", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "bitpay_ir", { id_get: String(ID_GET), trans_id: TRANS, ...extra });

  it("sends a form in rials, reads the bare id, and sends the payer to its page", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls[0]!.url).toBe("https://bitpay.ir/payment/gateway-send");
    expect(calls[0]!.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(form(calls[0]!.body)).toMatchObject({ api: "bitpay-key", amount: "250000" });
    expect(deposit.providerRef).toBe(String(ID_GET));
    expect(deposit.redirectUrl).toBe(`https://bitpay.ir/payment/gateway-${ID_GET}-get`);
  });

  it.each(["-1", "-4"])(
    "a send refused for the key or the gateway (%s) is the instance's to fix",
    async (body) => {
      gw.gatewaySays({ body });
      await gw.expectNotSetUp(await gw.tryDeposit(app, "bitpay_ir", 250_000));
    },
  );

  it.each(["-2", "-3", "-5"])(
    "🔴 any other negative answer (%s: -2 is the amount) refuses the payment, not the method",
    async (body) => {
      gw.gatewaySays({ body });
      const res = await gw.tryDeposit(app, "bitpay_ir", 250_000);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_refused" } });
      expect(await gw.depositAndAttempt()).toEqual({ deposits: ["FAILED"], attempts: ["FAILED"] });
    },
  );

  it("the sandbox is the payment-test paths", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    await prisma.paymentMethod.update({
      where: { key: "bitpay_ir" },
      data: { settings: { sandbox: true } },
    });
    const { deposit, calls } = await started();
    expect(calls[0]!.url).toBe("https://bitpay.ir/payment-test/gateway-send");
    expect(deposit.redirectUrl).toBe(`https://bitpay.ir/payment-test/gateway-${ID_GET}-get`);
  });

  it("a verified payment settles the attempt and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(250_000));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.url).toBe("https://bitpay.ir/payment/gateway-result-second");
    expect(form(calls[0]!.body)).toEqual({
      api: "bitpay-key",
      trans_id: TRANS,
      id_get: String(ID_GET),
      json: "1",
    });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' is told so, asks nobody and leaves the attempt open", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(250_000));

    expect(gw.resultOf(await back({ trans_id: "" }))).toBe("cancelled");
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("a verify refused fails the attempt", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: -4 } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a status sent as a string is read as the number it is", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "1", amount: "250000" } });

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 'already verified' (11) is success", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000, 11));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays(verified(250_000, 11));
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a verified amount that is not the attempt's is never credited", async () => {
    const { deposit } = await started(250_000);
    gw.gatewaySays(verified(2_500));

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 a verify that reports no amount leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: 1 } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });
});
