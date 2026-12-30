import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectFieldValidationError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { setFeature, makeCustomer, provisionWallet } = await import("./_fixtures.js");
const { defineModule } = await import("../../../src/modules/define.js");
const { WALLET_TOP_UP_PAYMENT, defineReceiptProvider } =
  await import("../../../src/modules/wallet/public/index.js");
const { defineDecorator } = await import("../../../src/services/decoration/define.js");
const { findWalletMismatches, getWalletSummary } =
  await import("../../../src/repositories/wallet/wallet.repository.js");
const { FIXTURE_PAYMENT_PROVIDERS, OFFLINE_PROVIDER_KEY, REDIRECT_PROVIDER_KEY, fixtureGateway } =
  await import("../../fixtures/payments/providers.js");

type Customer = import("./_fixtures.js").Customer;

/**
 * A top-up product bought through a payment method (M81 T81.9, D81.7).
 *
 * ## 🔴 What is paid and what is credited are two amounts
 *
 * Every wallet test before this one pays in the currency it credits, so a
 * line that read the wrong one of the two would pass them all. Here the
 * product credits 10,000 `TKN`, a unit the instance invented with no minor
 * unit, and costs 50,000 `IRT`. A payment that is for 10,000, or in `TKN`, or
 * a credit of 50,000, is each a different number from the right one, and each
 * case asserts the transaction's amount AND the wallet's balance.
 *
 * The instance is the one T81.9 names: the kernel, the wallet and payments,
 * with NO shop. The gateways are T81.8's fixtures, contributed by a probe
 * module as a project contributes one; the store is a probe's receipt
 * provider, for the product that is sold both ways.
 *
 * After every case the ledger is audited: no wallet's counter may differ from
 * the sum of its entries or from what its last entry left.
 */

const probeGateways = defineModule({
  id: "probe_gateways",
  label: "Probe gateways",
  description: "A module that connects the payment gateways a top-up is paid through.",
  dependsOn: ["payments"],
  contributes: { paymentProviders: [...FIXTURE_PAYMENT_PROVIDERS] },
});

const probeStore = defineModule({
  id: "probe_store",
  label: "Probe store",
  description: "A module that connects a store whose receipts it can verify.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineReceiptProvider({
        key: "probe_store",
        label: "The probe's store",
        verifyReceipt: () => Promise.resolve({ state: "unknown" }),
      }),
    ],
  },
});

/** A module that wraps the wallet's question and takes no payment for anything. */
const probeDeclines = defineModule({
  id: "probe_declines",
  label: "Probe that declines",
  description: "A module that answers the wallet's payment question with nothing.",
  dependsOn: ["wallet"],
  contributes: {
    decorators: [
      defineDecorator(WALLET_TOP_UP_PAYMENT, {
        key: "probe_declines.top-up-payment",
        order: 50,
        decorate: () => () => Promise.resolve(null),
      }),
    ],
  },
});

const METHOD = {
  /** A gateway that takes the price's currency and no other. */
  redirect: "pay_gateway_irt",
  /** A receipt an operator approves. */
  offline: "pay_transfer",
  /** A gateway with no list of currencies: it takes any the provider does. */
  anyCurrency: "pay_gateway_any",
} as const;

let app: FastifyInstance;
/** The same instance without payments: nobody answers `wallet.topUp.payment`. */
let bare: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", "payments", probeGateways, probeStore] });
  bare = await buildApp({ modules: ["wallet", probeStore] });
  await Promise.all([app.ready(), bare.ready()]);
});
afterAll(async () => {
  await app?.close();
  await bare?.close();
});

const setting = (key: string, value: string) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "wallet", label: key, type: "TEXT", value },
  });

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  fixtureGateway.reset();
  await prisma.currency.createMany({
    data: [
      // The wallet's unit: invented by the instance, with no minor unit.
      { code: "TKN", name: "Token", symbol: "T", minorUnit: 0, isDefault: true },
      // What a buyer pays in. No minor unit either.
      { code: "IRT", name: "Toman", symbol: "t", minorUnit: 0 },
    ],
  });
  await setFeature("wallet", true);
  // The gateway's return and a person's own payments are the `payments` feature's.
  await setFeature("payments", true);
  await setting("wallet_deposit_mode", "both");
  await prisma.paymentMethod.createMany({
    data: [
      {
        key: METHOD.redirect,
        title: "Card (gateway)",
        providerKey: REDIRECT_PROVIDER_KEY,
        currencyCodes: ["IRT"],
      },
      {
        key: METHOD.offline,
        title: "Bank transfer",
        providerKey: OFFLINE_PROVIDER_KEY,
        isOffline: true,
        description: "Pay to card 6037-TEST and send the receipt.",
      },
      { key: METHOD.anyCurrency, title: "Any gateway", providerKey: REDIRECT_PROVIDER_KEY },
    ],
  });
});

// 💰 The drift guard and the reconciliation, after every case (DoD).
afterEach(async () => {
  expect(await findWalletMismatches(50), "a balance its ledger does not explain").toEqual([]);
  for (const wallet of await prisma.wallet.findMany()) {
    const summary = await getWalletSummary(wallet.id);
    expect(summary?.drifted, `wallet ${wallet.id} drifted`).toBe(false);
  }
});

/** 10,000 TKN for 50,000 IRT, sold by payment. */
const product = (over: Record<string, unknown> = {}) =>
  prisma.walletTopUpProduct.create({
    data: {
      key: "tokens_10k",
      title: "10,000 tokens",
      creditMinor: 10_000,
      currencyCode: "TKN",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      soldByPayment: true,
      enabled: true,
      ...over,
    },
  });

