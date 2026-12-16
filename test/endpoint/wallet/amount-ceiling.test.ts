import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectFieldValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
// What the operators are told is read from the call (review P4): a notice is
// delivered only where an instance routes it, which is not this file's subject.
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
const { seedCurrency, setFeature, makeCustomer, makeAdmin, provisionWallet, creditWallet } =
  await import("./_fixtures.js");
const { placeHold, findWalletMismatches } =
  await import("../../../src/repositories/wallet/wallet.repository.js");
const { ValidationError } = await import("../../../src/utils/app-error.js");
const { createTopUpProduct, updateTopUpProduct } =
  await import("../../../src/services/wallet/wallet-top-up.service.js");
const { defineModule } = await import("../../../src/modules/define.js");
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

type Customer = import("./_fixtures.js").Customer;

/**
 * Where a balance stops (M81 T81.1 AC4, T81.10 AC5).
 *
 * Every amount is a 32-bit integer of a currency's minor units, so a balance
 * ends at 2,147,483,647. In a currency with no minor unit and a low value that
 * is a number a real instance reaches. T81.1 ran what happened past it: the
 * database refused the write and the person was answered with a 500. This file
 * was that characterisation; since T81.10 it holds the refusal that replaced
 * it. An amount past the ceiling, and an amount that fits and would leave a
 * balance past it, are both 422 `wallet.amount_too_large`, asked before the
 * write, at each door an amount comes in by.
 */
const CEILING = 2_147_483_647;

