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
 * Vandar, through the real routes (#157): verify reports the amount and
 * answers once, so "already verified" is read from /transaction.
 */
const TOKEN = "vandar-token-1";

const verified = (amount: number | string) => ({
  body: { status: 1, amount: String(amount), transId: 155058785697, message: "ok" },
});

describe("GET /payments/return/{providerKey} — Vandar, start to return", () => {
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
    await gw.configureGateway("vandar", { api_key: "vandar-key" });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: { status: 1, token: TOKEN } });
    const deposit = await gw.startDeposit(app, "vandar", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "vandar", { token: TOKEN, payment_status: "OK", ...extra });

  it("sends in rials with the key in the body, and the payer to /v4/{token}", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls[0]!.url).toBe("https://ipg.vandar.io/api/v4/send");
    expect(calls[0]!.json).toMatchObject({
      api_key: "vandar-key",
      amount: 250_000,
      factorNumber: deposit.transactionId,
    });
    expect(calls[0]!.json!.callback_url).toMatch(/\/payments\/return\/vandar$/);
    expect(deposit.redirectUrl).toBe(`https://ipg.vandar.io/v4/${TOKEN}`);
  });

  it("a send Vandar refuses with 422 is the instance's to fix", async () => {
    gw.gatewaySays({ status: 422, body: { status: 0, errors: ["api_key نامعتبر است"] } });
    const res = await gw.tryDeposit(app, "vandar", 250_000);
    await gw.expectNotSetUp(res);
  });

  it.each([
    "IPG_TRANSACTION_AMOUNT_LIMIT_EXCEEDED",
    "IPG_DAILY_TRANSACTION_COUNT_LIMIT_EXCEEDED",
    "IPG_DAILY_TRANSACTION_AMOUNT_LIMIT_EXCEEDED",
  ])("🔴 a limit, a 422 as well (%s), refuses the payment, not the method", async (code) => {
    gw.gatewaySays({ status: 422, body: { status: 0, code, errors: ["…"] } });
    const res = await gw.tryDeposit(app, "vandar", 250_000);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_refused" } });
    expect(await gw.depositAndAttempt()).toEqual({ deposits: ["FAILED"], attempts: ["FAILED"] });
  });

  it("a verified payment settles the attempt and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified("250000.00"));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.json).toEqual({ api_key: "vandar-key", token: TOKEN });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a status sent as a string is read as the number it is", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "1", amount: "250000.00", transId: 1 } });

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' closes the attempt only by the gateway's word", async () => {
    const { deposit } = await started();
    // Nobody could be asked: the payer is told what their return says, and nothing is written.
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back({ payment_status: "FAILED" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays({ status: 422, body: { status: 0 } }, { body: { code: 4 } });
    expect(gw.resultOf(await back({ payment_status: "FAILED" }))).toBe("cancelled");
    expect(calls.length).toBeGreaterThan(0);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("🔴 #338: a paid payment is credited whatever a return says of it", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back({ payment_status: "FAILED" }))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a verify refused, and a transaction Vandar reports failed, fail the attempt", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ status: 422, body: { status: 0 } }, { body: { code: 4 } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 verify answers once: a second verify reads 'already verified' from /transaction", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(
      { status: 422, body: { status: 0 } },
      { body: { code: 2, amount: "250000.00", transId: 155058785697 } },
    );

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["verify", "transaction"]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays(verified(250_000));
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
    gw.gatewaySays({ body: { status: 1, transId: 1 } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });
});
