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
 * PayPing, through the real routes (#157): the amount in TOMANS, the payer
 * posted back with a JSON `data` field, and PayPing stubbed at `fetch`.
 */
const CODE = "PC-7a1b";

const callback = (paymentRefId: string | null, status = "1", code = CODE) => ({
  status,
  errorCode: "",
  data: JSON.stringify({
    // PascalCase, as PayPing's own example has it: read case-blind.
    PaymentCode: code,
    ClientRefId: "ignored",
    ...(paymentRefId ? { PaymentRefId: Number(paymentRefId) } : {}),
  }),
});

describe("POST /payments/return/{providerKey} — PayPing, start to return", () => {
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
    await gw.configureGateway("payping", { token: "personal-access-token" });
  });

  async function started(amountRials = 125_000) {
    const calls = gw.gatewaySays({ body: { paymentCode: CODE, url: "ignored" } });
    const deposit = await gw.startDeposit(app, "payping", amountRials);
    return { deposit, calls };
  }

  it("asks in TOMANS, with the bearer token, reversible", async () => {
    const { deposit, calls } = await started(125_000);
    expect(calls[0]!.url).toBe("https://api.payping.ir/v3/pay");
    expect(calls[0]!.headers["authorization"]).toBe("Bearer personal-access-token");
    expect(calls[0]!.json).toMatchObject({
      amount: 12_500,
      clientRefId: deposit.transactionId,
      isReversible: true,
    });
    expect(deposit.redirectUrl).toBe(`https://api.payping.ir/v3/pay/start/${CODE}`);
  });

  it("🔴 refuses a rial amount that is not a whole number of tomans, before calling", async () => {
    const calls = gw.gatewaySays({ body: { paymentCode: CODE } });
    const { asUser } = await import("../../../helpers/actors.js");
    const { provisionAccount } = await import("../../../../src/services/auth/account-points.js");
    const { prisma } = await import("../../../helpers/db.js");
    const user = await asUser(app);
    await provisionAccount({ userId: user.id });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
    const res = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: user.cookie },
      payload: { amountMinor: 12_345, methodKey: "payping" },
    });
    expect(res.statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it("a verified payment is verified with OUR code and amount, and credits once", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays({ body: { amount: 12_500, paymentRefId: 555 } });

    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("paid");
    expect(calls[0]!.json).toEqual({ paymentRefId: 555, paymentCode: CODE, amount: 12_500 });
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
  });

  it("🔴 #338: a return that says 'not paid' is told so, asks nobody and leaves the attempt open", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays({ body: {} });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback(null, "0")))).toBe(
      "cancelled",
    );
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a verify refused with no word on the money leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ status: 400, body: { metaData: { code: 133 } } });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a verify still processing (202) or timing out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ status: 202, body: {} });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("pending");
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 409 'already verified' is success; a replay after that credits nothing more", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ status: 409, body: { metaData: { code: 110 } } });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("paid");
    const calls = gw.gatewaySays({ status: 409, body: { metaData: { code: 110 } } });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
  });

  it("🔒 an amount mismatch is never credited, and a mismatched verify is reversed", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays({ body: { amount: 100 } }, { body: { amount: 100 } });
    expect(gw.resultOf(await gw.returnByPost(app, "payping", callback("555")))).toBe("failed");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["verify", "reverse"]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);

    gw.gatewaySays({ status: 400, body: { metaData: { code: 137 } } });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });
});
