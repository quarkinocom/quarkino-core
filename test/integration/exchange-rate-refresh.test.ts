import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M29 T29.5 — keeping display rates fresh.
 *
 * Two guarantees drive these cases: a provider outage must leave the previous
 * rates in force (never a blank or a guess), and staleness must be *visible*
 * rather than silently shown as a current conversion.
 */

// The one in-memory Redis stand-in (#664) — the hand-rolled double here omitted
// `scan`, and a bust that calls it is swallowed by the cache's `catch {}`.
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { findStaleRatePairs, getRateProvider, refreshExchangeRates } =
  await import("../../src/services/currency/rates/refresh.service.js");

const FEED = `<Cube currency='USD' rate='1.0856'/><Cube currency='JPY' rate='163.21'/>`;

async function useProvider(key: string) {
  await prisma.setting.upsert({
    where: { key: "exchange_rate_provider" },
    update: { value: key },
    create: {
      key: "exchange_rate_provider",
      group: "commerce",
      label: "Exchange-rate source",
      type: "SELECT",
      value: key,
    },
  });
}

async function addCurrency(code: string, minorUnit = 2) {
  await prisma.currency.create({ data: { code, name: code, symbol: code, minorUnit } });
  await bustCurrencyCache();
}

describe("exchange-rate refresh (M29 T29.5)", () => {
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustCurrencyCache();
    await syncReference(baseCurrency);
    vi.restoreAllMocks();
  });
  afterEach(async () => {
    await bustCurrencyCache();
    vi.restoreAllMocks();
  });

  it("defaults to manual — an instance never depends on a third party to price", async () => {
    expect((await getRateProvider()).key).toBe("manual");
    await addCurrency("USD");

    const result = await refreshExchangeRates();
    expect(result).toEqual({ provider: "manual", written: 0 });
    expect(await prisma.exchangeRate.count()).toBe(0);
  });

  it("falls back to manual for an unknown provider key rather than failing", async () => {
    await useProvider("does-not-exist");
    expect((await getRateProvider()).key).toBe("manual");
  });

  it("appends one observation per active pair from the configured provider", async () => {
    await addCurrency("USD");
    await addCurrency("JPY", 0);
    await useProvider("ecb");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(FEED, { status: 200 }))),
    );

    const result = await refreshExchangeRates();
    expect(result).toMatchObject({ provider: "ecb", written: 2 });

    const rows = await prisma.exchangeRate.findMany({ orderBy: { toCode: "asc" } });
    expect(rows.map((r) => [r.fromCode, r.toCode, r.source])).toEqual([
      ["EUR", "JPY", "ecb"],
      ["EUR", "USD", "ecb"],
    ]);
    expect(rows.find((r) => r.toCode === "USD")?.rate.toString()).toBe("1.0856");
  });

  it("keeps the previous rates in force when the provider fails", async () => {
    await addCurrency("USD");
    await prisma.exchangeRate.create({
      data: { fromCode: "EUR", toCode: "USD", rate: "1.05", effectiveAt: new Date() },
    });
    await useProvider("ecb");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );

    const result = await refreshExchangeRates();
    expect(result.written).toBe(0);
    expect(result.error).toContain("network down");

    const rows = await prisma.exchangeRate.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.rate.toString()).toBe("1.05"); // untouched, not blanked
  });

  it("treats a non-OK response as a failure, not as an empty rate set", async () => {
    await addCurrency("USD");
    await useProvider("ecb");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("nope", { status: 503 }))),
    );

    const result = await refreshExchangeRates();
    expect(result.written).toBe(0);
    expect(result.error).toContain("503");
  });

  it("crosses through the feed's base when the instance prices in something else", async () => {
    await addCurrency("USD");
    // One default at a time, held by the database: the old one steps down first.
    await prisma.currency.update({ where: { code: "EUR" }, data: { isDefault: false } });
    await prisma.currency.update({ where: { code: "USD" }, data: { isDefault: true } });
    await bustCurrencyCache();
    await useProvider("ecb");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(FEED, { status: 200 }))),
    );

    await refreshExchangeRates();
    const eur = await prisma.exchangeRate.findFirst({ where: { fromCode: "USD", toCode: "EUR" } });
    // 1 USD = 1/1.0856 EUR — derived from the same publication, so exact.
    expect(Number(eur?.rate)).toBeCloseTo(1 / 1.0856, 8);
  });

  describe("staleness", () => {
    it("reports a pair that has no rate at all", async () => {
      await addCurrency("USD");
      expect(await findStaleRatePairs()).toEqual([
        { fromCode: "EUR", toCode: "USD", newestAt: null },
      ]);
    });

    it("reports a pair whose newest rate is older than the window", async () => {
      await addCurrency("USD");
      const old = new Date("2026-01-01T00:00:00Z");
      await prisma.exchangeRate.create({
        data: { fromCode: "EUR", toCode: "USD", rate: "1.05", effectiveAt: old },
      });

      const stale = await findStaleRatePairs(7, new Date("2026-08-18T00:00:00Z"));
      expect(stale).toEqual([{ fromCode: "EUR", toCode: "USD", newestAt: old }]);
    });

    it("says nothing about a pair inside the window", async () => {
      await addCurrency("USD");
      await prisma.exchangeRate.create({
        data: {
          fromCode: "EUR",
          toCode: "USD",
          rate: "1.05",
          effectiveAt: new Date("2026-08-17T00:00:00Z"),
        },
      });
      expect(await findStaleRatePairs(7, new Date("2026-08-18T00:00:00Z"))).toEqual([]);
    });

    it("has nothing to say when the instance has a single currency", async () => {
      expect(await findStaleRatePairs()).toEqual([]);
    });
  });
});