interface StartBody {
  deposit: {
    depositId: string;
    status: string;
    amountMinor: number;
    currencyCode: string;
    priceMinor?: number;
    priceCurrencyCode?: string;
    productKey?: string;
    payload?: string;
    clientSecret?: string;
  };
  payment?: {
    transactionId: string;
    trackingCode: string;
    status: string;
    amountMinor: number;
    currencyCode: string;
    method: { key: string; label: string };
    next: { kind: string; redirectUrl?: string; instructions?: string | null };
  };
}

const start = (
  cookie: string | undefined,
  walletId: string,
  body: Record<string, unknown>,
  instance: FastifyInstance = app,
) =>
  instance.inject({
    method: "POST",
    url: `/me/wallets/${walletId}/deposits`,
    headers: cookie ? { cookie } : {},
    payload: body,
  });

/** A person with a TKN wallet. */
async function buyer(email = "buyer@example.com", instance: FastifyInstance = app) {
  const customer: Customer = await makeCustomer(instance, email);
  const wallet = await provisionWallet(instance, customer);
  expect(wallet.currencyCode).toBe("TKN");
  return { customer, walletId: wallet.id };
}

/** A started purchase of the product through a method; fails the test if it did not start. */
async function bought(methodKey: string = METHOD.redirect, productKey = "tokens_10k") {
  const { customer, walletId } = await buyer();
  const res = await start(customer.cookie, walletId, { productKey, methodKey });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  const body = res.json() as StartBody;
  if (!body.payment) throw new Error("the start answered no payment");
  const transaction = await prisma.paymentTransaction.findUniqueOrThrow({
    where: { id: body.payment.transactionId },
  });
  return {
    customer,
    walletId,
    deposit: body.deposit,
    payment: body.payment,
    transaction,
    ref: transaction.providerRef as string,
  };
}

const settled = async (walletId: string) => (await getWalletSummary(walletId))?.settledMinor ?? -1;
const credits = (walletId: string) =>
  prisma.walletLedgerEntry.findMany({
    where: { walletId, kind: "DEPOSIT", direction: "CREDIT" },
    select: { amountMinor: true, idempotencyKey: true },
  });
const comeBack = (ref: string) =>
  app.inject({ method: "GET", url: `/payments/return/${REDIRECT_PROVIDER_KEY}?ref=${ref}` });
const returnStatus = async (ref: string) =>
  new URL(String((await comeBack(ref)).headers.location)).searchParams.get("status");
