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
 * Behpardakht Mellat, through the real routes (#157): SOAP stubbed at `fetch`,
 * the payer sent through the instance's own form page, the bank posting them
 * back, then verify and settle.
 */
const REF_ID = "AF82041a2Bf6989c7fF9";
const SALE_REF = "155058785697";

const soap = (operation: string, value: string) => ({
  body:
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
    `<ns2:${operation}Response xmlns:ns2="http://interfaces.core.sw.bps.com/">` +
    `<return>${value}</return></ns2:${operation}Response></soap:Body></soap:Envelope>`,
});
const verified = (code = "0") => soap("bpVerifyRequest", code);
const settled = (code = "0") => soap("bpSettleRequest", code);
const op = (body: string) => /<ns:(\w+)>/.exec(body)?.[1];
const field = (body: string, name: string) =>
  new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1];

describe("POST /payments/return/{providerKey} — Behpardakht Mellat, start to return", () => {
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
    await gw.configureGateway("mellat", {
      terminal_id: "4455",
      username: "shop",
      password: "p&ss<word>",
    });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays(soap("bpPayRequest", `0,${REF_ID}`));
    const deposit = await gw.startDeposit(app, "mellat", amount);
    const orderId = deposit.providerRef.split(":")[0]!;
    return { deposit, calls, orderId };
  }

  const back = (orderId: string, extra: Record<string, string> = {}) =>
    gw.returnByPost(app, "mellat", {
      RefId: REF_ID,
      ResCode: "0",
      SaleOrderId: orderId,
      SaleReferenceId: SALE_REF,
      CardHolderPan: "6104****1234",
      ...extra,
    });

  it("asks for a RefId in rials, escaping the credentials, and binds it to the order id", async () => {
    const { deposit, calls, orderId } = await started(250_000);
    const body = calls[0]!.body;
    expect(calls[0]!.url).toBe("https://bpm.shaparak.ir/pgwchannel/services/pgw");
    expect(calls[0]!.headers.soapaction).toBe("");
    expect(op(body)).toBe("bpPayRequest");
    expect(field(body, "amount")).toBe("250000");
    expect(field(body, "terminalId")).toBe("4455");
    // A password holding & and < is escaped, not spliced into the envelope.
    expect(body).toContain("<userPassword>p&amp;ss&lt;word&gt;</userPassword>");
    expect(field(body, "localDate")).toMatch(/^\d{8}$/);
    expect(field(body, "localTime")).toMatch(/^\d{6}$/);
    expect(field(body, "callBackUrl")).toMatch(/\/payments\/return\/mellat$/);
    expect(orderId).toMatch(/^\d+$/);
    expect(deposit.providerRef).toBe(`${orderId}:${REF_ID}`);
    expect(deposit.redirectUrl).toMatch(/\/payments\/redirect\/mellat\?ref=/);
  });

  it("the redirect page posts the RefId to startpay.mellat, and nowhere else", async () => {
    const { deposit } = await started();
    const page = await app.inject({
      method: "GET",
      url: new URL(deposit.redirectUrl).pathname + new URL(deposit.redirectUrl).search,
    });

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('action="https://bpm.shaparak.ir/pgwchannel/startpay.mellat"');
    expect(page.body).toContain(`name="RefId" value="${REF_ID}"`);
    expect(page.headers["content-security-policy"]).toContain(
      "form-action https://bpm.shaparak.ir",
    );
  });

  it("a paid return is verified, then settled, and credits the wallet", async () => {
    const { deposit, orderId } = await started();
    const calls = gw.gatewaySays(verified(), settled());

    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(calls.map((c) => op(c.body))).toEqual(["bpVerifyRequest", "bpSettleRequest"]);
    expect(field(calls[0]!.body, "saleOrderId")).toBe(orderId);
    expect(field(calls[0]!.body, "saleReferenceId")).toBe(SALE_REF);
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", providerChargeId: SALE_REF });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' is told so, asks nobody and leaves the attempt open", async () => {
    const { deposit, orderId } = await started();
    const calls = gw.gatewaySays(verified());

    expect(gw.resultOf(await back(orderId, { ResCode: "17", SaleReferenceId: "" }))).toBe(
      "cancelled",
    );
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 #338: a forged 'not paid' does not replace what a real return left for the re-check", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(gw.resultOf(await back(orderId, { ResCode: "17", SaleReferenceId: "" }))).toBe(
      "cancelled",
    );
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect([row.status, row.returnFields]).toMatchObject([
      "PENDING",
      { ResCode: "0", SaleReferenceId: SALE_REF },
    ]);
  });

  it("🔴 a verify refused with no word on the money leaves the attempt pending, with no settle", async () => {
    const { deposit, orderId } = await started();
    const calls = gw.gatewaySays(verified("415"));

    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(calls).toHaveLength(1);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a settle that times out leaves the attempt pending, and the next return settles it once", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays(verified(), { timeout: true });
    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays(verified("43"), settled());
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(calls.map((c) => op(c.body))).toEqual(["bpVerifyRequest", "bpSettleRequest"]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a verify that times out leaves the attempt pending", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a SOAP fault is a transport failure, never a refusal", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays({
      status: 500,
      body:
        '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>' +
        "<soap:Fault><faultstring>boom</faultstring></soap:Fault></soap:Body></soap:Envelope>",
    });

    expect(gw.resultOf(await back(orderId))).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔒 a settle the bank refuses is reversed, and the attempt failed", async () => {
    const { deposit, orderId } = await started();
    const calls = gw.gatewaySays(verified(), settled("422"), soap("bpReversalRequest", "0"));

    expect(gw.resultOf(await back(orderId))).toBe("failed");
    expect(calls.map((c) => op(c.body))).toEqual([
      "bpVerifyRequest",
      "bpSettleRequest",
      "bpReversalRequest",
    ]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 a return the bank verifies after the attempt was cancelled still credits the payer", async () => {
    // The payer cancelled, then paid in the same bank session: the bank holds
    // the money, so the cancelled attempt is confirmed rather than left closed.
    const { deposit, orderId } = await started();
    const withdrawn = await app.inject({
      method: "POST",
      url: `/me/payments/${deposit.transactionId}/cancel`,
      headers: { cookie: deposit.cookie },
    });
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");

    gw.gatewaySays(verified(), settled());
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit, orderId } = await started();
    gw.gatewaySays(verified(), settled());
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    const calls = gw.gatewaySays(verified("43"), settled("45"));
    expect(gw.resultOf(await back(orderId))).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a return naming another order id names no attempt, and nothing is verified", async () => {
    // Mellat reports no amount: the order id and the RefId the bank issued for
    // OUR amount are the binding, so a cheaper order's id must not pass.
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(), settled());

    expect(gw.resultOf(await back("1700000000000001"))).toBe("cancelled");
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });
});
