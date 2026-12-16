import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { convertSpend } = await import("../../src/services/currency/spend-conversion.js");
const { describeUnconvertible } = await import("../../src/lib/money/spend.js");

/**
 * The one place a metered ledger's spend becomes money (M68 T68.3, #686).
 *
 * The alert and the report both call this, which is what makes them agree
 * (#686 AC 4, AC 6) — so what it does with the awkward cases is what those two
 * surfaces do, and there is no second implementation to check.
 */

const AT = new Date("2026-03-15T00:00:00Z");

async function euro() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
}

async function dollar() {
  await prisma.currency.create({
    data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
  });
  await bustCurrencyCache();
}

async function rate(value: string, effectiveAt = new Date("2026-01-01")) {
  await prisma.exchangeRate.create({
    data: { fromCode: "USD", toCode: "EUR", rate: value, effectiveAt },
  });
}

describe("converting metered spend (#686)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await bustCurrencyCache();
  });

  it("🔴 two currencies convert to one total, which the naive sum is not", async () => {
    await euro();
    await dollar();
    await rate("0.9");

    const out = await convertSpend(
      [
        { currencyCode: "EUR", costMinor: 1000 },
        { currencyCode: "USD", costMinor: 500 },
      ],
      "EUR",
      AT,
    );

    // €10.00 + $5.00 at 0.9 = €14.50.
    expect(out.convertedMinor).toBe(1450);
    // And named separately, because this is the number the defect produced and
    // 1450/1500 are both plausible at a glance.
    expect(out.convertedMinor).not.toBe(1500);
    expect(out.unconvertible).toEqual([]);
  });

  it("🔒 a currency with no rate is kept whole and named, never dropped or coerced", async () => {
    await euro();
    await dollar();
    // No rate at all.

    const out = await convertSpend(
      [
        { currencyCode: "EUR", costMinor: 700 },
        { currencyCode: "USD", costMinor: 500 },
      ],
      "EUR",
      AT,
    );

    expect(out.convertedMinor).toBe(700);
    expect(out.unconvertible).toEqual([{ currencyCode: "USD", costMinor: 500, reason: "no_rate" }]);
    expect(describeUnconvertible(out.unconvertible)).toBe("500 USD");
  });

  it("uses the newest rate on or before the instant, not the newest there is", async () => {
    await euro();
    await dollar();
    await rate("0.9", new Date("2026-01-01"));
    // Staged AFTER the instant: a conversion reaching for "the latest rate"
    // would restate a March figure because of a June observation.
    await rate("0.5", new Date("2026-06-01"));

    const out = await convertSpend([{ currencyCode: "USD", costMinor: 1000 }], "EUR", AT);

    expect(out.convertedMinor).toBe(900);
    expect(out.rateOf.get("USD")?.rate).toBe("0.9");
  });

  it("🔒 sums spend already in the target currency with NO currency table at all", async () => {
    // The fail-open this design exists to avoid, and it is not hypothetical:
    // both alerts write `usageCurrency` onto every row, and an instance that
    // bills in one currency need never have touched the currency table. If
    // conversion demanded a configured `Currency` before adding anything up,
    // every such instance would report a spend of ZERO and its alarm would
    // never fire — the fix meant to strengthen the control switching it off.
    //
    // No `euro()` here, deliberately. Nothing is seeded.
    const out = await convertSpend(
      [
        { currencyCode: "EUR", costMinor: 4000 },
        { currencyCode: "EUR", costMinor: 1000 },
      ],
      "EUR",
      AT,
    );

    expect(out.convertedMinor).toBe(5000);
    expect(out.unconvertible).toEqual([]);
  });

  it("an unconfigured target currency makes foreign spend unconvertible rather than summing it", async () => {
    // The other half of the case above: what is already in the target still
    // counts, and what is not cannot be converted into a scale nobody declared.
    const out = await convertSpend(
      [
        { currencyCode: "EUR", costMinor: 700 },
        { currencyCode: "USD", costMinor: 500 },
      ],
      "EUR",
      AT,
    );

    expect(out.convertedMinor).toBe(700);
    expect(out.unconvertible).toEqual([
      { currencyCode: "USD", costMinor: 500, reason: "unknown_currency" },
    ]);
  });

  it("counts uncosted rows without adding them to any total", async () => {
    await euro();
    // A null currency is a message NOBODY PRICED, not one that cost nothing —
    // `costMinor` defaults to 0, so the two look identical without this column.
    const out = await convertSpend(
      [
        { currencyCode: null, costMinor: 0 },
        { currencyCode: "EUR", costMinor: 250 },
      ],
      "EUR",
      AT,
    );

    expect(out.convertedMinor).toBe(250);
    expect(out.uncostedRows).toBe(1);
    expect(out.unconvertible).toEqual([]);
  });

  it("describes nothing as an empty string, so an alert never says 'unconvertible' about none", async () => {
    expect(describeUnconvertible([])).toBe("");
  });
});
