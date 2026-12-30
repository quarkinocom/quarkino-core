import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { GatewayReply } from "../helpers/iran-gateways.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const gw = await import("../helpers/iran-gateways.js");
const { recheckPendingPayments, RECHECK_REASON, RECHECK_UNRESOLVED_FLAG } =
  await import("../../src/services/payments/payment-recheck.service.js");

/**
 * The scheduled re-check of pending gateway payments (#174), against the real
 * database and the Redis double, with every bank stubbed at `fetch`. The job
 * is called with the time it runs at, so the window is a date and not a timer.
 */
const MIN = 60_000;
const later = (minutes: number) => new Date(Date.now() + minutes * MIN);

/** A bank that answers by the address it is asked at; every call is recorded. */
function banksSay(answer: (url: string, body: string) => GatewayReply | Promise<GatewayReply>) {
  const calls: { url: string; body: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body?: string }) => {
      const body = init.body ?? "";
      calls.push({ url, body });
      const reply = await answer(url, body);
      if (reply.timeout) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {});
      return new Response(text, { status: reply.status ?? 200 });
    }),
  );
  return calls;
}

// Mellat: SOAP, and a sale reference that only the return names.
const REF_ID = "AF82041a2Bf6989c7fF9";
const SALE_REF = "155058785697";
const soap = (operation: string, value: string) => ({
  body:
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
    `<ns2:${operation}Response xmlns:ns2="http://interfaces.core.sw.bps.com/">` +
    `<return>${value}</return></ns2:${operation}Response></soap:Body></soap:Envelope>`,
});
const mellatOp = (body: string) => /<ns:(\w+)>/.exec(body)?.[1];

// Zibal: verify by the track id alone.
const zibalPaid = (amount: number) => ({
  body: { result: 100, amount, status: 1, refNumber: 99887766, message: "success" },
});
const zibalNotPaid = { body: { result: 202, message: "not paid" } };

