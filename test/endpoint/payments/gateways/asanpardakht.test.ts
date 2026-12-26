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
 * Asan Pardakht (AP), through the real routes (#157): HTTP statuses as
 * answers, a return that names nothing but our own attempt id, and
 * TranResult, Verify and Settlement.
 */
const REF_ID = "A1B2C3D4E5";
const PAY_GATE = 2001234567;

const result = (amount: number, refID = REF_ID) => ({
  body: {
    cardNumber: "6219****1234",
    rrn: "735112345678",
    refID,
    amount: String(amount),
    payGateTranID: PAY_GATE,
  },
});
const status = (code: number) => ({ status: code, body: "" });
const path = (url: string) => new URL(url).pathname;

describe("POST /payments/return/{providerKey} — Asan Pardakht (AP), start to return", () => {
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
    await gw.configureGateway("asanpardakht", {
      username: "shop",
      password: "secret",
      merchant_configuration_id: "5432",
    });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays({ body: REF_ID });
    const deposit = await gw.startDeposit(app, "asanpardakht", amount);
    return { deposit, calls };
  }

  // AP's return is undocumented: whatever it posts, only our own id is read.
  const back = (attemptId: string) =>
    gw.returnByPost(app, "asanpardakht", { ReturningParams: "opaque" }, { attempt: attemptId });

  it("asks for a RefId with the headers, putting our attempt's id in the return address", async () => {
    const { deposit, calls } = await started(250_000);
    const sent = calls[0]!.json!;
    expect(calls[0]!.url).toBe("https://ipgrest.asanpardakht.ir/v1/Token");
    expect(calls[0]!.headers).toMatchObject({ usr: "shop", pwd: "secret" });
    expect(sent).toMatchObject({
      serviceTypeId: 1,
      merchantConfigurationId: 5432,
      amountInRials: 250_000,
      paymentId: "0",
    });
    expect(sent.localDate).toMatch(/^\d{8} \d{6}$/);
    expect(new URL(sent.callbackURL as string).searchParams.get("attempt")).toBe(
      deposit.transactionId,
    );
    expect(deposit.providerRef).toBe(`${String(sent.localInvoiceId)}:${REF_ID}`);
  });

  it("the redirect page posts the RefId to asan.shaparak.ir", async () => {
    const { deposit } = await started();
    const target = new URL(deposit.redirectUrl);
    const page = await app.inject({ method: "GET", url: target.pathname + target.search });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('action="https://asan.shaparak.ir/"');
    expect(page.body).toContain(`name="RefId" value="${REF_ID}"`);
  });

  it("a Token refused for the credentials (473) is the instance's to fix", async () => {
    gw.gatewaySays(status(473));
    const res = await gw.tryDeposit(app, "asanpardakht", 250_000);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_unavailable" } });
  });

  it("a paid return is read, verified and settled, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(result(250_000), status(200), status(200));

    expect(gw.resultOf(await back(deposit.transactionId))).toBe("paid");
    expect(calls.map((c) => `${c.method} ${path(c.url)}`)).toEqual([
      "GET /v1/TranResult",
      "POST /v1/Verify",
      "POST /v1/Settlement",
    ]);
    expect(calls[1]!.json).toEqual({ merchantConfigurationId: 5432, payGateTranId: PAY_GATE });
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", providerChargeId: String(PAY_GATE) });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a payer who left the bank's page (472) is cancelled, with nothing verified", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(status(472));

    expect(gw.resultOf(await back(deposit.transactionId))).toBe("cancelled");
    expect(calls).toHaveLength(1);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("a verify refused fails the attempt, with no settlement", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(result(250_000), status(471));

    expect(gw.resultOf(await back(deposit.transactionId))).toBe("failed");
    expect(calls).toHaveLength(2);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a verify that times out leaves the attempt pending; the next one passes 'verified before'", async () => {
    const { deposit } = await started();
    gw.gatewaySays(result(250_000), { timeout: true });
    expect(gw.resultOf(await back(deposit.transactionId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    gw.gatewaySays(result(250_000), status(475), status(474));
    expect(gw.resultOf(await back(deposit.transactionId))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 an answer of 5xx ('outcome unknown') leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays(status(500));

    expect(gw.resultOf(await back(deposit.transactionId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(result(250_000), status(200), status(200));
    expect(gw.resultOf(await back(deposit.transactionId))).toBe("paid");
    const calls = gw.gatewaySays(result(250_000), status(475), status(474));
    expect(gw.resultOf(await back(deposit.transactionId))).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 an amount that is not the attempt's is never verified, so AP gives it back", async () => {
    const { deposit } = await started(250_000);
    const calls = gw.gatewaySays(result(2_500), status(200), status(200));

    expect(gw.resultOf(await back(deposit.transactionId))).toBe("failed");
    expect(calls).toHaveLength(1);
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a return naming an attempt of another provider names nothing", async () => {
    await started();
    const { prisma } = await import("../../../helpers/db.js");
    const other = await prisma.paymentTransaction.create({
      data: {
        providerKey: "zibal",
        providerRef: "999",
        amountMinor: 250_000,
        currencyCode: "IRR",
        relatedType: "wallet_deposit",
        idempotencyKey: "other-provider",
      },
    });
    const calls = gw.gatewaySays(result(250_000), status(200), status(200));

    expect(gw.resultOf(await back(other.id))).toBe("cancelled");
    expect(calls).toEqual([]);
  });
});
