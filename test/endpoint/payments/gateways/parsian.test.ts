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
 * Parsian (PEC), through the real routes (#157): ASMX SOAP stubbed at
 * `fetch`, the bank posting the payer back, and ConfirmPayment.
 */
const TOKEN = "9007199254740993123"; // beyond Number's exact range, on purpose
const RRN = "735112345678";

const answer = (operation: string, fields: Record<string, string | number>) => ({
  body:
    `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><${operation}Response xmlns="https://pec.Shaparak.ir/NewIPGServices/x">` +
    `<${operation}Result>` +
    Object.entries(fields)
      .map(([k, v]) => `<${k}>${v}</${k}>`)
      .join("") +
    `</${operation}Result></${operation}Response></soap:Body></soap:Envelope>`,
});
const confirmed = (status: number, rrn = RRN) =>
  answer("ConfirmPayment", { Status: status, RRN: rrn, Token: TOKEN });
const field = (body: string, name: string) =>
  new RegExp(`<ns:${name}>([^<]*)</ns:${name}>`).exec(body)?.[1];

describe("POST /payments/return/{providerKey} — Parsian (PEC), start to return", () => {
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
    await gw.configureGateway("parsian", { pin: "PIN&<1>" });
  });

  async function started(amount = 250_000) {
    const calls = gw.gatewaySays(
      answer("SalePaymentRequest", { Token: TOKEN, Message: "ok", Status: 0 }),
    );
    const deposit = await gw.startDeposit(app, "parsian", amount);
    return { deposit, calls };
  }

  const back = (extra: Record<string, string> = {}) =>
    gw.returnByPost(app, "parsian", {
      Token: TOKEN,
      status: "0",
      OrderId: "1",
      RRN,
      Amount: "250000",
      ...extra,
    });

  it("asks for a token in rials, keeps it a string, and sends the payer to NewIPG", async () => {
    const { deposit, calls } = await started(250_000);
    const body = calls[0]!.body;
    expect(calls[0]!.url).toBe("https://pec.shaparak.ir/NewIPGServices/Sale/SaleService.asmx");
    expect(calls[0]!.headers.soapaction).toBe(
      "https://pec.Shaparak.ir/NewIPGServices/Sale/SaleService/SalePaymentRequest",
    );
    expect(body).toContain("<ns:requestData><ns:LoginAccount>PIN&amp;&lt;1&gt;</ns:LoginAccount>");
    expect(field(body, "Amount")).toBe("250000");
    expect(field(body, "OrderId")).toMatch(/^\d+$/);
    expect(deposit.providerRef).toBe(TOKEN);
    expect(deposit.redirectUrl).toBe(`https://pec.shaparak.ir/NewIPG/?Token=${TOKEN}`);
  });

  it("a sale refused for the credentials is the instance's to fix", async () => {
    gw.gatewaySays(answer("SalePaymentRequest", { Token: 0, Message: "bad", Status: -101 }));
    const res = await gw.tryDeposit(app, "parsian", 250_000);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { key: "payment_gateway.gateway_unavailable" } });
  });

  it("a paid return is confirmed with OUR token, and credits the wallet", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(confirmed(0));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls[0]!.url).toBe(
      "https://pec.shaparak.ir/NewIPGServices/Confirm/ConfirmService.asmx",
    );
    expect(field(calls[0]!.body, "Token")).toBe(TOKEN);
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", bankRef: RRN, providerChargeId: TOKEN });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 #338: a return that says 'not paid' closes the attempt only by the gateway's word", async () => {
    const { deposit } = await started();
    // Nobody could be asked: the payer is told what their return says, and nothing is written.
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back({ status: "-138" }))).toBe("cancelled");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    const calls = gw.gatewaySays(confirmed(-1, "0"));
    expect(gw.resultOf(await back({ status: "-138" }))).toBe("cancelled");
    expect(calls.length).toBeGreaterThan(0);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CANCELLED");
  });

  it("🔴 #338: a paid payment is credited whatever a return says of it", async () => {
    const { deposit } = await started();
    gw.gatewaySays(confirmed(0));
    expect(gw.resultOf(await back({ status: "-138" }))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a confirm refused fails the attempt", async () => {
    const { deposit } = await started();
    gw.gatewaySays(confirmed(-1, "0"));

    expect(gw.resultOf(await back())).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("🔴 a confirm that times out leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 a confirmation without its receipt number leaves the attempt pending", async () => {
    const { deposit } = await started();
    gw.gatewaySays(confirmed(0, "0"));

    expect(gw.resultOf(await back())).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔴 'already confirmed' (-1533) after a timed-out confirm is success", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });
    expect(gw.resultOf(await back())).toBe("pending");
    gw.gatewaySays(confirmed(-1533, "0"));

    expect(gw.resultOf(await back())).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return replayed twice credits once", async () => {
    const { deposit } = await started();
    gw.gatewaySays(confirmed(0));
    expect(gw.resultOf(await back())).toBe("paid");
    const calls = gw.gatewaySays(confirmed(-1533));
    expect(gw.resultOf(await back())).toBe("paid");
    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔒 a token the attempt was not given names no attempt, and nothing is confirmed", async () => {
    // ConfirmPayment takes no amount: the token Parsian issued for OUR amount
    // is the binding, so another order's token must not be confirmed here.
    const { deposit } = await started();
    const calls = gw.gatewaySays(confirmed(0));

    expect(gw.resultOf(await back({ Token: "12345" }))).toBe("cancelled");
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });
});
