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
 * Zibal, through the real routes (#157): a wallet top-up started with the real
 * provider, the payer back by GET, and Zibal's verify stubbed at `fetch`.
 */
const TRACK = 3714561234;

const verified = (amount: number, result = 100) => ({
  body: { result, amount, status: 1, refNumber: 99887766, message: "success" },
});

describe("GET /payments/return/{providerKey} — Zibal, start to return", () => {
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
    await gw.configureGateway("zibal", { merchant: "merchant-code" });
  });

  async function started(amount = 250_000, trackId = TRACK) {
    const calls = gw.gatewaySays({ body: { result: 100, trackId, message: "success" } });
    const deposit = await gw.startDeposit(app, "zibal", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByGet(app, "zibal", { trackId: String(TRACK), success: "1", status: "2", ...extra });

  it("requests in rials with the merchant code, and sends the payer to /start", async () => {
    const { deposit, calls } = await started(250_000);
    expect(calls[0]!.url).toBe("https://gateway.zibal.ir/v1/request");
    expect(calls[0]!.json).toMatchObject({
      merchant: "merchant-code",
      amount: 250_000,
      orderId: deposit.transactionId,
    });
    expect(deposit.providerRef).toBe(String(TRACK));
    expect(deposit.redirectUrl).toBe(`https://gateway.zibal.ir/start/${TRACK}`);
  });

  it("the sandbox is Zibal's fixed test merchant", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    await prisma.paymentMethod.update({
      where: { key: "zibal" },
      data: { settings: { sandbox: true } },
    });
    const { calls } = await started();
    expect(calls[0]!.json).toMatchObject({ merchant: "zibal" });
  });

  it("a verified payment settles the attempt and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(250_000));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.json).toEqual({ merchant: "merchant-code", trackId: TRACK });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a payer who cancels is recorded as cancelled", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { result: 202, status: 3 } });

    expect(gw.resultOf(await back({ success: "0", status: "3" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("a verify refused for a declined card fails the attempt", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { result: 202, status: 5 } });

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 'already verified' (201) is success, and its amount comes from the inquiry", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays({ body: { result: 201 } }, verified(250_000));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["verify", "inquiry"]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays(verified(250_000, 201));
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a verified amount that is not the attempt's is never credited", async () => {
    const { deposit } = await started(250_000);
    gw.gatewaySays(verified(2_500));

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a track id nobody holds calls nobody", async () => {
    await started();
    const calls = gw.gatewaySays(verified(250_000));
    expect(gw.resultOf(await back({ trackId: "1" }))).toBe("cancelled");
    expect(calls).toEqual([]);
  });
});
