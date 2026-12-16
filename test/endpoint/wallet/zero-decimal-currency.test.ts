import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { WalletDetailBody } from "./_fixtures.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature, makeCustomer, makeAdmin, provisionWallet, creditWallet } =
  await import("./_fixtures.js");
const { placeHold, settleHold, releaseHold, findWalletMismatches } =
  await import("../../../src/repositories/wallet/wallet.repository.js");
const { defineModule } = await import("../../../src/modules/define.js");
const { defineWalletEntryKind, walletApi } =
  await import("../../../src/modules/wallet/public/index.js");
const { FIXTURE_PAYMENT_PROVIDERS, REDIRECT_PROVIDER_KEY, fixtureGateway } =
  await import("../../fixtures/payments/providers.js");

/** A gateway to pay a top-up through, contributed as a project contributes one. */
const probeGateways = defineModule({
  id: "probe_gateways",
  label: "Probe gateways",
  description: "A module that connects the payment gateways a top-up is paid through.",
  dependsOn: ["payments"],
  contributes: { paymentProviders: [...FIXTURE_PAYMENT_PROVIDERS] },
});

/** A module that sells something metered and charges the wallet for what was used. */
const probeMeter = defineModule({
  id: "probe_meter",
  label: "Probe meter",
  description: "A module that charges the wallet for a part of what it set aside.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineWalletEntryKind({
        key: "probe_meter",
        label: "Metered use",
        direction: "debit",
        labelKey: "probe.kind.meter",
      }),
    ],
  },
});

/**
 * A wallet in a currency with no minor unit (M80 T80.1 AC2).
 *
 * Every amount in the system is an integer number of a currency's minor units,
 * and `Currency.minorUnit` says how many digits that is: 2 for EUR, 0 for JPY
 * or IRT. The wallet's fixtures and tests all use 2. This is the test that
 * would find a `10 ** minorUnit` somewhere on the wallet's path: with 0 digits,
 * what is written is what must be read, to the unit.
 */