describe("POST /admin/wallets/{id}/adjust — an amount past what a balance can hold (T81.10)", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    // Every first-party module, and a gateway for the one case that pays.
    app = await buildApp({
      modules: ["content", "wallet", "payments", "commerce", "engagement", probeGateways],
    });
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedCurrency();
    await setFeature("wallet", true);
    fixtureGateway.reset();
    notifyMock.notify.mockClear();
  });

  const tooLarge = (res: Awaited<ReturnType<typeof creditWallet>>, field: string) => {
    const envelope = expectFieldValidationError(res, field);
    expect(envelope.key).toBe("wallet.amount_too_large");
  };

  /** The rows a refusal must leave as they were. */
  const written = async (walletId: string) => ({
    entries: await prisma.walletLedgerEntry.count({ where: { walletId } }),
    deposits: await prisma.walletDeposit.count({ where: { walletId } }),
    holds: await prisma.walletHold.count({ where: { walletId } }),
    balanceMinor: (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balanceMinor,
  });

  /** A person whose wallet holds the last amount that fits. */
  async function full(email = "rich@example.com") {
    const customer: Customer = await makeCustomer(app, email);
    const admin = await makeAdmin(app, `root-of-${email}`);
    const wallet = await provisionWallet(app, customer);
    const fits = await creditWallet(app, admin.cookie, wallet.id, CEILING);
    expect(fits.statusCode).toBe(200);
    expect(fits.json().wallet.balanceMinor).toBe(CEILING);
    return { customer, admin, walletId: wallet.id };
  }

  it("AC5 — the last amount that fits is credited; a credit that would take the balance to 2,147,483,648 is 422 wallet.amount_too_large and nothing is written", async () => {
    const { admin, walletId } = await full();

    // The amount fits; the balance it would leave does not.
    tooLarge(await creditWallet(app, admin.cookie, walletId, 1), "amountMinor");

    expect(await written(walletId)).toEqual({
      entries: 1,
      deposits: 0,
      holds: 0,
      balanceMinor: CEILING,
    });
    expect(await findWalletMismatches(10)).toEqual([]);
  });

  it("AC5 — an amount that is itself past the ceiling is the same refusal, on an empty wallet too", async () => {
    const customer = await makeCustomer(app, "empty@example.com");
    const admin = await makeAdmin(app);
    const wallet = await provisionWallet(app, customer);

    tooLarge(await creditWallet(app, admin.cookie, wallet.id, CEILING + 1), "amountMinor");

    expect(await written(wallet.id)).toEqual({
      entries: 0,
      deposits: 0,
      holds: 0,
      balanceMinor: 0,
    });
  });

  it("AC5 — a debit is not stopped by the ceiling: a full wallet can still be spent from", async () => {
    const { admin, walletId } = await full();

    const res = await app.inject({
      method: "POST",
      url: `/admin/wallets/${walletId}/adjust`,
      headers: { cookie: admin.cookie },
      payload: { direction: "DEBIT", amountMinor: 1, reason: "test debit" },
    });

    expect(res.statusCode).toBe(200);
    expect((await written(walletId)).balanceMinor).toBe(CEILING - 1);
  });

  it("AC5 — a debit of more than the ceiling is told the amount is too large, not that funds are short", async () => {
    // No balance covers it, so the funds check would refuse it as well. The
    // answer says which of the two is wrong with the request.
    const { admin, walletId } = await full();

    const res = await app.inject({
      method: "POST",
      url: `/admin/wallets/${walletId}/adjust`,
      headers: { cookie: admin.cookie },
      payload: { direction: "DEBIT", amountMinor: CEILING + 1, reason: "test debit" },
    });

    tooLarge(res, "amountMinor");
    expect(await written(walletId)).toMatchObject({ entries: 1, balanceMinor: CEILING });
  });

  it("AC5 — a product's credit and price are held to the ceiling where a product is saved, for a caller with no schema in the path", async () => {
    const product = {
      key: "too_much",
      creditMinor: 100,
      currencyCode: "EUR",
      priceMinor: 100,
    };
    const refusal = { statusCode: 422, messageKey: "wallet.amount_too_large" };

    await expect(
      createTopUpProduct({ ...product, creditMinor: CEILING + 1 }),
    ).rejects.toMatchObject({ ...refusal, fields: { creditMinor: "wallet.amount_too_large" } });
    await expect(createTopUpProduct({ ...product, priceMinor: CEILING + 1 })).rejects.toMatchObject(
      {
        ...refusal,
        fields: { priceMinor: "wallet.amount_too_large" },
      },
    );
    expect(await prisma.walletTopUpProduct.count()).toBe(0);

    await createTopUpProduct(product);
    await expect(
      updateTopUpProduct("too_much", { creditMinor: CEILING + 1 }),
    ).rejects.toMatchObject(refusal);
    await expect(updateTopUpProduct("too_much", { priceMinor: CEILING + 1 })).rejects.toMatchObject(
      refusal,
    );
    expect(
      await prisma.walletTopUpProduct.findUniqueOrThrow({ where: { key: "too_much" } }),
    ).toMatchObject({ creditMinor: 100, priceMinor: 100 });
  });

  it("AC5 — a top-up of a free amount the wallet could not be credited with is refused before a deposit is opened", async () => {
    const { customer, walletId } = await full();
    const deposit = (amountMinor: number) =>
      app.inject({
        method: "POST",
        url: `/me/wallets/${walletId}/deposits`,
        headers: { cookie: customer.cookie },
        payload: { amountMinor },
      });

    tooLarge(await deposit(1), "amountMinor");
    tooLarge(await deposit(CEILING + 1), "amountMinor");

    expect((await written(walletId)).deposits).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("AC5 — a top-up product whose credit the wallet could not take is refused before a deposit is opened", async () => {
    const { customer, walletId } = await full();
    await prisma.setting.create({
      data: {
        key: "wallet_deposit_mode",
        group: "wallet",
        label: "wallet_deposit_mode",
        type: "TEXT",
        value: "both",
      },
    });
    await prisma.walletTopUpProduct.create({
      data: {
        key: "credit_1",
        title: "One more",
        creditMinor: 1,
        currencyCode: "EUR",
        priceMinor: 100,
        priceCurrencyCode: "EUR",
        soldByPayment: true,
        enabled: true,
      },
    });

    const res = await app.inject({
      method: "POST",
      url: `/me/wallets/${walletId}/deposits`,
      headers: { cookie: customer.cookie },
      payload: { productKey: "credit_1", methodKey: "any_method" },
    });

    tooLarge(res, "productKey");
    expect((await written(walletId)).deposits).toBe(0);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("AC5 — a transfer into a wallet it would overfill is refused whole: the source keeps what it had", async () => {
    const { customer, admin, walletId } = await full();
    const opened = await app.inject({
      method: "POST",
      url: "/admin/wallets",
      headers: { cookie: admin.cookie },
      payload: { ownerUserId: customer.id, currencyCode: "EUR", title: "Second", code: "SECOND" },
    });
    expect(opened.statusCode, opened.body.slice(0, 200)).toBe(201);
    const second = (opened.json() as { wallet: { id: string } }).wallet.id;
    expect(second).not.toBe(walletId);
    expect((await creditWallet(app, admin.cookie, second, 500)).statusCode).toBe(200);

    const res = await app.inject({
      method: "POST",
      url: `/me/wallets/${second}/transfers`,
      headers: { cookie: customer.cookie },
      payload: { toWalletId: walletId, amountMinor: 1 },
    });

    tooLarge(res, "amountMinor");
    // Both legs are one transaction: the debit did not survive the credit's refusal.
    expect(await written(second)).toMatchObject({ entries: 1, balanceMinor: 500 });
    expect(await written(walletId)).toMatchObject({ entries: 1, balanceMinor: CEILING });
    expect(await findWalletMismatches(10)).toEqual([]);
  });

  it("AC5 — a hold past the ceiling is the same refusal, and places nothing", async () => {
    const { walletId } = await full();

    const refused = await placeHold({ walletId, amountMinor: CEILING + 1 }).catch(
      (error: unknown) => error,
    );

    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused).toMatchObject({ statusCode: 422, messageKey: "wallet.amount_too_large" });
    expect((await written(walletId)).holds).toBe(0);
  });

  it("AC5, review P4 — a balance that grew past the room a paid top-up needs stops the credit at the ledger: nothing is written, the payment is marked for an operator and they are told, and it is credited once there is room", async () => {
    // The check at the start is of the balance at the start. This is the case
    // it cannot see: the deposit fitted when it was opened, and does not when
    // the money arrives.
    const customer = await makeCustomer(app, "late@example.com");
    const admin = await makeAdmin(app);
    const wallet = await provisionWallet(app, customer);
    await setFeature("payments", true);
    await prisma.paymentMethod.create({
      data: { key: "pay_gateway", title: "Gateway", providerKey: REDIRECT_PROVIDER_KEY },
    });
    expect((await creditWallet(app, admin.cookie, wallet.id, CEILING - 500)).statusCode).toBe(200);

    const started = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: customer.cookie },
      payload: { amountMinor: 500, methodKey: "pay_gateway" },
    });
    expect(started.statusCode, started.body.slice(0, 300)).toBe(201);
    const { deposit, payment } = started.json() as {
      deposit: { depositId: string };
      payment: { transactionId: string };
    };
    const attempt = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
    });
    const ref = attempt.providerRef as string;
    const comeBack = () =>
      app.inject({ method: "GET", url: `/payments/return/${REDIRECT_PROVIDER_KEY}?ref=${ref}` });
    const alerts = () =>
      notifyMock.notify.mock.calls.filter(([event]) => event === "payments.needs_review");

    // The wallet fills up while the payer is at the gateway.
    expect((await creditWallet(app, admin.cookie, wallet.id, 1)).statusCode).toBe(200);
    fixtureGateway.pay(ref);
    const back = await comeBack();

    // The credit and the payment's status are one transaction: neither is written.
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }),
    ).toMatchObject({ status: "PENDING", creditedEntryId: null });
    expect(await written(wallet.id)).toMatchObject({ entries: 2, balanceMinor: CEILING - 499 });
    expect(await findWalletMismatches(10)).toEqual([]);
    // 🔒 And the money at the gateway is not left for whoever reads the log
    // (review P4). The attempt is as it was, as for a mismatch, and carries
    // the mark, written OUTSIDE the transaction that rolled back; the
    // operators are told.
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({ status: "PENDING", confirmedAt: null, opsFlag: "payments.apply_refused" });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]?.[1]).toMatchObject({
      transactionId: attempt.id,
      flag: "payments.apply_refused",
      status: "PENDING",
      kind: "wallet_deposit",
      amountMinor: "500",
    });
    expect(String((alerts()[0]?.[1] as { reason: string }).reason)).toContain(
      "wallet.amount_too_large",
    );
    // A person in a browser is sent to the instance's failure page, with the
    // payment named: not handed the ledger's refusal as JSON, and not "paid".
    expect(back.statusCode, back.body.slice(0, 300)).toBe(303);
    const location = new URL(String(back.headers.location));
    expect(location.searchParams.get("status")).toBe("failed");
    expect(location.searchParams.get("payment")).toBe(attempt.id);

    // The same return again while the wallet is full: refused again, one alert.
    expect(new URL(String((await comeBack()).headers.location)).searchParams.get("status")).toBe(
      "failed",
    );
    expect(alerts()).toHaveLength(1);
    expect(await written(wallet.id)).toMatchObject({ entries: 2 });

    // The person spends, and the confirmation comes again: it is applied,
    // once, and the mark is taken off.
    const spent = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: admin.cookie },
      payload: { direction: "DEBIT", amountMinor: 1_000, reason: "a purchase" },
    });
    expect(spent.statusCode, spent.body.slice(0, 300)).toBe(200);
    expect(new URL(String((await comeBack()).headers.location)).searchParams.get("status")).toBe(
      "paid",
    );
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: attempt.id } }),
    ).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    expect(
      await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.depositId } }),
    ).toMatchObject({ status: "PAID" });
    expect(await written(wallet.id)).toMatchObject({ entries: 4, balanceMinor: CEILING - 999 });
    expect(await findWalletMismatches(10)).toEqual([]);
  });
});
