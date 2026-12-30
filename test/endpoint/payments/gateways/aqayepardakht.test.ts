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
 * Aqayepardakht, through the real routes (#157): tomans both ways, and a
 * verify that is GIVEN the amount and compares it (-10 otherwise).
 */
const TRANS = "LZZZ3";

describe("GET /payments/return/{providerKey} — Aqayepardakht, start to return", () => {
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
    await gw.configureGateway("aqayepardakht", { pin: "aqaye-pin" });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: { status: "success", transid: TRANS } });
    const deposit = await gw.startDeposit(app, "aqayepardakht", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "aqayepardakht", {
      transid: TRANS,
      status: "1",
      tracking_number: "123456",
      ...extra,
    });

  it("creates in tomans, asks for a GET return, and sends the payer to /startpay", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls[0]!.url).toBe("https://panel.aqayepardakht.ir/api/v2/create");
    expect(calls[0]!.json).toMatchObject({
      pin: "aqaye-pin",
      amount: 25_000,
      callback_method: "GET",
      invoice_id: deposit.transactionId,
    });
    expect(deposit.redirectUrl).toBe(`https://panel.aqayepardakht.ir/startpay/${TRANS}`);
  });

  it("a rial amount that is no whole toman is refused before any call", async () => {
    const calls = gw.gatewaySays({ body: { status: "success", transid: TRANS } });
    const res = await gw.tryDeposit(app, "aqayepardakht", 12_345);
    expect(res.statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it("the sandbox is the 'sandbox' PIN and the sandbox start page", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    await prisma.paymentMethod.update({
      where: { key: "aqayepardakht" },
      data: { settings: { sandbox: true } },
    });
    const { deposit, calls } = await started();
    expect(calls[0]!.json).toMatchObject({ pin: "sandbox" });
    expect(deposit.redirectUrl).toBe(`https://panel.aqayepardakht.ir/startpay/sandbox/${TRANS}`);
  });

  it("a verified payment is verified with our amount in tomans, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays({ body: { status: "success", code: "1" } });

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.json).toEqual({ pin: "aqaye-pin", amount: 25_000, transid: TRANS });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' closes the attempt only by the gateway's word", async () => {
    const { deposit } = await started();
    // Nobody could be asked: the payer is told what their return says, and nothing is written.
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back({ status: "0" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays({ body: { status: "error", code: "0" } });
    expect(gw.resultOf(await back({ status: "0" }))).toBe("cancelled");
    expect(calls.length).toBeGreaterThan(0);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("🔴 #338: a paid payment is credited whatever a return says of it", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { code: "1" } });
    expect(gw.resultOf(await back({ status: "0" }))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a verify refused for the setup leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "error", code: "-6" } });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 'already verified' (code 2) is success", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "success", code: "2" } });

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "success", code: "1" } });
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays({ body: { status: "success", code: "2" } });
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 an amount Aqayepardakht says is not the payment's (-10) is never credited", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { status: "error", code: "-10" } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a transid nobody holds calls nobody", async () => {
    await started();
    const calls = gw.gatewaySays({ body: { code: "1" } });
    expect(gw.resultOf(await back({ transid: "FORGED" }))).toBe("cancelled");
    expect(calls).toEqual([]);
  });
});
