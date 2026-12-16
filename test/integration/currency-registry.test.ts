import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M29 T29.1 — the currency registry: cached whole, invalidated on write, and
 * never falling back to a hardcoded currency. The cache-hit assertion is the
 * performance NFR (a money read must not query per request), and the
 * "no silent EUR" assertions are the correctness one.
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
const { buildPriceContext } = await import("../../src/services/catalog/price.service.js");
const { resolvePrice } = await import("../../src/services/catalog/price-resolver.js");
const {
  bustCurrencyCache,
  editCurrency,
  getCurrency,
  getDefaultCurrency,
  isActiveCurrency,
  listActiveCurrencies,
  recordExchangeRate,
  saveCurrency,
} = await import("../../src/services/currency/currency.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function makeCurrency(
  code: string,
  overrides: Partial<{
    minorUnit: number;
    isDefault: boolean;
    isActive: boolean;
    symbol: string;
  }> = {},
) {
  return prisma.currency.create({
    data: {
      code,
      name: code,
      symbol: overrides.symbol ?? code,
      minorUnit: overrides.minorUnit ?? 2,
      isDefault: overrides.isDefault ?? false,
      isActive: overrides.isActive ?? true,
    },
  });
}

describe("currency registry (M29 T29.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustCurrencyCache();
  });
  afterEach(async () => {
    await bustCurrencyCache();
  });

  it("resolves an active currency by code, case-insensitively", async () => {
    await makeCurrency("EUR", { isDefault: true, symbol: "€" });
    const eur = await getCurrency("eur");
    expect(eur).toMatchObject({ code: "EUR", minorUnit: 2, symbol: "€" });
    expect(await isActiveCurrency("EUR")).toBe(true);
  });

  it("raises rather than falling back to a hardcoded currency", async () => {
    await makeCurrency("EUR", { isDefault: true });
    await expect(getCurrency("USD")).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "currency.not_found",
    });
    // A deactivated currency is not resolvable either — it is not "just hidden".
    await makeCurrency("GBP", { isActive: false });
    await bustCurrencyCache();
    await expect(getCurrency("GBP")).rejects.toMatchObject({ messageKey: "currency.not_found" });
    expect(await isActiveCurrency("GBP")).toBe(false);
  });

  it("reports a missing default instead of guessing one", async () => {
    await makeCurrency("EUR");
    await expect(getDefaultCurrency()).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "currency.no_default",
    });
  });

  it("keeps exactly one default currency when another is promoted", async () => {
    await makeCurrency("EUR", { isDefault: true });
    await makeCurrency("USD");
    await editCurrency("USD", { isDefault: true });

    const defaults = await prisma.currency.findMany({ where: { isDefault: true } });
    expect(defaults.map((c) => c.code)).toEqual(["USD"]);
    expect((await getDefaultCurrency()).code).toBe("USD");
  });

  it("promotes a default through an upsert in the same transaction", async () => {
    await makeCurrency("EUR", { isDefault: true });
    await saveCurrency("jpy", { name: "Japanese yen", symbol: "¥", minorUnit: 0, isDefault: true });

    const defaults = await prisma.currency.findMany({ where: { isDefault: true } });
    expect(defaults.map((c) => c.code)).toEqual(["JPY"]);
    expect((await getCurrency("JPY")).minorUnit).toBe(0);
  });

  it("lists active currencies only, in display order", async () => {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true, sortOrder: 0 },
    });
    await prisma.currency.create({
      data: { code: "USD", name: "US dollar", symbol: "$", sortOrder: 1 },
    });
    await prisma.currency.create({
      data: { code: "GBP", name: "Pound", symbol: "£", sortOrder: 2, isActive: false },
    });

    expect((await listActiveCurrencies()).map((c) => c.code)).toEqual(["EUR", "USD"]);
  });

  it("serves repeated reads from cache — no query per request", async () => {
    await makeCurrency("EUR", { isDefault: true });
    await bustCurrencyCache();

    const realFindMany = prisma.currency.findMany.bind(prisma.currency);
    let loads = 0;
    prisma.currency.findMany = ((args: unknown) => {
      loads += 1;
      return realFindMany(args as never);
    }) as typeof prisma.currency.findMany;

    try {
      for (let i = 0; i < 25; i += 1) await getCurrency("EUR");
    } finally {
      prisma.currency.findMany = realFindMany as typeof prisma.currency.findMany;
    }
    expect(loads).toBe(1);
  });

  it("busts the cache on a write so the next read is fresh", async () => {
    await makeCurrency("EUR", { isDefault: true, symbol: "€" });
    expect((await getCurrency("EUR")).symbol).toBe("€");

    await editCurrency("EUR", { symbol: "EUR" });
    expect((await getCurrency("EUR")).symbol).toBe("EUR");
  });

  /**
   * 🔴 These used to drive `convertForDisplay`, which #980 deleted: it answered
   * "no rate?" with `null` while the live path answers with the real amount in
   * the base currency, and two documented answers to one question is the defect.
   * The scenarios moved rather than went, because effective-dating, the
   * minor-unit difference and the unknown-currency refusal are properties of
   * the SHOP — a function being deleted does not make them stop mattering, and
   * deleting the tests with the function is how a repair loses coverage quietly.
   */
  describe("display conversion — through the path that actually runs", () => {
    const AT = new Date("2026-09-01T00:00:00Z");

    beforeEach(async () => {
      await makeCurrency("EUR", { isDefault: true, symbol: "€" });
      await makeCurrency("USD", { symbol: "$" });
      await makeCurrency("JPY", { minorUnit: 0, symbol: "¥" });
      await bustCurrencyCache();
    });

    /** One €1 200.00 entry, priced by the live resolver in `code`. */
    async function priceIn(code: string) {
      const ctx = await buildPriceContext({ currency: code, at: AT });
      const price = resolvePrice({ price_cents: 120000 }, [], ctx);
      return { ctx, price };
    }

    it("uses the newest rate already in effect, flags it approximate and dates it", async () => {
      await recordExchangeRate({
        fromCode: "EUR",
        toCode: "USD",
        rate: "1.0000",
        effectiveAt: new Date("2026-01-01T00:00:00Z"),
      });
      await recordExchangeRate({
        fromCode: "EUR",
        toCode: "USD",
        rate: "1.0856",
        effectiveAt: new Date("2026-06-01T00:00:00Z"),
      });
      // A staged future rate must NOT be picked up yet.
      await recordExchangeRate({
        fromCode: "EUR",
        toCode: "USD",
        rate: "9.9999",
        effectiveAt: new Date("2099-01-01T00:00:00Z"),
      });

      const { price } = await priceIn("USD");
      expect(price?.amountMinor).toBe(130272);
      expect(price?.currency.code).toBe("USD");
      expect(price?.source).toBe("converted");
      expect(price?.approximate).toBe(true);
      // 🔴 The whole of #980: which observation this number came from. Without
      // it a price converted at a two-year-old rate looks exactly like one
      // converted this morning, and no maximum age exists to rule the first out.
      expect(price?.rateUsedAt?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
      // And what the shop would actually charge is unchanged by any of it.
      expect(price?.transactionCurrency.code).toBe("EUR");
    });

    it("honors a minor-unit difference in the conversion", async () => {
      // Dated, not defaulted: `recordExchangeRate` with no `effectiveAt` stamps
      // NOW, and a read dated earlier would correctly find no rate in effect.
      await recordExchangeRate({
        fromCode: "EUR",
        toCode: "JPY",
        rate: "160",
        effectiveAt: new Date("2026-01-01T00:00:00Z"),
      });
      const { price } = await priceIn("JPY");
      expect(price?.amountMinor).toBe(192000); // ¥192,000, not ¥19,200,000
    });

    it("shows the real price in the base currency when no rate exists — never a zero or a guess", async () => {
      const { price } = await priceIn("USD");
      expect(price?.amountMinor).toBe(120000);
      expect(price?.currency.code).toBe("EUR");
      expect(price?.source).toBe("base");
      // Not approximate, because nothing was approximated — and no date,
      // because no rate was used. The absence is the honest answer.
      expect(price?.approximate).toBeUndefined();
      expect(price?.rateUsedAt).toBeUndefined();
    });

    it("passes an amount through when the target is the base currency", async () => {
      const { price } = await priceIn("EUR");
      expect(price?.amountMinor).toBe(120000);
      expect(price?.source).toBe("base");
      expect(price?.rateUsedAt).toBeUndefined();
    });

    it("rejects an unknown target currency", async () => {
      await expect(buildPriceContext({ currency: "XXX", at: AT })).rejects.toMatchObject({
        messageKey: "currency.not_found",
      });
    });
  });

  it("seeds EUR as the default and is idempotent", async () => {
    await syncReference(baseCurrency);
    await syncReference(baseCurrency);

    const rows = await prisma.currency.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      code: "EUR",
      symbol: "€",
      minorUnit: 2,
      isDefault: true,
      isActive: true,
    });
  });

  it("never overwrites an operator's edits on a re-seed", async () => {
    await syncReference(baseCurrency);
    await editCurrency("EUR", { symbol: "EUR", roundingMode: "HALF_EVEN" });
    await syncReference(baseCurrency);

    const row = await prisma.currency.findUniqueOrThrow({ where: { code: "EUR" } });
    expect(row.symbol).toBe("EUR");
    expect(row.roundingMode).toBe("HALF_EVEN");
  });
});
