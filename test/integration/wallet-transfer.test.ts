import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.17e — moving money between a customer's wallets. Proves a same-currency
 * transfer conserves value exactly; a cross-currency move CONVERTS at the rate in
 * effect (snapshotted onto both legs) and charges the configured fee; and the
 * ledger's funds check still forbids an overdraw. No money is created.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const walletRepo = await import("../../src/repositories/wallet/wallet.repository.js");

describe("wallet transfers & conversions (T29.17e)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  });

  async function setConversionFee(percent: number) {
    await prisma.contentType.upsert({
      where: { key: "product" },
      update: {
        config: { sale: { enabled: true, values: { wallet_conversion_fee_percent: percent } } },
      },
      create: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { wallet_conversion_fee_percent: percent } } },
      },
    });
    await bustSaleRules("product");
  }

  async function makeCustomer(email = "buyer@x.com") {
    const user = await prisma.user.create({ data: { email } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    return { user, cookie };
  }

  async function makeWallet(userId: string, currencyCode: string, creditMinor = 0) {
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: userId,
      currencyCode,
      code: `main-${currencyCode.toLowerCase()}-${Math.random().toString(36).slice(2)}`,
      title: `${currencyCode} wallet`,
    });
    if (creditMinor > 0) {
      await walletRepo.appendEntry({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: creditMinor,
        kind: "ADMIN_ADJUST",
        reason: "seed",
      });
    }
    return wallet;
  }

  const settledOf = async (walletId: string) =>
    (await walletRepo.getWalletSummary(walletId))?.settledMinor ?? -1;

  const transfer = (cookie: string, fromId: string, body: InjectBody) =>
    app.inject({
      method: "POST",
      url: `/me/wallets/${fromId}/transfers`,
      headers: { cookie },
      payload: body,
    });

  it("same-currency transfer conserves value exactly", async () => {
    const { user, cookie } = await makeCustomer();
    const from = await makeWallet(user.id, "EUR", 50000);
    const to = await makeWallet(user.id, "EUR", 0);

    const res = await transfer(cookie, from.id, { toWalletId: to.id, amountMinor: 20000 });
    expect(res.statusCode).toBe(201);
    expect(res.json().conversion).toBeNull();
    expect(await settledOf(from.id)).toBe(30000);
    expect(await settledOf(to.id)).toBe(20000);
  });

  it("cross-currency converts at the rate in effect, snapshotting it on both legs", async () => {
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "1.1", effectiveAt: new Date("2026-01-01") },
    });
    const { user, cookie } = await makeCustomer("fx@x.com");
    const eur = await makeWallet(user.id, "EUR", 50000);
    const usd = await makeWallet(user.id, "USD", 0);

    const res = await transfer(cookie, eur.id, { toWalletId: usd.id, amountMinor: 10000 });
    expect(res.statusCode).toBe(201);
    const conv = res.json().conversion;
    expect(conv.rate).toBe("1.1");
    expect(conv.feeMinor).toBe(0);
    expect(conv.creditedMinor).toBe(11000); // €100 → $110
    // The source lost exactly the principal; the destination gained the converted sum.
    expect(await settledOf(eur.id)).toBe(40000);
    expect(await settledOf(usd.id)).toBe(11000);
    // The rate is recorded on the ledger legs for later explanation.
    const legs = await prisma.walletLedgerEntry.findMany({
      where: { exchangeRate: { not: null } },
    });
    expect(legs).toHaveLength(2);
    expect(legs.every((l) => l.exchangeRate?.toString() === "1.1")).toBe(true);
  });

  it("charges the configured conversion fee on top of the principal", async () => {
    await setConversionFee(2);
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "1.1", effectiveAt: new Date("2026-01-01") },
    });
    const { user, cookie } = await makeCustomer("fee@x.com");
    const eur = await makeWallet(user.id, "EUR", 50000);
    const usd = await makeWallet(user.id, "USD", 0);

    const res = await transfer(cookie, eur.id, { toWalletId: usd.id, amountMinor: 10000 });
    expect(res.statusCode).toBe(201);
    const conv = res.json().conversion;
    expect(conv.feeMinor).toBe(200); // 2% of €100
    expect(conv.debitedMinor).toBe(10200);
    expect(conv.creditedMinor).toBe(11000);
    expect(await settledOf(eur.id)).toBe(50000 - 10200);
    expect(await settledOf(usd.id)).toBe(11000);
  });

  it("refuses wrong-owner (404), same wallet (422), missing rate (422) and overdraw (409)", async () => {
    const { user, cookie } = await makeCustomer("neg@x.com");
    const eur = await makeWallet(user.id, "EUR", 5000);
    const usd = await makeWallet(user.id, "USD", 0);

    // Someone else's destination wallet → 404.
    const other = await makeCustomer("stranger@x.com");
    const othersUsd = await makeWallet(other.user.id, "USD", 0);
    expect(
      (await transfer(cookie, eur.id, { toWalletId: othersUsd.id, amountMinor: 1000 })).statusCode,
    ).toBe(404);

    // Source === destination → 422.
    expect(
      (await transfer(cookie, eur.id, { toWalletId: eur.id, amountMinor: 1000 })).statusCode,
    ).toBe(422);

    // No EUR→USD rate configured → 422.
    expect(
      (await transfer(cookie, eur.id, { toWalletId: usd.id, amountMinor: 1000 })).statusCode,
    ).toBe(422);

    // More than the balance (same currency) → 409.
    const eur2 = await makeWallet(user.id, "EUR", 0);
    expect(
      (await transfer(cookie, eur.id, { toWalletId: eur2.id, amountMinor: 999999 })).statusCode,
    ).toBe(409);
  });
});
