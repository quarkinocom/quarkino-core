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
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { asAdminWithCapability } = await import("../../../helpers/actors.js");
const gw = await import("../../../helpers/iran-gateways.js");
const { recheckPendingPayments } =
  await import("../../../../src/services/payments/payment-recheck.service.js");
const { handleStripeEvent } =
  await import("../../../../src/services/payments/stripe-webhook.service.js");
const { startPayment } = await import("../../../../src/services/payments/payment-start.service.js");

/**
 * What the gateways left open before a live shop (#338), through the real
 * routes with each gateway stubbed at `fetch`. The parts that belong to one
 * gateway's protocol are in that gateway's own file.
 */
const TERMINAL = "13000123";
const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

describe("the payment gateways before a live shop (#338)", () => {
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
    vi.clearAllMocks();
    await gw.iranianInstance("IRR");
    await gw.configureGateway("saman", { terminal_id: TERMINAL });
    await gw.configureGateway(
      "zarinpal",
      { merchant_id: "00000000-0000-0000-0000-000000000000" },
      { callback_url: "https://shop.example/payments/return/zarinpal" },
    );
  });

  const row = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
  const told = (event: string) =>
    notifyMock.notify.mock.calls.filter(([name]) => name === event).map(([, payload]) => payload);

  async function saman(amount = 125_000) {
    gw.gatewaySays({ body: { status: 1, token: TOKEN } });
    return gw.startDeposit(app, "saman", amount);
  }
  const samanVerified = (amount: number, terminal = TERMINAL) => ({
    body: {
      ResultCode: 0,
      Success: true,
      TransactionDetail: {
        RefNum: "RN-1",
        RRN: 77001,
        TerminalNumber: Number(terminal),
        OrginalAmount: amount,
        AffectiveAmount: amount,
      },
    },
  });
  const samanBack = () =>
    gw.returnByPost(app, "saman", { State: "OK", Status: "2", RefNum: "RN-1", Token: TOKEN });

  async function zarinpal(authority = "A0001") {
    gw.gatewaySays({ body: { data: { code: 100, authority }, errors: [] } });
    return gw.startDeposit(app, "zarinpal", 125_000);
  }

  it("🔴 a ZarinPal payer who paid and never came back is credited by the re-check, once", async () => {
    const deposit = await zarinpal();
    const calls = gw.gatewaySays(
      { body: { data: { status: "PAID", code: 100 }, errors: [] } },
      { body: { data: { code: 100, ref_id: 201 }, errors: [] } },
    );
    expect(await recheckPendingPayments(later(5))).toMatchObject({ asked: 1, confirmed: 1 });
    expect(calls.map((call) => call.url.split("/").pop())).toEqual(["inquiry.json", "verify.json"]);
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
    expect(await recheckPendingPayments(later(8))).toMatchObject({ asked: 0 });
    expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
  });

  it("a ZarinPal payer still at the bank is waited for, and an operator told when the window ends", async () => {
    const deposit = await zarinpal();
    gw.gatewaySays({ body: { data: { status: "IN_BANK", code: 100 }, errors: [] } });
    expect(await recheckPendingPayments(later(5))).toMatchObject({ waiting: 1 });
    expect((await row(deposit.transactionId)).status).toBe("PENDING");
    expect(await recheckPendingPayments(later(31))).toMatchObject({ failed: 1 });
    expect((await row(deposit.transactionId)).opsFlag).toBe("payments.recheck_unresolved");
  });

  it("a ZarinPal verification that times out sends the payer to the result page as pending", async () => {
    const deposit = await zarinpal();
    gw.gatewaySays({ timeout: true });
    const res = await gw.returnByGet(app, "zarinpal", { Authority: "A0001", Status: "OK" });
    expect(gw.resultOf(res)).toBe("pending");
    expect(String(res.headers["location"])).toContain(`payment=${deposit.transactionId}`);
    expect((await row(deposit.transactionId)).status).toBe("PENDING");
  });

  describe("an operator's confirmation", () => {
    const confirm = async (id: string) => {
      const desk = await asAdminWithCapability(app, ["payments:review"]);
      return app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${id}/confirm`,
        headers: { cookie: desk.cookie },
      });
    };

    it("🔴 is refused for an open attempt no gateway confirmed, and credits nothing", async () => {
      const deposit = await saman();
      const res = await confirm(deposit.transactionId);
      expect([res.statusCode, (res.json() as { error: { key: string } }).error.key]).toEqual([
        409,
        "payment.gateway_not_confirmed",
      ]);
      expect((await row(deposit.transactionId)).status).toBe("PENDING");
      expect(await gw.balanceOf(deposit.walletId)).toBe(0);
    });

    it.each(["payments.amount_mismatch", "payments.apply_refused"])(
      "decides an attempt the gateway spoke of and nothing settled (%s)",
      async (opsFlag) => {
        const deposit = await saman();
        await prisma.paymentTransaction.update({
          where: { id: deposit.transactionId },
          data: { opsFlag },
        });
        expect((await confirm(deposit.transactionId)).statusCode).toBe(200);
        expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
      },
    );
  });

  describe("a verified amount that is not the attempt's", () => {
    it("🔴 marks the attempt and tells the operators once, with what was taken", async () => {
      const deposit = await saman();
      gw.gatewaySays(samanVerified(1_250), { body: { ResultCode: 0 } });
      expect(gw.resultOf(await samanBack())).toBe("failed");
      expect(await row(deposit.transactionId)).toMatchObject({
        status: "FAILED",
        opsFlag: "payments.amount_mismatch",
      });
      expect(await gw.balanceOf(deposit.walletId)).toBe(0);

      gw.gatewaySays(samanVerified(1_250), { body: { ResultCode: 0 } });
      await samanBack();
      expect(told("payments.amount_mismatch")).toEqual([
        expect.objectContaining({
          expectedAmountMinor: "125000",
          reportedAmountMinor: "1250",
          reportedCurrency: "IRR",
        }),
      ]);
      expect(told("payments.needs_review")).toEqual([]);
    });

    it("🔴 says so when the gateway did not give the money back", async () => {
      await saman();
      gw.gatewaySays(samanVerified(1_250), { body: { ResultCode: -2 } });
      await samanBack();
      expect(told("payments.amount_mismatch")).toHaveLength(1);
      expect(told("payments.needs_review")).toEqual([
        expect.objectContaining({
          flag: "payments.amount_mismatch",
          reason: expect.stringContaining("Return it by hand") as string,
        }),
      ]);
    });
  });

  describe("a method switched off while the payer is at the bank", () => {
    async function secondTerminal() {
      const { createPaymentMethodAdmin } =
        await import("../../../../src/services/payments/payment-method.service.js");
      await createPaymentMethodAdmin({
        key: "saman-2",
        title: "Saman, the other terminal",
        providerKey: "saman",
        credentials: { terminal_id: "99999999" },
        settings: {},
      });
    }

    it.each([
      ["switched off", { enabled: false }],
      ["in the trash", { enabled: false, deletedAt: new Date() }],
    ])("🔴 %s: verified with the terminal it was started on", async (_, data) => {
      await secondTerminal();
      const deposit = await saman();
      await prisma.paymentMethod.update({ where: { key: "saman" }, data });
      const calls = gw.gatewaySays(samanVerified(125_000));
      expect(gw.resultOf(await samanBack())).toBe("paid");
      expect(calls[0]!.body).toContain(TERMINAL);
      expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
    });

    it("🔴 a method no longer there: nobody is asked with another's terminal, and the attempt waits", async () => {
      await secondTerminal();
      const deposit = await saman();
      await prisma.paymentMethod.delete({ where: { key: "saman" } });
      const calls = gw.gatewaySays(samanVerified(125_000, "99999999"));
      expect(gw.resultOf(await samanBack())).toBe("pending");
      expect(calls).toEqual([]);
      expect((await row(deposit.transactionId)).status).toBe("PENDING");
    });

    it("🔴 an attempt that named no method keeps the one the provider chose", async () => {
      await secondTerminal();
      const deposit = await saman();
      const { relatedId, userId } = await row(deposit.transactionId);
      await prisma.setting.upsert({
        where: { key: "payments_default_provider" },
        update: { value: "saman" },
        create: {
          key: "payments_default_provider",
          group: "payments",
          label: "Default payment provider",
          type: "TEXT",
          value: "saman",
        },
      });
      gw.gatewaySays({ body: { status: 1, token: "another-token" } });
      const session = await startPayment({
        payable: { kind: "wallet_deposit", id: relatedId! },
        methodKey: null,
        actor: { userId, guestToken: null },
      });
      expect((await row(session.transactionId)).methodKey).toBe("saman");
    });
  });

  describe("a card dispute on a top-up", () => {
    async function paidByCard() {
      const deposit = await saman();
      gw.gatewaySays(samanVerified(125_000));
      await samanBack();
      await prisma.paymentTransaction.update({
        where: { id: deposit.transactionId },
        data: { providerKey: "stripe", providerRef: "pi_topup" },
      });
      return deposit;
    }
    const dispute = (type: string, status: string, paymentIntent: string | null = "pi_topup") =>
      handleStripeEvent({
        id: `evt_${type}_${status}`,
        type: `charge.dispute.${type}`,
        data: {
          object: {
            id: "du_1",
            object: "dispute",
            amount: 125_000,
            currency: "irr",
            charge: "ch_1",
            payment_intent: paymentIntent,
            reason: "fraudulent",
            status,
          },
        },
      });
    const flagOf = async (id: string) => (await row(id)).opsFlag;

    it("🔴 marks the payment and tells the operators, and takes nothing back", async () => {
      const deposit = await paidByCard();
      await dispute("created", "needs_response");
      expect(await flagOf(deposit.transactionId)).toBe("payments.disputed");
      expect(told("payments.needs_review")).toEqual([
        expect.objectContaining({
          flag: "payments.disputed",
          reason: expect.stringContaining("fraudulent") as string,
        }),
      ]);
      expect((await row(deposit.transactionId)).status).toBe("CONFIRMED");
      expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
    });

    it("won: the mark comes off. Lost: it says so, and a late 'opened' does not unsay it", async () => {
      const deposit = await paidByCard();
      await dispute("created", "needs_response");
      await dispute("closed", "won");
      expect(await flagOf(deposit.transactionId)).toBeNull();

      await dispute("closed", "lost");
      expect(await flagOf(deposit.transactionId)).toBe("payments.dispute_lost");
      await dispute("created", "needs_response");
      expect(await flagOf(deposit.transactionId)).toBe("payments.dispute_lost");
      // Told that it opened and that it was lost, and not again by the late notice.
      expect(told("payments.needs_review").map((sent) => (sent as { flag: string }).flag)).toEqual([
        "payments.disputed",
        "payments.dispute_lost",
      ]);
      expect(await gw.balanceOf(deposit.walletId)).toBe(125_000);
    });

    it("leaves a mark the settlement works by, and still tells the operators", async () => {
      const deposit = await paidByCard();
      await prisma.paymentTransaction.update({
        where: { id: deposit.transactionId },
        data: { opsFlag: "payments.follow_up_failed" },
      });
      await dispute("created", "needs_response");
      expect(await flagOf(deposit.transactionId)).toBe("payments.follow_up_failed");
      expect(told("payments.needs_review")).toHaveLength(1);
    });

    it("of a payment the ledger does not know, or that names none, is taken and changes nothing", async () => {
      const deposit = await paidByCard();
      await dispute("created", "needs_response", "pi_unknown");
      await dispute("created", "needs_response", null);
      expect(await flagOf(deposit.transactionId)).toBeNull();
      expect(told("payments.needs_review")).toEqual([]);
    });
  });
});
