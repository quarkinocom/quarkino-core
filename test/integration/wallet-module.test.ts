import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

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
const { asAdmin, asUser } = await import("../helpers/actors.js");
const { provisionAccount } = await import("../../src/services/auth/account-points.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");

/**
 * The wallet as a module of its own (M80 T80.2).
 *
 * An instance that is not a shop runs the kernel and the wallet and nothing
 * else: no content, no catalogue, no checkout. Everything a wallet is must work
 * there, and the one thing that needs a payment path must be absent rather than
 * broken. Every other wallet test in the suite runs with every module on, where
 * an import of commerce from the wallet would go unnoticed.
 */
describe("an instance of the kernel and the wallet", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyConfigCache();
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
  });

  it("gives a new account its wallet, credits it by an adjustment, and reads it back (AC1)", async () => {
    const user = await asUser(app);
    // The moment every door that creates an account calls; the wallet wraps it.
    await provisionAccount({ userId: user.id });
    const provisioned = await prisma.wallet.findMany({ where: { ownerUserId: user.id } });
    expect(provisioned).toHaveLength(1);
    const wallet = provisioned[0]!;

    const admin = await asAdmin(app);
    const adjusted = await app.inject({
      method: "POST",
      url: `/admin/wallets/${wallet.id}/adjust`,
      headers: { cookie: admin.cookie },
      payload: { direction: "CREDIT", amountMinor: 2_500, reason: "opening credit" },
    });
    expect(adjusted.statusCode, adjusted.body.slice(0, 200)).toBe(200);

    const read = await app.inject({
      method: "GET",
      url: "/me/wallets",
      headers: { cookie: user.cookie },
    });
    expect(read.statusCode).toBe(200);
    const [mine] = (read.json() as { wallets: Array<{ id: string; balanceMinor: number }> })
      .wallets;
    expect(mine).toMatchObject({ id: wallet.id, balanceMinor: 2_500 });
  });

  it("moves money between a customer's wallets, and charges nothing to convert", async () => {
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "2", effectiveAt: new Date("2026-01-01") },
    });
    await bustCurrencyConfigCache();
    const user = await asUser(app);
    const eur = await prisma.wallet.create({
      data: {
        ownerUserId: user.id,
        code: "main",
        title: "Main",
        currencyCode: "EUR",
        isDefault: true,
        balanceMinor: 1_000,
      },
    });
    await prisma.walletLedgerEntry.create({
      data: { walletId: eur.id, direction: "CREDIT", amountMinor: 1_000, kind: "ADMIN_ADJUST" },
    });
    const usd = await prisma.wallet.create({
      data: { ownerUserId: user.id, code: "usd", title: "Dollars", currencyCode: "USD" },
    });

    const moved = await app.inject({
      method: "POST",
      url: `/me/wallets/${eur.id}/transfers`,
      headers: { cookie: user.cookie },
      payload: { toWalletId: usd.id, amountMinor: 400 },
    });
    expect(moved.statusCode, moved.body.slice(0, 300)).toBe(201);
    // No module here has a rule for the fee, so the wallet's own answer stands: none.
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: usd.id } })).balanceMinor).toBe(
      800,
    );
    expect((await prisma.wallet.findUniqueOrThrow({ where: { id: eur.id } })).balanceMinor).toBe(
      600,
    );
  });

  it("has no top-up of a free amount to offer: that needs a payment path, and it is commerce's", async () => {
    const user = await asUser(app);
    await provisionAccount({ userId: user.id });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
    const res = await app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: user.cookie },
      payload: { amountMinor: 1_000 },
    });
    // The route is the wallet's since M80 T80.5, and says why it will not:
    // nobody here takes a payment. Nothing is opened for a refusal.
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain("wallet.deposit_amount_unavailable");
    expect(await prisma.walletDeposit.count()).toBe(0);
  });

  it("serves nothing of a shop", async () => {
    for (const url of ["/cart", "/admin/orders", "/content/pages"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
    }
  });
});

