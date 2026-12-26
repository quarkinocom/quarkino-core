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
 * Saman (SEP), through the real routes (#63, #157): a wallet top-up started
 * with the real provider, SEP posting the payer back, and SEP's verify stubbed
 * at `fetch`.
 */
const TERMINAL = "13000123";
const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

const verified = (amount: number, refNum = "RN-1", code = 0) => ({
  body: {
    ResultCode: code,
    Success: true,
    TransactionDetail: {
      RefNum: refNum,
      RRN: 77001,
      TerminalNumber: Number(TERMINAL),
      OrginalAmount: amount,
      AffectiveAmount: amount,
    },
  },
});

describe("POST /payments/return/{providerKey} — Saman (SEP), start to return", () => {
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
    await gw.configureGateway("saman", { terminal_id: TERMINAL });
  });

  async function started(amount = 125_000, token = TOKEN) {
    const calls = gw.gatewaySays({ body: { status: 1, token } });
    const deposit = await gw.startDeposit(app, "saman", amount);
    return { deposit, calls };
  }

  const paidForm = (refNum = "RN-1", token = TOKEN) => ({
    MID: TERMINAL,
    TerminalId: TERMINAL,
    State: "OK",
    Status: "2",
    RefNum: refNum,
    ResNum: "ignored",
    Token: token,
    Amount: "1",
  });

  it("asks for a token in rials and sends the payer to SendToken", async () => {
    const { deposit, calls } = await started(125_000);
    expect(calls[0]!.url).toBe("https://sep.shaparak.ir/onlinepg/onlinepg");
    expect(calls[0]!.json).toMatchObject({
      action: "token",
      TerminalId: TERMINAL,
      Amount: 125_000,
      ResNum: deposit.transactionId,
      RedirectUrl: expect.stringMatching(/\/payments\/return\/saman$/),
    });
    expect(deposit.providerRef).toBe(TOKEN);
    expect(deposit.redirectUrl).toBe(`https://sep.shaparak.ir/OnlinePG/SendToken?token=${TOKEN}`);
  });

  it("a verified payment settles the attempt and credits the wallet", async () => {
    const { deposit } = await started(125_000);
    const calls = gw.gatewaySays(verified(125_000));

    const res = await gw.returnByPost(app, "saman", paidForm());

    expect(gw.resultOf(res)).toBe("paid");
    expect(calls[0]!.url).toContain("/verifyTxnRandomSessionkey/ipg/VerifyTransaction");
    expect(calls[0]!.json).toEqual({ RefNum: "RN-1", TerminalNumber: Number(TERMINAL) });
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("CONFIRMED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
    // The bank's receipt is the charge, and its RRN the reference an operator quotes.
    const { prisma } = await import("../../../helpers/db.js");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: deposit.transactionId },
    });
    expect(row).toMatchObject({ providerChargeId: "RN-1", bankRef: "77001" });
  });

  it("🔴 #338: a return that says 'not paid' is told so, asks nobody and leaves the attempt open", async () => {
    const { deposit } = await started();
    const calls = gw.gatewaySays(verified(125_000));

    const res = await gw.returnByPost(app, "saman", {
      ...paidForm(""),
      State: "CanceledByUser",
      Status: "1",
    });

    expect(gw.resultOf(res)).toBe("cancelled");
    expect(calls, "no receipt, nothing to ask about").toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("a verify the gateway refuses fails the attempt", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ body: { ResultCode: -6, Success: false, TransactionDetail: null } });

    const res = await gw.returnByPost(app, "saman", paidForm());

    expect(gw.resultOf(res)).toBe("failed");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔴 a verify that times out leaves the attempt pending, and the next return settles it", async () => {
    const { deposit } = await started();
    gw.gatewaySays({ timeout: true });

    const res = await gw.returnByPost(app, "saman", paidForm());

    expect(gw.resultOf(res)).toBe("pending");
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");

    gw.gatewaySays(verified(125_000, "RN-1", 2));
    expect(gw.resultOf(await gw.returnByPost(app, "saman", paidForm()))).toBe("paid");
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
  });

  it("🔴 a return replayed twice credits once, and the second asks nobody", async () => {
    const { deposit } = await started();
    gw.gatewaySays(verified(125_000));
    expect(gw.resultOf(await gw.returnByPost(app, "saman", paidForm()))).toBe("paid");

    const calls = gw.gatewaySays(verified(125_000, "RN-1", 2));
    expect(gw.resultOf(await gw.returnByPost(app, "saman", paidForm()))).toBe("paid");

    expect(calls).toEqual([]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
  });

  it("🔒 a verified amount that is not the attempt's is reversed and never credited", async () => {
    const { deposit } = await started(125_000);
    const calls = gw.gatewaySays(verified(1_000), { body: { ResultCode: 0, Success: true } });

    const res = await gw.returnByPost(app, "saman", paidForm());

    expect(gw.resultOf(res)).toBe("failed");
    expect(calls.map((c) => c.url.split("/").pop())).toEqual([
      "VerifyTransaction",
      "ReverseTransaction",
    ]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("FAILED");
    expect(await gw.balanceOf(deposit.walletId)).toBe(0);
  });

  it("🔒 a receipt that already paid one attempt pays no other, and is not reversed", async () => {
    const first = await started(125_000, "token-one");
    gw.gatewaySays(verified(125_000, "RN-shared"));
    expect(
      gw.resultOf(await gw.returnByPost(app, "saman", paidForm("RN-shared", "token-one"))),
    ).toBe("paid");

    // Another attempt, for another amount, names the first one's receipt: SEP
    // verifies it again and reports the first payment's amount. A mismatch,
    // and the money is somebody's paid top-up, so nothing may be reversed.
    const second = await started(250_000, "token-two");
    const calls = gw.gatewaySays(verified(125_000, "RN-shared", 2));
    const res = await gw.returnByPost(app, "saman", paidForm("RN-shared", "token-two"));

    expect(gw.resultOf(res)).not.toBe("paid");
    expect(calls.some((c) => c.url.endsWith("ReverseTransaction"))).toBe(false);
    expect(await gw.balanceOf(first.deposit.walletId)).toBe(125_000);
    expect(await gw.balanceOf(second.deposit.walletId)).toBe(0);
  });

  it("🔒 a forged return for a token nobody holds settles nothing and calls nobody", async () => {
    await started();
    const calls = gw.gatewaySays(verified(125_000));

    const res = await gw.returnByPost(app, "saman", paidForm("RN-1", "forged"));

    expect(gw.resultOf(res)).toBe("cancelled");
    expect(calls).toEqual([]);
  });
});
