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
 * NextPay, through the real routes (#157): form-encoded, `currency=IRR` so
 * rials both ways, a return that carries no status, and a verify given the
 * amount. Built from archived documentation: see the provider's note.
 */
const TRANS = "f7c07568-c6d1-4bee-87b1-4a9e5ed2e4c1";

const form = (body: string) => Object.fromEntries(new URLSearchParams(body));
const verified = (amount: number) => ({
  body: { code: 0, amount, order_id: "x", card_holder: "6037****1234", Shaparak_Ref_Id: 98765 },
});

describe("GET /payments/return/{providerKey} — NextPay, start to return", () => {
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
    await gw.configureGateway("nextpay", { api_key: "nextpay-key" });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: { code: -1, trans_id: TRANS } });
    const deposit = await gw.startDeposit(app, "nextpay", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "nextpay", { trans_id: TRANS, order_id: "x", amount: "250000", ...extra });

  it("asks for a token in rials, and sends the payer to the payment page", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls[0]!.url).toBe("https://nextpay.org/nx/gateway/token");
    expect(form(calls[0]!.body)).toMatchObject({
      api_key: "nextpay-key",
      order_id: deposit.transactionId,
      amount: "250000",
      currency: "IRR",
    });
    expect(deposit.redirectUrl).toBe(`https://nextpay.org/nx/gateway/payment/${TRANS}`);
  });

  it("a verified payment is verified with our amount, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(250_000));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(form(calls[0]!.body)).toEqual({
      api_key: "nextpay-key",
      trans_id: TRANS,
      amount: "250000",
      currency: "IRR",
    });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a code sent as a string is read as the number it is", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: "0", amount: "250000", Shaparak_Ref_Id: "98765" } });

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a payer who cancels is told so by verify (the return carries no status)", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: -4 } });

    expect(gw.resultOf(await back())).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("a payment the bank rejected (-2) is not credited", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: -2 } });

    expect(gw.resultOf(await back())).toBe("cancelled");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 a verify refused for the configuration leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: -33 } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 an undocumented repeat code leaves the attempt pending, not guessed", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: -25 } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays({ body: { code: -25 } });
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 an amount NextPay says is not the payment's (-24) is never credited", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: -24 } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a reported amount that is not the attempt's is never credited", async () => {
    const { deposit } = await started(250_000);
    gw.gatewaySays(verified(2_500));

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });
});
