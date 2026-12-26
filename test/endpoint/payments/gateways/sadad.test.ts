import { createDecipheriv } from "node:crypto";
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
 * Sadad (Bank Melli), through the real routes (#157): REST with TripleDES
 * signatures, the bank posting the payer back, and a verify that reports the
 * amount and the order id.
 */
const KEY = Buffer.from("0123456789abcdefABCDEF!!").toString("base64"); // 24 bytes
const TOKEN = "000000000000000000000000000000000001";

const decrypt = (signed: string) => {
  const decipher = createDecipheriv("des-ede3", Buffer.from(KEY, "base64"), null);
  return Buffer.concat([decipher.update(signed, "base64"), decipher.final()]).toString("utf8");
};
const verified = (amount: number | string, orderId: string, code: number | string = 0) => ({
  body: {
    ResCode: code,
    Amount: String(amount),
    OrderId: Number(orderId),
    RetrivalRefNo: "736541897",
    SystemTraceNo: "123456",
    Description: "ok",
  },
});

describe("POST /payments/return/{providerKey} — Sadad (Bank Melli), start to return", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
    await gw.configureGateway("sadad", {
      merchant_id: "000000140212345",
      terminal_id: "24001234",
      terminal_key: KEY,
    });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: { ResCode: "0", Token: TOKEN, Description: "ok" } });
    const deposit = await gw.startDeposit(app, "sadad", amount);
    const orderId = deposit.providerRef.split(":")[0]!;
    return { deposit, calls, orderId };
  }

  const back = (orderId: string, extra: Record<string, string> = {}) =>
    gw.returnByPost(app, "sadad", { token: TOKEN, OrderId: orderId, ResCode: "0", ...extra });

  it("signs the request with the terminal key, in Tehran's time, and sends the payer to Purchase", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T15:35:09Z")); // 19:05:09 in Tehran
    const { deposit, calls, orderId } = await started(250_000);
    const sent = calls[0]!.json!;

    expect(calls[0]!.url).toBe("https://sadad.shaparak.ir/VPG/api/v0/Request/PaymentRequest");
    expect(sent).toMatchObject({
      MerchantId: "000000140212345",
      TerminalId: "24001234",
      Amount: 250_000,
      OrderId: Number(orderId),
      LocalDateTime: "12/22/2026 7:05:09 pm",
    });
    expect(decrypt(sent.SignData as string)).toBe(`24001234;${orderId};250000`);
    expect(deposit.redirectUrl).toBe(`https://sadad.shaparak.ir/VPG/Purchase?Token=${TOKEN}`);
  });

  it("a key that is not a TripleDES key is the instance's to fix, and nothing is sent", async () => {
    const { prisma } = await import("../../../helpers/db.js");
    const { encryptSecret } = await import("../../../../src/lib/crypto/secret-box.js");
    const method = await prisma.paymentMethod.findUniqueOrThrow({ where: { key: "sadad" } });
    await prisma.paymentMethod.update({
      where: { key: "sadad" },
      data: {
        credentials: {
          ...(method.credentials as Record<string, string>),
          terminal_key: encryptSecret(Buffer.from("short").toString("base64")),
        },
      },
    });
    const calls = gw.gatewaySays({ body: { ResCode: "0", Token: TOKEN } });
    const res = await gw.tryDeposit(app, "sadad", 250_000);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_unavailable" } });
    expect(calls).toEqual([]);
  });

  it("a paid return is verified with the signed token, and credits the wallet", async () => {
    const { deposit, orderId } = await started();
    const calls = gw.gatewaySays(verified(250_000, orderId));

    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(calls[0]!.url).toBe("https://sadad.shaparak.ir/VPG/api/v0/Advice/Verify");
    expect(calls[0]!.json!.Token).toBe(TOKEN);
    expect(decrypt(calls[0]!.json!.SignData as string)).toBe(TOKEN);
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", bankRef: "736541897" });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' closes the attempt only by the gateway's word", async () => {
    const { deposit, orderId } = await started();
    // Nobody could be asked: the payer is told what their return says, and nothing is written.
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back(orderId, { ResCode: "-1" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays({ body: { ResCode: 1105 } });
    expect(gw.resultOf(await back(orderId, { ResCode: "-1" }))).toBe("cancelled");
    expect(calls.length).toBeGreaterThan(0);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("🔴 #338: a paid payment is credited whatever a return says of it", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays(verified(250_000, orderId));
    expect(gw.resultOf(await back(orderId, { ResCode: "-1" }))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a verify refused as final (reversed, 1105) fails the attempt", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays({ body: { ResCode: 1105, Description: "reversed" } });

    expect(gw.resultOf(await back(orderId))).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a refusal that is not known to be final leaves the attempt pending, not failed", async () => {
    // Sadad has no "already verified" code: after a verify that timed out, the
    // next answer may be a refusal for a payment that went through.
    const { deposit, orderId } = await started();
    gw.gatewaySays({ body: { ResCode: -1, Description: "error" } });

    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays(verified(250_000, orderId));
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    const calls = gw.gatewaySays(verified(250_000, orderId));
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a verified amount that is not the attempt's is never credited", async () => {
    const { deposit, orderId } = await started(250_000);
    gw.gatewaySays(verified(2_500, orderId));

    expect(gw.resultOf(await back(orderId))).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a verified payment for another order id is never credited", async () => {
    const { deposit, orderId } = await started(250_000);
    gw.gatewaySays(verified(250_000, "1700000000000001"));

    expect(gw.resultOf(await back(orderId))).toBe("failed");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });
});