const depositRow = (id: string) => prisma.walletDeposit.findUniqueOrThrow({ where: { id } });
const reviewer = () => asAdminWithCapability(app, ["payments:review"]);
const desk = (cookie: string, transactionId: string, action: "confirm" | "reject", body?: object) =>
  app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${transactionId}/${action}`,
    headers: { cookie },
    ...(body ? { payload: body } : {}),
  });

describe("POST /me/wallets/{id}/deposits — a product, through a payment method", () => {
  it("🔴 AC1 — 10,000 TKN for 50,000 IRT by a redirect method: the transaction is for 50,000 IRT, and its confirmation credits 10,000 TKN once", async () => {
    await product();
    const { customer, walletId, deposit, payment, transaction, ref } = await bought();

    // The deposit says what will be credited; the payment says what is paid.
    expect(deposit).toMatchObject({
      status: "PENDING",
      amountMinor: 10_000,
      currencyCode: "TKN",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      productKey: "tokens_10k",
    });
    expect(deposit.payload, "a store's payload on a deposit no store confirms").toBeUndefined();
    expect(payment).toMatchObject({
      status: "PENDING",
      amountMinor: 50_000,
      currencyCode: "IRT",
      method: { key: METHOD.redirect, label: "Card (gateway)" },
      next: { kind: "redirect", redirectUrl: `https://gateway.example.test/pay/${ref}` },
    });

    // Read back: the attempt is for the price, the deposit for the credit.
    expect(transaction).toMatchObject({
      relatedType: "wallet_deposit",
      relatedId: deposit.depositId,
      status: "PENDING",
      amountMinor: 50_000,
      currencyCode: "IRT",
      methodKey: METHOD.redirect,
      userId: customer.id,
    });
    expect(await depositRow(deposit.depositId)).toMatchObject({
      walletId,
      status: "PENDING",
      amountMinor: 10_000,
      currencyCode: "TKN",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      receiptProviderKey: null,
      payload: null,
    });
    // The gateway was asked for the price, in the price's currency.
    expect(fixtureGateway.book.get(ref)).toMatchObject({
      amountMinor: 50_000,
      currencyCode: "IRT",
    });
    expect(await settled(walletId), "credited before it was paid").toBe(0);

    // The buyer pays at the gateway and the browser comes back.
    fixtureGateway.pay(ref);
    expect(await returnStatus(ref)).toBe("paid");

    expect(await settled(walletId)).toBe(10_000);
    expect(await credits(walletId)).toEqual([
      { amountMinor: 10_000, idempotencyKey: `deposit:${deposit.depositId}` },
    ]);
    const paid = await depositRow(deposit.depositId);
    expect(paid.status).toBe("PAID");
    expect(paid.creditedEntryId).not.toBeNull();
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transaction.id } }),
    ).toMatchObject({ status: "CONFIRMED", amountMinor: 50_000, currencyCode: "IRT" });

    // The return again, and the wallet as its owner reads it: once, to the unit.
    expect(await returnStatus(ref)).toBe("paid");
    expect(await credits(walletId)).toHaveLength(1);
    const read = await app.inject({
      method: "GET",
      url: `/me/wallets/${walletId}`,
      headers: { cookie: customer.cookie },
    });
    expect(read.json().wallet).toMatchObject({
      currencyCode: "TKN",
      balanceMinor: 10_000,
      availableMinor: 10_000,
      drifted: false,
    });
  });

  it("🔴 AC2 — by an offline method: the operator's approval credits 10,000 once", async () => {
    await product();
    const { walletId, deposit, payment } = await bought(METHOD.offline);
    expect(payment).toMatchObject({
      amountMinor: 50_000,
      currencyCode: "IRT",
      next: { kind: "offline", instructions: "Pay to card 6037-TEST and send the receipt." },
    });
    const admin = await reviewer();

    const approved = await desk(admin.cookie, payment.transactionId, "confirm");
    expect(approved.statusCode, approved.body.slice(0, 300)).toBe(200);
    expect(await settled(walletId)).toBe(10_000);
    expect((await depositRow(deposit.depositId)).status).toBe("PAID");

    // A second approval is answered and credits nothing more.
    expect((await desk(admin.cookie, payment.transactionId, "confirm")).statusCode).toBe(200);
    expect(await settled(walletId)).toBe(10_000);
    expect(await credits(walletId)).toEqual([
      { amountMinor: 10_000, idempotencyKey: `deposit:${deposit.depositId}` },
    ]);
  });

  it("🔴 AC2 — by an offline method: after a rejection nothing is credited and the deposit is FAILED", async () => {
    await product();
    const { walletId, deposit, payment } = await bought(METHOD.offline);
    const admin = await reviewer();

    const refused = await desk(admin.cookie, payment.transactionId, "reject", {
      reason: "No transfer of that amount reached the account.",
    });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(200);

    expect((await depositRow(deposit.depositId)).status).toBe("FAILED");
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: payment.transactionId } }))
        .status,
    ).toBe("FAILED");
    expect(await settled(walletId)).toBe(0);
    expect(await credits(walletId)).toEqual([]);
    // An approval after the refusal credits nothing either: the deposit is closed.
    await desk(admin.cookie, payment.transactionId, "confirm");
    expect(await settled(walletId)).toBe(0);
  });

  it("🔴 AC3 — a confirmation of 5,000 IRT for that deposit credits nothing, and the right amount then credits once", async () => {
    await product();
    const { walletId, deposit, payment, ref } = await bought();

    fixtureGateway.pay(ref, { amountMinor: 5_000 });
    expect(await returnStatus(ref)).toBe("failed");

    expect(await settled(walletId), "an underpaid top-up was credited").toBe(0);
    expect(await credits(walletId)).toEqual([]);
    expect((await depositRow(deposit.depositId)).status).toBe("PENDING");
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: payment.transactionId } }),
    ).toMatchObject({ status: "PENDING", opsFlag: "payments.amount_mismatch" });

    // 🔒 The credit's own number is not the price either: 10,000 IRT is refused too.
    fixtureGateway.pay(ref, { amountMinor: 10_000 });
    expect(await returnStatus(ref)).toBe("failed");
    // And so is the right number in the wallet's currency.
    fixtureGateway.pay(ref, { amountMinor: 50_000, currencyCode: "TKN" });
    expect(await returnStatus(ref)).toBe("failed");
    expect(await settled(walletId)).toBe(0);

    fixtureGateway.pay(ref);
    expect(await returnStatus(ref)).toBe("paid");
    expect(await settled(walletId)).toBe(10_000);
  });

  it("🔴 AC4 — the price edited after a deposit was opened: the open deposit is paid at the price it recorded", async () => {
    await product();
    const { customer, walletId, deposit, ref } = await bought();
    const admin = await asAdmin(app);

    const edited = await app.inject({
      method: "PATCH",
      url: "/admin/wallet/top-up-products/tokens_10k",
      headers: { cookie: admin.cookie },
      payload: { priceMinor: 70_000, creditMinor: 12_000 },
    });
    expect(edited.statusCode, edited.body.slice(0, 300)).toBe(200);
    expect(
      await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "tokens_10k" } }),
    ).toMatchObject({ priceMinor: 70_000, creditMinor: 12_000 });

    // The open deposit kept both of its numbers.
    expect(await depositRow(deposit.depositId)).toMatchObject({
      amountMinor: 10_000,
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
    });
    // A second attempt for the SAME deposit, started after the edit, by
    // another method: it owes what the deposit recorded, not what the product
    // says now.
    const again = await app.inject({
      method: "POST",
      url: "/me/payments",
      headers: { cookie: customer.cookie },
      payload: {
        payable: { kind: "wallet_deposit", id: deposit.depositId },
        methodKey: METHOD.offline,
      },
    });
    expect(again.statusCode, again.body.slice(0, 300)).toBe(201);
    expect(again.json().payment).toMatchObject({ amountMinor: 50_000, currencyCode: "IRT" });

    // The first attempt is paid at the recorded price, and credits the recorded credit.
    fixtureGateway.pay(ref);
    expect(await returnStatus(ref)).toBe("paid");
    expect(await settled(walletId)).toBe(10_000);

    // A deposit opened now is at the new price, for the new credit.
    const next = await start(customer.cookie, walletId, {
      productKey: "tokens_10k",
      methodKey: METHOD.redirect,
    });
    expect(next.statusCode).toBe(201);
    expect(next.json() as StartBody).toMatchObject({
      deposit: { amountMinor: 12_000, priceMinor: 70_000 },
      payment: { amountMinor: 70_000, currencyCode: "IRT" },
    });
  });

  it("🔴 AC5 — an unlisted product is not on the public list, starts by its key, and an unknown key is the 404 it always was", async () => {
    await product({ key: "arranged", visibility: "unlisted" });
    await product();

    const list = await app.inject({ method: "GET", url: "/wallet/top-up-products" });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { products: { key: string }[] }).products.map((row) => row.key)).toEqual(
      ["tokens_10k"],
    );

    const { deposit, payment } = await bought(METHOD.redirect, "arranged");
    expect(deposit.productKey).toBe("arranged");
    expect(payment.amountMinor).toBe(50_000);
    expect((await depositRow(deposit.depositId)).status).toBe("PENDING");

    const { customer, walletId } = await buyer("other@example.com");
    const before = await prisma.walletDeposit.count();
    for (const body of [
      { productKey: "no_such_product", methodKey: METHOD.redirect },
      { productKey: "no_such_product" },
    ]) {
      const res = await start(customer.cookie, walletId, body);
      expectError(res, 404);
      expect(res.json().error.key).toBe("wallet.top_up_product_not_found");
    }
    expect(await prisma.walletDeposit.count()).toBe(before);
  });

  it("🔴 AC8 — a product sold only by a store, sent with a method, is 422 `wallet.top_up_method_unavailable`, and its receipt flow starts as before", async () => {
    await product({
      soldByPayment: false,
      providerKey: "probe_store",
      providerProductId: "sku.tokens.10k",
    });
    const { customer, walletId } = await buyer();

    const res = await start(customer.cookie, walletId, {
      productKey: "tokens_10k",
      methodKey: METHOD.redirect,
    });
    expectFieldValidationError(res, "methodKey");
    expect(res.json().error.key).toBe("wallet.top_up_method_unavailable");
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);
    expect(fixtureGateway.starts).toBe(0);

    // Without a method it is bought at its store, as it was.
    const atStore = await start(customer.cookie, walletId, { productKey: "tokens_10k" });
    expect(atStore.statusCode, atStore.body.slice(0, 300)).toBe(201);
    const body = atStore.json() as StartBody & {
      deposit: { providerKey: string; providerProductId: string };
    };
    expect(body.payment, "a payment for a product bought at a store").toBeUndefined();
    expect(body.deposit).toMatchObject({
      amountMinor: 10_000,
      providerKey: "probe_store",
      providerProductId: "sku.tokens.10k",
    });
    expect(body.deposit.payload?.length).toBeGreaterThanOrEqual(32);
    expect(await prisma.paymentTransaction.count()).toBe(0);

    // 🔒 And naming that deposit to the payments API does not buy it by payment.
    const around = await app.inject({
      method: "POST",
      url: "/me/payments",
      headers: { cookie: customer.cookie },
      payload: {
        payable: { kind: "wallet_deposit", id: body.deposit.depositId },
        methodKey: METHOD.offline,
      },
    });
    expectError(around, 404);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("a product sold both ways is bought at its store without a method and by payment with one", async () => {
    await product({ providerKey: "probe_store", providerProductId: "sku.tokens.10k" });
    const { customer, walletId, deposit, payment } = await bought();
    expect(payment.amountMinor).toBe(50_000);
    expect((await depositRow(deposit.depositId)).receiptProviderKey).toBeNull();

    const atStore = await start(customer.cookie, walletId, { productKey: "tokens_10k" });
    expect(atStore.statusCode).toBe(201);
    const row = await depositRow((atStore.json() as StartBody).deposit.depositId);
    expect(row).toMatchObject({ receiptProviderKey: "probe_store", priceMinor: 50_000 });
    expect(row.payload).not.toBeNull();
  });

  it("a product sold only by payment, sent without a method, is 422 `wallet.top_up_method_required` and opens nothing", async () => {
    await product();
    const { customer, walletId } = await buyer();
    const res = await start(customer.cookie, walletId, { productKey: "tokens_10k" });
    expectFieldValidationError(res, "methodKey");
    expect(res.json().error.key).toBe("wallet.top_up_method_required");
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("a method that is unknown, or cannot take the price's currency, is 422, and the deposit opened for it is closed", async () => {
    await product({ priceCurrencyCode: "TKN" });
    const { customer, walletId } = await buyer();

    // `pay_gateway_irt` takes IRT and this product is priced in TKN.
    for (const [methodKey, key] of [
      [METHOD.redirect, "payments.currency_not_supported"],
      ["no_such_method", "payments.method_unavailable"],
    ] as const) {
      const res = await start(customer.cookie, walletId, { productKey: "tokens_10k", methodKey });
      expectFieldValidationError(res, "methodKey");
      expect(res.json().error.key).toBe(key);
    }
    expect(await prisma.paymentTransaction.count()).toBe(0);
    expect(fixtureGateway.starts).toBe(0);
    // Nothing is left waiting for money nobody was asked for.
    expect((await prisma.walletDeposit.findMany()).map((row) => row.status)).toEqual([
      "CANCELLED",
      "CANCELLED",
    ]);
  });

  it("🔴 AC9 — on an instance without payments, a product sold by payment is not listed and cannot start, as one whose store is not connected", async () => {
    await product();
    // The comparison the criterion names: a product whose store nobody connects.
    await product({
      key: "orphan",
      soldByPayment: false,
      providerKey: "gone_store",
      providerProductId: "sku.orphan",
    });
    // And one sold both ways, whose store IS connected: on sale, by the store alone.
    await product({ key: "both", providerKey: "probe_store", providerProductId: "sku.both" });

    const list = await bare.inject({ method: "GET", url: "/wallet/top-up-products" });
    const listed = (list.json() as { products: { key: string; sales: unknown }[] }).products;
    expect(listed.map((row) => row.key)).toEqual(["both"]);
    expect(listed[0]!.sales).toEqual({
      receipt: { providerKey: "probe_store", providerProductId: "sku.both" },
      payment: false,
    });

    const { customer, walletId } = await buyer("bare@example.com", bare);
    for (const productKey of ["tokens_10k", "orphan"]) {
      for (const body of [{ productKey }, { productKey, methodKey: METHOD.redirect }]) {
        const res = await start(customer.cookie, walletId, body, bare);
        expectError(res, 404);
        expect(res.json().error.key).toBe("wallet.top_up_product_not_found");
      }
    }
    // The one with a store has no payment to offer here.
    const res = await start(
      customer.cookie,
      walletId,
      { productKey: "both", methodKey: METHOD.redirect },
      bare,
    );
    expectFieldValidationError(res, "methodKey");
    expect(res.json().error.key).toBe("wallet.top_up_method_unavailable");
    expect(await prisma.walletDeposit.count()).toBe(0);

    // Where payments are composed the same three rows list two, and say how.
    const full = await app.inject({ method: "GET", url: "/wallet/top-up-products" });
    expect(
      (full.json() as { products: { key: string; sales: { payment: boolean } }[] }).products.map(
        (row) => [row.key, row.sales.payment],
      ),
    ).toEqual([
      ["both", true],
      ["tokens_10k", true],
    ]);
  });

  it("🔴 AC10 — a frozen wallet is refused before a deposit or a transaction is written", async () => {
    await product();
    const { customer, walletId } = await buyer();
    await prisma.wallet.update({ where: { id: walletId }, data: { status: "FROZEN" } });

    const res = await start(customer.cookie, walletId, {
      productKey: "tokens_10k",
      methodKey: METHOD.redirect,
    });
    expectFieldValidationError(res, "walletId");
    expect(res.json().error.key).toBe("wallet.frozen");
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);
    expect(fixtureGateway.starts).toBe(0);

    // The same for a free amount.
    const free = await start(customer.cookie, walletId, {
      amountMinor: 1_000,
      methodKey: METHOD.anyCurrency,
    });
    expectFieldValidationError(free, "walletId");
    expect(await prisma.walletDeposit.count()).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("🔴 AC11 — a product as the upgrade leaves it is listed and sells at its store as before", async () => {
    // What the migration's backfill writes for a product as M80 made it, before
    // M81 (no release carried one)
    // (`test/integration/wallet-top-up-product-upgrade.test.ts` holds the SQL
    // to it): its key for a title, its own currency for the price's, listed,
    // not sold by payment.
    await product({
      key: "coins_100",
      title: "coins_100",
      currencyCode: "TKN",
      priceMinor: 9_900,
      priceCurrencyCode: "TKN",
      soldByPayment: false,
      visibility: "listed",
      providerKey: "probe_store",
      providerProductId: "sku.coins.100",
    });

    const list = await app.inject({ method: "GET", url: "/wallet/top-up-products" });
    expect((list.json() as { products: unknown[] }).products).toEqual([
      {
        key: "coins_100",
        title: "coins_100",
        description: null,
        creditMinor: 10_000,
        currencyCode: "TKN",
        priceMinor: 9_900,
        priceCurrencyCode: "TKN",
        sales: {
          receipt: { providerKey: "probe_store", providerProductId: "sku.coins.100" },
          payment: false,
        },
        // What M80 answered, where it answered it.
        providerKey: "probe_store",
        providerProductId: "sku.coins.100",
      },
    ]);

    const { customer, walletId } = await buyer();
    const res = await start(customer.cookie, walletId, { productKey: "coins_100" });
    expect(res.statusCode).toBe(201);
    const { deposit } = res.json() as StartBody & { deposit: { providerKey: string } };
    expect(deposit).toMatchObject({ amountMinor: 10_000, providerKey: "probe_store" });
    expect(await depositRow(deposit.depositId)).toMatchObject({
      status: "PENDING",
      receiptProviderKey: "probe_store",
    });
  });
});

describe("POST /me/wallets/{id}/deposits — a free amount, through a payment method", () => {
  it("🔴 AC12 — through a redirect method the response carries the redirect, and the confirmation credits the amount", async () => {
    const { customer, walletId } = await buyer();

    const res = await start(customer.cookie, walletId, {
      amountMinor: 2_500,
      methodKey: METHOD.anyCurrency,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const body = res.json() as StartBody;
    const transaction = await prisma.paymentTransaction.findFirstOrThrow();
    // A free amount is paid in the wallet's own currency, at what it credits.
    expect(body.payment).toMatchObject({
      transactionId: transaction.id,
      amountMinor: 2_500,
      currencyCode: "TKN",
      next: {
        kind: "redirect",
        redirectUrl: `https://gateway.example.test/pay/${transaction.providerRef}`,
      },
    });
    expect(body.deposit).toMatchObject({ status: "PENDING", amountMinor: 2_500 });
    expect(body.deposit.priceMinor, "a price on a deposit of a free amount").toBeUndefined();
    expect(await depositRow(body.deposit.depositId)).toMatchObject({
      amountMinor: 2_500,
      currencyCode: "TKN",
      priceMinor: null,
      productId: null,
    });

    fixtureGateway.pay(transaction.providerRef as string);
    expect(await returnStatus(transaction.providerRef as string)).toBe("paid");
    expect(await settled(walletId)).toBe(2_500);
  });

  it("a free amount still needs a method that can take the wallet's currency: 422, and the deposit is closed", async () => {
    const { customer, walletId } = await buyer();
    // `pay_gateway_irt` takes IRT; the wallet, and so a free amount, is in TKN.
    const res = await start(customer.cookie, walletId, {
      amountMinor: 2_500,
      methodKey: METHOD.redirect,
    });
    expectFieldValidationError(res, "methodKey");
    expect(res.json().error.key).toBe("payments.currency_not_supported");
    expect(await prisma.paymentTransaction.count()).toBe(0);
    expect((await prisma.walletDeposit.findMany()).map((row) => row.status)).toEqual(["CANCELLED"]);
  });
});

describe("POST /me/wallets/{id}/deposits — where whoever is asked takes no payment", () => {
  it("a module that answers the wallet's question with nothing: 422, and the deposit opened for it is closed", async () => {
    const declining = await buildApp({ modules: ["wallet", probeDeclines] });
    await declining.ready();
    try {
      await product();
      const { customer, walletId } = await buyer("declined@example.com", declining);

      const free = await start(customer.cookie, walletId, { amountMinor: 2_500 }, declining);
      expectFieldValidationError(free, "amountMinor");
      expect(free.json().error.key).toBe("wallet.deposit_amount_unavailable");
      const bought = await start(
        customer.cookie,
        walletId,
        { productKey: "tokens_10k", methodKey: METHOD.redirect },
        declining,
      );
      expectFieldValidationError(bought, "methodKey");
      expect(bought.json().error.key).toBe("wallet.top_up_method_unavailable");

      // Nothing waits for a payment nobody started.
      expect((await prisma.walletDeposit.findMany()).map((row) => row.status)).toEqual([
        "CANCELLED",
        "CANCELLED",
      ]);
      expect(await prisma.paymentTransaction.count()).toBe(0);
    } finally {
      await declining.close();
    }
  });
});

describe("GET /wallet/top-up-products — how each product is sold", () => {
  it("answers the title in the reader's language, the two amounts with their currencies, and `sales`", async () => {
    const row = await product({ description: "Enough for a month." });
    await prisma.translation.create({
      data: {
        entityType: "walletTopUpProduct",
        entityId: row.id,
        field: "title",
        locale: "fa",
        value: "۱۰٬۰۰۰ توکن",
      },
    });

    const english = await app.inject({ method: "GET", url: "/wallet/top-up-products?locale=en" });
    expect((english.json() as { products: unknown[] }).products).toEqual([
      {
        key: "tokens_10k",
        title: "10,000 tokens",
        description: "Enough for a month.",
        creditMinor: 10_000,
        currencyCode: "TKN",
        priceMinor: 50_000,
        priceCurrencyCode: "IRT",
        sales: { payment: true },
        providerKey: "none",
      },
    ]);
    const persian = await app.inject({ method: "GET", url: "/wallet/top-up-products?locale=fa" });
    expect((persian.json() as { products: { title: string }[] }).products[0]).toMatchObject({
      title: "۱۰٬۰۰۰ توکن",
      // No translation of it: the operator's own words.
      description: "Enough for a month.",
    });
  });
});

describe("POST and PATCH /admin/wallet/top-up-products — how a product may be sold, and for how little", () => {
  let admin: Awaited<ReturnType<typeof asAdmin>>;
  beforeEach(async () => {
    admin = await asAdmin(app);
  });

  const call = (
    method: "POST" | "PATCH" | "GET",
    url: string,
    payload?: Record<string, unknown>,
    instance: FastifyInstance = app,
  ) =>
    instance.inject({
      method,
      url: `/admin/wallet/top-up-products${url}`,
      headers: { cookie: admin.cookie },
      ...(payload ? { payload } : {}),
    });
  const BODY = {
    key: "tokens_10k",
    title: "10,000 tokens",
    creditMinor: 10_000,
    currencyCode: "TKN",
    priceMinor: 50_000,
    priceCurrencyCode: "IRT",
  };
  const stored = (key = "tokens_10k") => prisma.walletTopUpProduct.findUnique({ where: { key } });

  it("201 round-trip — a product sold by payment, with a price in another currency, unlisted", async () => {
    const res = await call("POST", "/", {
      ...BODY,
      description: "Enough for a month.",
      soldByPayment: true,
      visibility: "unlisted",
      enabled: true,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json()).toMatchObject({
      ...BODY,
      description: "Enough for a month.",
      soldByPayment: true,
      visibility: "unlisted",
      enabled: true,
      // No store: the provider that knows none, and no product id.
      providerKey: "none",
      providerAvailable: false,
      paymentAvailable: true,
    });
    expect(res.json()).not.toHaveProperty("providerProductId");
    expect(await stored()).toMatchObject({
      title: "10,000 tokens",
      description: "Enough for a month.",
      priceMinor: 50_000,
      priceCurrencyCode: "IRT",
      soldByPayment: true,
      visibility: "unlisted",
      providerKey: null,
      providerProductId: null,
      enabled: true,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "wallet_top_up_product.create" },
    });
    expect(audit.metadata).toMatchObject({ priceCurrencyCode: "IRT", soldByPayment: true });

    // What the other release sent still creates one: named by its key, priced in its own currency.
    const old = await call("POST", "/", {
      key: "coins_100",
      creditMinor: 100,
      priceMinor: 90,
      currencyCode: "TKN",
      providerKey: "probe_store",
      providerProductId: "sku.coins.100",
    });
    expect(old.statusCode, old.body.slice(0, 300)).toBe(201);
    expect(await stored("coins_100")).toMatchObject({
      title: "coins_100",
      priceCurrencyCode: "TKN",
      visibility: "listed",
      soldByPayment: false,
    });
  });

  it("🔴 AC6 — a product with neither a store nor `soldByPayment` cannot be saved enabled, at create or at edit", async () => {
    const res = await call("POST", "/", { ...BODY, enabled: true });
    expectFieldValidationError(res, "enabled");
    expect(res.json().error.key).toBe("wallet.top_up_product_unsellable");
    expect(await stored()).toBeNull();

    // Switched off it is a draft, and is saved.
    expect((await call("POST", "/", BODY)).statusCode).toBe(201);
    const on = await call("PATCH", "/tokens_10k", { enabled: true });
    expectFieldValidationError(on, "enabled");
    expect(on.json().error.key).toBe("wallet.top_up_product_unsellable");
    expect(await stored()).toMatchObject({ enabled: false });

    // Given a way to be sold, it is switched on; taken away again, refused.
    expect(
      (await call("PATCH", "/tokens_10k", { soldByPayment: true, enabled: true })).statusCode,
    ).toBe(200);
    expect(await stored()).toMatchObject({ enabled: true, soldByPayment: true });
    const off = await call("PATCH", "/tokens_10k", { soldByPayment: false });
    expectFieldValidationError(off, "enabled");
    expect(await stored()).toMatchObject({ enabled: true, soldByPayment: true });

    // A store is its two halves: one of them is refused, and both `null` take it out.
    const half = await call("PATCH", "/tokens_10k", { providerKey: "probe_store" });
    expectFieldValidationError(half, "providerProductId");
    expect(half.json().error.key).toBe("wallet.top_up_store_incomplete");
    expect(
      (
        await call("PATCH", "/tokens_10k", {
          providerKey: "probe_store",
          providerProductId: "sku.tokens",
        })
      ).statusCode,
    ).toBe(200);
    expect(await stored()).toMatchObject({ providerKey: "probe_store" });
    const cleared = await call("PATCH", "/tokens_10k", {
      providerKey: null,
      providerProductId: null,
    });
    expect(cleared.statusCode, cleared.body.slice(0, 300)).toBe(200);
    expect(await stored()).toMatchObject({ providerKey: null, providerProductId: null });
  });

  it("🔴 AC6 — sold only by payment, it cannot be switched on where nobody takes payments", async () => {
    const res = await call("POST", "/", { ...BODY, soldByPayment: true, enabled: true }, bare);
    expectFieldValidationError(res, "enabled");
    expect(res.json().error.key).toBe("wallet.top_up_product_unsellable");
    expect(await stored()).toBeNull();
    // With a store that is connected it is, by the store.
    const withStore = await call(
      "POST",
      "/",
      {
        ...BODY,
        soldByPayment: true,
        enabled: true,
        providerKey: "probe_store",
        providerProductId: "sku.tokens",
      },
      bare,
    );
    expect(withStore.statusCode, withStore.body.slice(0, 300)).toBe(201);
    expect(withStore.json()).toMatchObject({ providerAvailable: true, paymentAvailable: false });
  });

  it("🔴 AC7 — under a floor of 50,000 for IRT, 49,999 IRT is refused at create and at edit, and a currency with no floor is accepted", async () => {
    await setting("wallet_top_up_min_price", JSON.stringify({ IRT: 50_000 }));

    const low = await call("POST", "/", { ...BODY, priceMinor: 49_999 });
    expectFieldValidationError(low, "priceMinor");
    expect(low.json().error.key).toBe("wallet.top_up_price_below_minimum");
    expect(low.json().error.message).toMatch(/minimum of \D*(50,000|500\.00)\D*$/);
    expect(await stored()).toBeNull();

    // At the floor it is accepted.
    expect((await call("POST", "/", BODY)).statusCode).toBe(201);
    const edit = await call("PATCH", "/tokens_10k", { priceMinor: 49_999 });
    expectFieldValidationError(edit, "priceMinor");
    expect(edit.json().error.key).toBe("wallet.top_up_price_below_minimum");
    expect(await stored()).toMatchObject({ priceMinor: 50_000 });

    // Moving a price INTO the floored currency is held to the floor too.
    expect(
      (
        await call("POST", "/", {
          ...BODY,
          key: "cheap",
          priceMinor: 1,
          priceCurrencyCode: "TKN",
        })
      ).statusCode,
      "a currency with no floor",
    ).toBe(201);
    expect(await stored("cheap")).toMatchObject({ priceMinor: 1, priceCurrencyCode: "TKN" });
    const moved = await call("PATCH", "/cheap", { priceCurrencyCode: "IRT" });
    expectFieldValidationError(moved, "priceMinor");
    expect(await stored("cheap")).toMatchObject({ priceCurrencyCode: "TKN" });

    // An edit that does not touch the price is not asked about the floor.
    await setting("wallet_top_up_min_price", JSON.stringify({ IRT: 60_000 }));
    fakeRedis.store.clear();
    expect((await call("PATCH", "/tokens_10k", { title: "Tokens" })).statusCode).toBe(200);
    expect(await stored()).toMatchObject({ title: "Tokens", priceMinor: 50_000 });
  });

  it("a floor that cannot be read as a map of currencies sets none", async () => {
    await setting("wallet_top_up_min_price", "50000");
    expect((await call("POST", "/", { ...BODY, priceMinor: 1 })).statusCode).toBe(201);
    await setting("wallet_top_up_min_price", '{"irt": 50000, "IRT": -1}');
    fakeRedis.store.clear();
    expect((await call("POST", "/", { ...BODY, key: "second", priceMinor: 1 })).statusCode).toBe(
      201,
    );
    expect(await stored("second")).toMatchObject({ priceMinor: 1 });
  });
});

/**
 * 🔒 One deposit, more than one payment (the review of M81, P2).
 *
 * `POST /me/payments` starts another attempt for a deposit that is still
 * open, so a deposit can have two. Three things were wrong with that: the
 * first attempt to end failed the DEPOSIT, so the second, once paid, credited
 * nothing; two attempts both paid credited once and said nothing of the
 * second payment; and a payer who cancelled and paid all the same was credited
 * nothing. Each case reads the ledger, because the deposit's status is not
 * what a person spends.
 */
describe("one deposit, more than one payment (review P2)", () => {
  beforeEach(async () => {
    await product();
  });

  /** A second attempt for a deposit that is still open, through the payer's own route. */
  async function secondAttempt(cookie: string, depositId: string) {
    const res = await app.inject({
      method: "POST",
      url: "/me/payments",
      headers: { cookie },
      payload: { payable: { kind: "wallet_deposit", id: depositId }, methodKey: METHOD.redirect },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { payment } = res.json() as { payment: { transactionId: string } };
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
    });
    return { transactionId: row.id, ref: row.providerRef as string };
  }
  const attemptRow = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
  const reviews = () =>
    notifyMock.notify.mock.calls
      .filter((call) => call[0] === "payments.needs_review")
      .map((call) => ({ payload: call[1] as Record<string, string>, options: call[2] as object }));

  it("🔴 P2b — a deposit with two open attempts: the first one ending does not close the deposit, and the second, paid, credits it", async () => {
    const first = await bought();
    const second = await secondAttempt(first.customer.cookie, first.deposit.depositId);
    expect(second.transactionId).not.toBe(first.transaction.id);

    fixtureGateway.cancel(first.ref);
    expect(await returnStatus(first.ref)).toBe("cancelled");

    expect(await attemptRow(first.transaction.id)).toMatchObject({ status: "CANCELLED" });
    // 🔒 The other attempt is still open, and so is what it pays for.
    expect(
      await depositRow(first.deposit.depositId),
      "the first attempt to end closed the deposit under the second",
    ).toMatchObject({ status: "PENDING" });

    fixtureGateway.pay(second.ref);
    expect(await returnStatus(second.ref)).toBe("paid");

    expect(await depositRow(first.deposit.depositId)).toMatchObject({ status: "PAID" });
    expect(await settled(first.walletId)).toBe(10_000);
    expect(await credits(first.walletId)).toHaveLength(1);
    expect(reviews()).toEqual([]);
  });

  it("P2b — the deposit is closed with its LAST open attempt, in the status that one ended in", async () => {
    const first = await bought();
    const second = await secondAttempt(first.customer.cookie, first.deposit.depositId);

    fixtureGateway.cancel(first.ref);
    expect(await returnStatus(first.ref)).toBe("cancelled");
    expect(await depositRow(first.deposit.depositId)).toMatchObject({ status: "PENDING" });
    fixtureGateway.decline(second.ref);
    expect(await returnStatus(second.ref)).toBe("failed");

    expect(await depositRow(first.deposit.depositId)).toMatchObject({ status: "FAILED" });
    expect(await settled(first.walletId)).toBe(0);
  });

  it("🔴 P2c — both attempts of one deposit are paid: one credit, and the second payment is confirmed, marked `payments.not_applied` and told to the operators once", async () => {
    const first = await bought();
    const second = await secondAttempt(first.customer.cookie, first.deposit.depositId);

    fixtureGateway.pay(first.ref);
    expect(await returnStatus(first.ref)).toBe("paid");
    vi.clearAllMocks();
    fixtureGateway.pay(second.ref);
    // The money arrived and bought nothing: the browser is not told "paid".
    expect(await returnStatus(second.ref)).toBe("failed");

    // 💰 One deposit is one credit.
    expect(await settled(first.walletId)).toBe(10_000);
    expect(await credits(first.walletId)).toEqual([
      { amountMinor: 10_000, idempotencyKey: `deposit:${first.deposit.depositId}` },
    ]);
    expect(await attemptRow(first.transaction.id)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: null,
    });
    // The gateway holds the second 50,000 IRT: recorded as received, and an operator's.
    expect(await attemptRow(second.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0]?.payload).toMatchObject({
      transactionId: second.transactionId,
      flag: "payments.not_applied",
      reason: "The top-up was already credited by another payment.",
      kind: "wallet_deposit",
      amountMinor: "50000",
      currency: "IRT",
      status: "CONFIRMED",
    });
    // The wallet's own notice is for a credit, and there was no second one.
    expect(notifyMock.notify.mock.calls.filter((call) => call[0] === "wallet.credited")).toEqual(
      [],
    );

    // The same return again: nothing more is credited and nobody is told twice.
    expect(await returnStatus(second.ref)).toBe("failed");
    expect(await settled(first.walletId)).toBe(10_000);
    expect(reviews()).toHaveLength(1);

    // The operator finds it by its mark.
    const admin = await reviewer();
    const queue = await app.inject({
      method: "GET",
      url: "/admin/payments/transactions?opsFlag=payments.not_applied",
      headers: { cookie: admin.cookie },
    });
    expect(queue.statusCode, queue.body.slice(0, 300)).toBe(200);
    expect(
      (queue.json() as { transactions: { id: string }[] }).transactions.map((row) => row.id),
    ).toEqual([second.transactionId]);
  });

  it("🔴 P2a — the payer cancels the payment and pays at the gateway all the same: the deposit that was closed with it is credited, once", async () => {
    const { customer, walletId, deposit, transaction, ref } = await bought();
    const cancelled = await app.inject({
      method: "POST",
      url: `/me/payments/${transaction.id}/cancel`,
      headers: { cookie: customer.cookie },
    });
    expect(cancelled.statusCode, cancelled.body.slice(0, 300)).toBe(200);
    expect(await depositRow(deposit.depositId)).toMatchObject({ status: "CANCELLED" });

    fixtureGateway.pay(ref);
    expect(await returnStatus(ref)).toBe("paid");
    expect(await returnStatus(ref)).toBe("paid");

    expect(await attemptRow(transaction.id)).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    expect(
      await depositRow(deposit.depositId),
      "the gateway holds the money and the wallet was credited nothing",
    ).toMatchObject({ status: "PAID" });
    expect(await settled(walletId)).toBe(10_000);
    expect(await credits(walletId)).toHaveLength(1);
    expect(reviews()).toEqual([]);
  });
});