describe("an instance without the wallet (AC2)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["content"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("has no wallet route, and gives a new account none", async () => {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
    const user = await asUser(app);
    const admin = await asAdmin(app);
    for (const [url, cookie] of [
      ["/me/wallets", user.cookie],
      ["/admin/wallets", admin.cookie],
    ] as const) {
      const res = await app.inject({ method: "GET", url, headers: { cookie } });
      expect(res.statusCode, url).toBe(404);
    }
    await provisionAccount({ userId: user.id });
    expect(await prisma.wallet.count()).toBe(0);
  });
});

describe("an instance that ran the wallet as a part of commerce (AC7)", () => {
  const CONTEXT = { siteName: "Quarkino Demo", baseCurrency: "EUR", defaultLocale: "en" };
  // What such an instance wrote in `QUARKINO_MODULES`, before `wallet` was an id.
  const AS_WRITTEN = ["content", "commerce"];

  beforeEach(async () => resetDatabase());

  it("keeps its settings, its feature and its balances through the sync that moves them", async () => {
    const { syncReferenceData } = await import("../../src/data/reference/sync.js");
    const first = await syncReferenceData(prisma, { modules: AS_WRITTEN, context: CONTEXT });
    expect(first.failed).toEqual([]);

    // 1.0.0 recorded the wallet's settings under commerce's definition. Put the
    // ledger back the way that release left it.
    // It had two of them. The others are a later release's (M80 T80.3, T80.5,
    // T80.13; M81 T81.9) and are not there yet: the upgrade is what brings them.
    const NEWER = [
      "wallet_hold_max_age_minutes",
      "wallet_deposit_mode",
      "wallet_cafebazaar_package_name",
      "wallet_cafebazaar_api_secret",
      "wallet_top_up_min_price",
    ];
    await prisma.referenceDataLedger.deleteMany({
      where: { definition: "wallet.settings", rowKey: { in: NEWER } },
    });
    await prisma.setting.deleteMany({ where: { key: { in: NEWER } } });
    const moved = await prisma.referenceDataLedger.updateMany({
      where: { definition: "wallet.settings" },
      data: { definition: "commerce.settings", owner: "commerce" },
    });
    expect(moved.count).toBe(2);

    // And the operator made it theirs: the feature on, a second currency, money held.
    await prisma.setting.update({
      where: { key: "wallet_auto_currencies" },
      data: { value: "EUR,USD" },
    });
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    const user = await prisma.user.create({ data: { email: "holder@example.com" } });
    const wallet = await prisma.wallet.create({
      data: {
        ownerUserId: user.id,
        code: "main",
        title: "Main",
        currencyCode: "EUR",
        isDefault: true,
        balanceMinor: 700,
        ledger: { create: { direction: "CREDIT", amountMinor: 700, kind: "ADMIN_ADJUST" } },
      },
    });

    const upgraded = await syncReferenceData(prisma, { modules: AS_WRITTEN, context: CONTEXT });
    expect(upgraded.failed).toEqual([]);
    const walletSettings = upgraded.definitions.find((d) => d.definition === "wallet.settings")!;
    expect(walletSettings.owner).toBe("wallet");
    // Found, not created: the rows were there, and one of them is the operator's.
    // The one this release adds is the only one written.
    expect(walletSettings.created).toEqual(NEWER);
    expect(walletSettings.customised).toEqual(["wallet_auto_currencies"]);
    expect(walletSettings.unchanged).toEqual(["wallet_auto_provision"]);

    expect(
      (await prisma.setting.findUniqueOrThrow({ where: { key: "wallet_auto_currencies" } })).value,
    ).toBe("EUR,USD");
    expect((await prisma.featureFlag.findUniqueOrThrow({ where: { key: "wallet" } })).enabled).toBe(
      true,
    );
    const after = await prisma.wallet.findUniqueOrThrow({
      where: { id: wallet.id },
      include: { ledger: true },
    });
    expect(after.balanceMinor).toBe(700);
    expect(after.ledger.map((entry) => entry.amountMinor)).toEqual([700]);
  });
});