describe("the scheduled re-check of pending gateway payments (#174)", () => {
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
    await gw.configureGateway("mellat", { terminal_id: "4455", username: "shop", password: "pw" });
    await gw.configureGateway("zibal", { merchant: "merchant-code" });
    await gw.configureGateway("vandar", { api_key: "vandar-key" });
    await gw.configureGateway("asanpardakht", {
      username: "shop",
      password: "secret",
      merchant_configuration_id: "5432",
    });
  });

  async function mellatTimedOut(amount = 250_000) {
    gw.gatewaySays(soap("bpPayRequest", `0,${REF_ID}`));
    const deposit = await gw.startDeposit(app, "mellat", amount);
    const orderId = deposit.providerRef.split(":")[0]!;
    // The payer comes back, and the bank does not answer the verify.
    gw.gatewaySays({ timeout: true });
    const res = await gw.returnByPost(app, "mellat", {
      RefId: REF_ID,
      ResCode: "0",
      SaleOrderId: orderId,
      SaleReferenceId: SALE_REF,
      CardHolderPan: "6104****1234",
    });
    expect(gw.resultOf(res)).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    return { deposit, orderId };
  }

  async function zibalStarted(amount = 250_000, trackId = 3714561234) {
    gw.gatewaySays({ body: { result: 100, trackId, message: "success" } });
    return gw.startDeposit(app, "zibal", amount);
  }

  it("a payment the bank took is confirmed by the job, from what the return named", async () => {
    const { deposit } = await mellatTimedOut();
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    // Only what verify needs was kept, never the card.
    expect(row.returnFields).toMatchObject({ SaleReferenceId: SALE_REF, RefId: REF_ID });
    expect(JSON.stringify(row.returnFields)).not.toContain("6104");

    const calls = banksSay((_url, body) =>
      mellatOp(body) === "bpVerifyRequest"
        ? soap("bpVerifyRequest", "0")
        : soap("bpSettleRequest", "0"),
    );
    const report = await recheckPendingPayments(later(5));

    expect(report).toMatchObject({ asked: 1, confirmed: 1 });
    expect(calls.map((c) => mellatOp(c.body))).toEqual(["bpVerifyRequest", "bpSettleRequest"]);
    expect(calls[0]!.body).toContain(`<saleReferenceId>${SALE_REF}</saleReferenceId>`);
    const settled = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(settled).toMatchObject({ status: "CONFIRMED", bankRef: SALE_REF });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);

    // The next tick has nothing left to ask.
    const again = banksSay(() => soap("bpVerifyRequest", "43"));
    expect(await recheckPendingPayments(later(8))).toMatchObject({ asked: 0 });
    expect(again).toEqual([]);
  });

  it("a payment found by our reference alone is confirmed, with no return at all", async () => {
    const deposit = await zibalStarted();
    banksSay(() => zibalPaid(250_000));

    expect(await recheckPendingPayments(later(5))).toMatchObject({ confirmed: 1 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("🔴 a return arriving while the job asks confirms once, and credits once", async () => {
    const deposit = await zibalStarted();
    // A rendezvous: neither verify is answered until both have been asked.
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => (release = resolve));
    const calls = banksSay(async () => {
      arrived += 1;
      if (arrived === 2) release();
      await both;
      return zibalPaid(250_000);
    });

    const [report, returned] = await Promise.all([
      recheckPendingPayments(later(5)),
      gw.returnByGet(app, "zibal", { trackId: "3714561234", success: "1", status: "2" }),
    ]);

    expect(calls).toHaveLength(2);
    expect(gw.resultOf(returned)).toBe("paid");
    expect(report.asked).toBe(1);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
    const credits = await prisma.walletLedgerEntry.count({ where: { walletId: deposit.walletId } });
    expect(credits).toBe(1);
  });

  it("not paid yet, inside the window, is left waiting", async () => {
    const deposit = await zibalStarted();
    banksSay(() => zibalNotPaid);

    expect(await recheckPendingPayments(later(10))).toMatchObject({ asked: 1, waiting: 1 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("🔒 an amount that is not the attempt's is failed by the job, never credited", async () => {
    const deposit = await zibalStarted(250_000);
    banksSay(() => zibalPaid(2_500));

    expect(await recheckPendingPayments(later(5))).toMatchObject({ failed: 1, confirmed: 0 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("the window ending without a payment fails the attempt, with a reason a person can read", async () => {
    const deposit = await zibalStarted();
    banksSay(() => zibalNotPaid);

    expect(await recheckPendingPayments(later(31))).toMatchObject({ failed: 1 });
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ status: "FAILED", reason: RECHECK_REASON.windowEnded });
    expect(row.opsFlag).toBeNull();

    // The payer reads it in their own language, never as a key.
    const mine = await app.inject({
      method: "GET",
      url: `/me/payments/${row.id}`,
      headers: { cookie: deposit.cookie, "accept-language": "fa" },
    });
    const shown = (mine.json() as { payment: { rejectionReason: string } }).payment.rejectionReason;
    expect(shown).not.toContain("payment.recheck");
    expect(shown).toMatch(/[\u0600-\u06FF]/);
  });

  it("the window ending with the bank never answering fails it and tells an operator", async () => {
    const deposit = await zibalStarted();
    banksSay(() => ({ timeout: true }));

    expect(await recheckPendingPayments(later(31))).toMatchObject({ failed: 1 });
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({
      status: "FAILED",
      reason: RECHECK_REASON.unresolved,
      opsFlag: RECHECK_UNRESOLVED_FLAG,
    });
  });

  describe("an attempt the bank never answered for, at the desk", () => {
    const press = async (action: "confirm" | "reject", id: string, cookie: string) =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${id}/${action}`,
        headers: { cookie },
        payload: action === "reject" ? { reason: "Not in the bank's panel" } : undefined,
      } as never);
    const attempt = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
    async function closedUnanswered() {
      const deposit = await zibalStarted();
      banksSay(() => ({ timeout: true }));
      await recheckPendingPayments(later(31));
      expect((await attempt(deposit.transactionId)).opsFlag).toBe(RECHECK_UNRESOLVED_FLAG);
      return { deposit, cookie: (await asAdmin(app)).cookie };
    }

    it("🔴 confirming asks the bank again, and its answer pays it once", async () => {
      const { deposit, cookie } = await closedUnanswered();
      banksSay(() => zibalPaid(250_000));
      const res = await press("confirm", deposit.transactionId, cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ transaction: { status: "CONFIRMED" } });
      expect(await attempt(deposit.transactionId)).toMatchObject({
        status: "CONFIRMED",
        opsFlag: null,
      });
      expect(
        await prisma.auditLog.count({
          where: { action: "payment_transaction.confirmed", targetId: deposit.transactionId },
        }),
      ).toBe(1);
      expect((await press("confirm", deposit.transactionId, cookie)).statusCode).toBe(200);
      expect(await prisma.walletLedgerEntry.count()).toBe(1);
    });

    it("🔒 the operator's word pays nothing: still silent is a 502, and it stays in the queue", async () => {
      const { deposit, cookie } = await closedUnanswered();
      const res = await press("confirm", deposit.transactionId, cookie);
      expect(res.statusCode, res.body).toBe(502);
      expect(res.json().error.key).toBe("payment_gateway.gateway_unavailable");
      expect(await attempt(deposit.transactionId)).toMatchObject({
        status: "FAILED",
        opsFlag: RECHECK_UNRESOLVED_FLAG,
      });
    });

    it("🔴 a bank that says no is the answer it was waiting for: 409, and it leaves the queue", async () => {
      const { deposit, cookie } = await closedUnanswered();
      banksSay(() => zibalNotPaid);
      const res = await press("confirm", deposit.transactionId, cookie);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().error.key).toBe("payment.gateway_not_confirmed");
      expect(await attempt(deposit.transactionId)).toMatchObject({
        status: "FAILED",
        opsFlag: null,
      });
      expect((await press("confirm", deposit.transactionId, cookie)).json().error.key).toBe(
        "payment.not_confirmable",
      );
    });

    it("🔴 rejecting it says it was looked up: the mark comes off, once and on record", async () => {
      const { deposit, cookie } = await closedUnanswered();
      for (let i = 0; i < 2; i += 1) {
        expect((await press("reject", deposit.transactionId, cookie)).statusCode).toBe(200);
      }
      expect(await attempt(deposit.transactionId)).toMatchObject({
        status: "FAILED",
        opsFlag: null,
      });
      expect(
        await prisma.auditLog.count({
          where: { action: "payment_transaction.rejected", targetId: deposit.transactionId },
        }),
      ).toBe(1);
    });
  });

  it("a gateway's longer window is kept, at its own pace", async () => {
    // Asan Pardakht: a day, hourly once past the instance's 30 minutes.
    gw.gatewaySays({ body: REF_ID });
    const deposit = await gw.startDeposit(app, "asanpardakht", 250_000);
    const calls = banksSay(() => ({ status: 472, body: "" }));

    expect(await recheckPendingPayments(later(40))).toMatchObject({ asked: 1, waiting: 1 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    // Five minutes on, inside the hour: not asked.
    expect(await recheckPendingPayments(later(45))).toMatchObject({ asked: 0, skipped: 1 });
    expect(calls).toHaveLength(1);

    // The hour has passed (the key's expiry), and AP has settled it by itself.
    fakeRedis.store.delete(`payments:recheck:${deposit.transactionId}`);
    banksSay((url) =>
      url.includes("TranResult")
        ? {
            body: {
              refID: REF_ID,
              amount: "250000",
              payGateTranID: 2001234567,
              rrn: "735112345678",
            },
          }
        : { status: url.includes("Verify") ? 475 : 474, body: "" },
    );
    expect(await recheckPendingPayments(later(100))).toMatchObject({ confirmed: 1 });
    expect(await gw.balanceOf(deposit.walletId)).toBe(250_000);
  });

  it("a gateway's longer window ends too", async () => {
    gw.gatewaySays({ body: REF_ID });
    const deposit = await gw.startDeposit(app, "asanpardakht", 250_000);
    banksSay(() => ({ status: 472, body: "" }));

    expect(await recheckPendingPayments(later(23 * 60))).toMatchObject({ failed: 0 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    expect(await recheckPendingPayments(later(24 * 60 + 1))).toMatchObject({ failed: 1 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("a provider with no lookup is never asked, and never failed by the job", async () => {
    // An offline receipt waits on an operator: the job is not its clock.
    const offline = await prisma.paymentTransaction.create({
      data: {
        providerKey: "offline",
        providerRef: "offline-ref-1",
        amountMinor: 250_000,
        currencyCode: "IRR",
        createdAt: new Date(Date.now() - 2 * 60 * MIN),
      },
    });
    const calls = banksSay(() => ({ timeout: true }));

    expect(await recheckPendingPayments(later(60))).toMatchObject({ asked: 0, failed: 0 });
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(offline.id)).toBe("PENDING");
  });

  it("a Mellat payer who never came back has nothing to ask with: not asked, failed at the end", async () => {
    gw.gatewaySays(soap("bpPayRequest", `0,${REF_ID}`));
    const deposit = await gw.startDeposit(app, "mellat", 250_000);
    const calls = banksSay(() => soap("bpVerifyRequest", "0"));

    expect(await recheckPendingPayments(later(5))).toMatchObject({ asked: 0, skipped: 1 });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    expect(await recheckPendingPayments(later(31))).toMatchObject({ failed: 1 });
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
  });

  it("one provider's bank failing does not stop the others", async () => {
    // Vandar first (the older), then Zibal.
    gw.gatewaySays({ body: { status: 1, token: "vandar-token-1" } });
    const vandar = await gw.startDeposit(app, "vandar", 250_000);
    gw.gatewaySays({ body: { status: 1, token: "vandar-token-2" } });
    const vandarAgain = await gw.startDeposit(app, "vandar", 250_000);
    const zibal = await zibalStarted();
    const calls = banksSay((url) =>
      url.includes("vandar") ? { timeout: true } : zibalPaid(250_000),
    );

    const report = await recheckPendingPayments(later(5));

    expect(await gw.attemptStatus(zibal.transactionId)).toBe("CONFIRMED");
    expect(await gw.attemptStatus(vandar.transactionId)).toBe("PENDING");
    expect(await gw.attemptStatus(vandarAgain.transactionId)).toBe("PENDING");
    // Vandar was asked once: down for the rest of the tick.
    expect(calls.filter((c) => c.url.includes("vandar"))).toHaveLength(1);
    expect(report).toMatchObject({ confirmed: 1, skipped: 1 });
  });

  it("🔴 an answer that says nothing of the money leaves that attempt, and the gateway's others are asked", async () => {
    const odd = await zibalStarted(250_000, 1001);
    const paid = await zibalStarted(250_000, 1002);
    banksSay((_url, body) =>
      body.includes("1001") ? { body: { result: 999 } } : zibalPaid(250_000),
    );
    expect(await recheckPendingPayments(later(5))).toMatchObject({ confirmed: 1, waiting: 1 });
    expect(await gw.attemptStatus(odd.transactionId)).toBe("PENDING");
    expect(await gw.attemptStatus(paid.transactionId)).toBe("CONFIRMED");

    // Still not said when the window ends: closed, and an operator is to look.
    await recheckPendingPayments(later(31));
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: odd.transactionId } }),
    ).toMatchObject({ status: "FAILED", opsFlag: "payments.recheck_unresolved" });
  });
});