describe("GET /me/wallets/{id} — a wallet in a zero-decimal currency", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Every first-party module, as the first case was written against, and
    // the two probes the widened one needs.
    app = await buildApp({
      modules: [
        "content",
        "wallet",
        "payments",
        "commerce",
        "engagement",
        probeGateways,
        probeMeter,
      ],
    });
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "IRT", name: "Toman", symbol: "T", minorUnit: 0, isDefault: true },
    });
    await setFeature("wallet", true);
    fixtureGateway.reset();
  });

  const detail = async (cookie: string, id: string) =>
    (
      await app.inject({ method: "GET", url: `/me/wallets/${id}`, headers: { cookie } })
    ).json() as WalletDetailBody;

  it("reads back, to the unit, what was credited, held, settled and released", async () => {
    const customer = await makeCustomer(app, "toman@example.com");
    const admin = await makeAdmin(app);
    const wallet = await provisionWallet(app, customer);
    expect(wallet.currencyCode).toBe("IRT");

    expect((await creditWallet(app, admin.cookie, wallet.id, 50_000)).statusCode).toBe(200);
    expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
      balanceMinor: 50_000,
      heldMinor: 0,
      availableMinor: 50_000,
    });

    const { hold } = await placeHold({ walletId: wallet.id, amountMinor: 12_001 });
    expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
      balanceMinor: 50_000,
      heldMinor: 12_001,
      availableMinor: 37_999,
    });

    await settleHold(hold.id, { kind: "ORDER_PAYMENT" });
    const settled = await detail(customer.cookie, wallet.id);
    expect(settled.wallet).toMatchObject({
      balanceMinor: 37_999,
      heldMinor: 0,
      availableMinor: 37_999,
      drifted: false,
    });
    expect(settled.entries.map((entry) => [entry.direction, entry.amountMinor])).toEqual(
      expect.arrayContaining([
        ["CREDIT", 50_000],
        ["DEBIT", 12_001],
      ]),
    );

    const second = await placeHold({ walletId: wallet.id, amountMinor: 1 });
    await releaseHold(second.hold.id);
    expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
      balanceMinor: 37_999,
      availableMinor: 37_999,
    });
  });

  /**
   * The five paths the first case does not take (M81 T81.10 AC6): a product
   * bought through a payment method, a free amount, a metered charge that
   * captures a part of what it held, a transfer, and the summary.
   *
   * No amount here is a round number of hundreds, and the product's price is
   * not its credit: a `* 100`, a `/ 100` or a price read for a credit anywhere
   * on these paths writes a number this test does not read back.
   */
  it("AC6 — every amount written through a product deposit, a free deposit, a partial capture, a transfer and the summary is the integer read back", async () => {
    await setFeature("payments", true);
    await prisma.setting.create({
      data: {
        key: "wallet_deposit_mode",
        group: "wallet",
        label: "wallet_deposit_mode",
        type: "TEXT",
        value: "both",
      },
    });
    await prisma.paymentMethod.create({
      data: { key: "pay_gateway", title: "Gateway", providerKey: REDIRECT_PROVIDER_KEY },
    });
    await prisma.walletTopUpProduct.create({
      data: {
        key: "toman_pack",
        title: "A pack",
        creditMinor: 10_001,
        currencyCode: "IRT",
        priceMinor: 9_999,
        priceCurrencyCode: "IRT",
        soldByPayment: true,
        enabled: true,
      },
    });
    const customer = await makeCustomer(app, "five-paths@example.com");
    const admin = await makeAdmin(app);
    const wallet = await provisionWallet(app, customer);
    expect(wallet.currencyCode).toBe("IRT");
    const get = async <T>(url: string) => {
      const res = await app.inject({ method: "GET", url, headers: { cookie: customer.cookie } });
      expect(res.statusCode, `${url}: ${res.body.slice(0, 200)}`).toBe(200);
      return res.json() as T;
    };

    /** Start a top-up, pay it at the gateway and come back: what the gateway was asked for. */
    const topUp = async (payload: Record<string, unknown>) => {
      const started = await app.inject({
        method: "POST",
        url: `/me/wallets/${wallet.id}/deposits`,
        headers: { cookie: customer.cookie },
        payload: { ...payload, methodKey: "pay_gateway" },
      });
      expect(started.statusCode, started.body.slice(0, 300)).toBe(201);
      const body = started.json() as {
        deposit: { depositId: string; amountMinor: number; priceMinor?: number };
        payment: { transactionId: string; amountMinor: number; currencyCode: string };
      };
      const attempt = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: body.payment.transactionId },
      });
      const ref = attempt.providerRef as string;
      const asked = { ...fixtureGateway.book.get(ref) };
      fixtureGateway.pay(ref);
      const back = await app.inject({
        method: "GET",
        url: `/payments/return/${REDIRECT_PROVIDER_KEY}?ref=${ref}`,
      });
      expect(new URL(String(back.headers.location)).searchParams.get("status")).toBe("paid");
      return { ...body, attempt, asked };
    };

    // 1. A product: 10,001 credited for 9,999 paid.
    const product = await topUp({ productKey: "toman_pack" });
    expect(product.deposit).toMatchObject({ amountMinor: 10_001, priceMinor: 9_999 });
    expect(product.payment).toMatchObject({ amountMinor: 9_999, currencyCode: "IRT" });
    expect(product.attempt.amountMinor).toBe(9_999);
    expect(product.asked).toMatchObject({ amountMinor: 9_999, currencyCode: "IRT" });
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: product.deposit.depositId } }),
    ).toMatchObject({ status: "PAID", amountMinor: 10_001, priceMinor: 9_999 });

    // 2. A free amount: 7,003 credited for 7,003 paid.
    const free = await topUp({ amountMinor: 7_003 });
    expect(free.deposit.amountMinor).toBe(7_003);
    expect(free.attempt.amountMinor).toBe(7_003);
    expect(free.asked).toMatchObject({ amountMinor: 7_003, currencyCode: "IRT" });
    expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
      balanceMinor: 17_004,
      heldMinor: 0,
      availableMinor: 17_004,
    });
    // And the purchase history says the same four numbers.
    const history = await get<{
      items: { depositId: string; amountMinor: number; priceMinor: number; status: string }[];
    }>(`/me/wallets/${wallet.id}/deposits`);
    expect(
      history.items.map((item) => [item.status, item.amountMinor, item.priceMinor]).sort(),
    ).toEqual(
      [
        ["PAID", 10_001, 9_999],
        ["PAID", 7_003, 7_003],
      ].sort(),
    );

    // 3. A metered charge: 5,001 set aside, 1,667 of it used.
    const used = await walletApi.withCharge(
      {
        owner: { userId: customer.id },
        currencyCode: "IRT",
        amountMinor: 5_001,
        kind: "probe_meter",
        reference: { type: "probe_meter", id: "run-1" },
        idempotencyKey: "probe_meter:run-1",
      },
      async ({ holdId }) => {
        expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
          balanceMinor: 17_004,
          heldMinor: 5_001,
          availableMinor: 12_003,
        });
        const capture = await walletApi.capture(holdId, { amountMinor: 1_667 });
        return capture.entry?.amountMinor;
      },
      { timeoutMs: 5_000 },
    );
    expect(used).toBe(1_667);
    expect(
      await prisma.walletHold.findFirstOrThrow({ where: { walletId: wallet.id } }),
    ).toMatchObject({ status: "SETTLED", amountMinor: 5_001 });
    // The part that was not used is free again, to the unit.
    expect((await detail(customer.cookie, wallet.id)).wallet).toMatchObject({
      balanceMinor: 15_337,
      heldMinor: 0,
      availableMinor: 15_337,
    });

    // 4. A transfer of 2,503 to a second wallet in the same currency.
    const opened = await app.inject({
      method: "POST",
      url: "/admin/wallets",
      headers: { cookie: admin.cookie },
      payload: { ownerUserId: customer.id, currencyCode: "IRT", title: "Savings", code: "SAVINGS" },
    });
    expect(opened.statusCode, opened.body.slice(0, 200)).toBe(201);
    const savings = (opened.json() as { wallet: { id: string } }).wallet.id;
    const moved = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/transfers`,
      headers: { cookie: customer.cookie },
      payload: { toWalletId: savings, amountMinor: 2_503 },
    });
    expect(moved.statusCode, moved.body.slice(0, 300)).toBe(201);
    expect(moved.json()).toMatchObject({
      from: { id: wallet.id, balanceMinor: 12_834, availableMinor: 12_834 },
      to: { id: savings, balanceMinor: 2_503, availableMinor: 2_503 },
      conversion: null,
    });

    // 5. The summary, summed by the database, and the entries it is the sum of.
    const summary = await get<{
      openingMinor: number;
      closingMinor: number;
      kinds: { kind: string; direction: string; count: number; totalMinor: number }[];
    }>(`/me/wallets/${wallet.id}/summary`);
    expect(summary).toMatchObject({ currencyCode: "IRT", openingMinor: 0, closingMinor: 12_834 });
    expect(summary.kinds).toEqual([
      { kind: "DEPOSIT", direction: "CREDIT", count: 2, totalMinor: 17_004 },
      { kind: "PROBE_METER", direction: "DEBIT", count: 1, totalMinor: 1_667 },
      { kind: "TRANSFER", direction: "DEBIT", count: 1, totalMinor: 2_503 },
    ]);
    const entries = await get<{
      items: { kind: string; direction: string; amountMinor: number; balanceAfterMinor: number }[];
    }>(`/me/wallets/${wallet.id}/entries`);
    expect(
      entries.items.map((e) => [e.kind, e.direction, e.amountMinor, e.balanceAfterMinor]),
    ).toEqual([
      ["TRANSFER", "DEBIT", 2_503, 12_834],
      ["PROBE_METER", "DEBIT", 1_667, 15_337],
      ["DEPOSIT", "CREDIT", 7_003, 17_004],
      ["DEPOSIT", "CREDIT", 10_001, 10_001],
    ]);
    expect(
      (await get<{ closingMinor: number }>(`/me/wallets/${savings}/summary`)).closingMinor,
    ).toBe(2_503);

    // The rows, and the audit of every wallet against its ledger.
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balanceMinor).toBe(
      12_834,
    );
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: savings } })).balanceMinor).toBe(
      2_503,
    );
    expect(await findWalletMismatches(10)).toEqual([]);
  });
});
