import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M29 T29.18(b) — the commerce ops-alert sweep. Proves the two opt-in, ops-facing
 * checks: a DISPLAY currency whose newest rate is stale (or missing) suppresses
 * conversions and is flagged, and a tax rate expiring within the window with no
 * successor is flagged — each deduped per day and carrying no secret. Both are
 * silent unless the owner has switched them on (AC4).
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { runCommerceOpsAlerts } = await import("../../src/services/commerce/ops-alerts.service.js");

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-08-19T12:00:00.000Z");

async function enable(key: string): Promise<void> {
  await prisma.setting.create({
    data: { key, group: "notifications", label: key, type: "BOOLEAN", value: true },
  });
}

describe("commerce ops-alert sweep (T29.18)", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await bustCurrencyCache();
  });

  async function recordRate(daysAgo: number): Promise<void> {
    await prisma.exchangeRate.create({
      data: {
        fromCode: "EUR",
        toCode: "USD",
        rate: "1.1",
        effectiveAt: new Date(NOW.getTime() - daysAgo * DAY_MS),
      },
    });
  }

  it("flags a display currency whose newest rate is older than the window", async () => {
    await enable("commerce_exchange_rate_stale_alert");
    await recordRate(10); // window defaults to 7 days

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.staleRates).toBe(1);
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, ctx, opts] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("commerce.exchange_rate.stale");
    expect(ctx).toMatchObject({ currency: "USD", base: "EUR", ageDays: "10" });
    expect(opts.dedupeKey).toBe("exchange-rate-stale:USD:2026-08-19"); // per-day
    expect(JSON.stringify(ctx)).not.toMatch(/secret|token|key/i);
  });

  it("flags a display currency with no rate at all (conversions suppressed)", async () => {
    await enable("commerce_exchange_rate_stale_alert");
    // no EUR→USD rate recorded

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.staleRates).toBe(1);
    const [event, ctx] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("commerce.exchange_rate.stale");
    expect(ctx).toMatchObject({ currency: "USD", lastUpdated: "never" });
  });

  it("a fresh rate raises nothing", async () => {
    await enable("commerce_exchange_rate_stale_alert");
    await recordRate(1); // inside the 7-day window

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.staleRates).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("🔴 moves with the declared setting, both ways (F-216)", async () => {
    // `exchange_rate_max_age_days` is the setting the panel offers ("Warn when
    // a rate is older than (days)"). The alert read another key nobody can set,
    // so changing it moved nothing.
    async function maxAge(days: number): Promise<void> {
      await prisma.setting.upsert({
        where: { key: "exchange_rate_max_age_days" },
        create: {
          key: "exchange_rate_max_age_days",
          group: "commerce",
          label: "Warn when a rate is older than (days)",
          type: "NUMBER",
          value: days,
        },
        update: { value: days },
      });
    }
    await enable("commerce_exchange_rate_stale_alert");

    await recordRate(5); // fresh under the default seven days
    await maxAge(3);
    expect((await runCommerceOpsAlerts(NOW)).staleRates, "three days: five is stale").toBe(1);

    await prisma.exchangeRate.deleteMany();
    await recordRate(10); // stale under the default seven days
    await maxAge(14);
    expect((await runCommerceOpsAlerts(NOW)).staleRates, "fourteen days: ten is fresh").toBe(0);
  });

  it("is silent when the alert is off (opt-in, default)", async () => {
    await recordRate(30); // very stale, but the alert was never switched on

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.staleRates).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  async function taxRate(name: string, validToDaysAhead: number | null, validFromDaysAgo = 400) {
    const cls = await prisma.taxClass.create({
      data: { key: `c-${name}`, name: `Class ${name}` },
    });
    const zone = await prisma.taxZone.create({
      data: { key: `z-${name}`, name: `Zone ${name}` },
    });
    return {
      cls,
      zone,
      ...(await addRate(cls.id, zone.id, name, validToDaysAhead, validFromDaysAgo)),
    };
  }

  async function addRate(
    taxClassId: string,
    taxZoneId: string,
    name: string,
    validToDaysAhead: number | null,
    validFromDaysAgo: number,
  ) {
    const rate = await prisma.taxRate.create({
      data: {
        taxClassId,
        taxZoneId,
        name,
        components: [{ key: "vat", percent: 22 }],
        validFrom: new Date(NOW.getTime() - validFromDaysAgo * DAY_MS),
        validTo:
          validToDaysAhead === null ? null : new Date(NOW.getTime() + validToDaysAhead * DAY_MS),
      },
    });
    return { rate };
  }

  it("flags a tax rate expiring within the window with no successor", async () => {
    await enable("commerce_tax_rate_expiring_alert");
    await taxRate("A", 10); // expires in 10 days (window defaults to 30), no successor

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.expiringTaxRates).toBe(1);
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [event, ctx, opts] = notifyMock.notify.mock.calls[0]!;
    expect(event).toBe("commerce.tax_rate.expiring");
    expect(ctx).toMatchObject({ rateName: "A", taxClass: "Class A", daysLeft: "10" });
    expect(opts.dedupeKey).toMatch(/^tax-rate-expiring:.+:2026-08-19$/);
  });

  it("does not flag an expiring rate that has a successor queued", async () => {
    await enable("commerce_tax_rate_expiring_alert");
    const { cls, zone } = await taxRate("B", 10);
    // a successor taking over exactly when B ends
    await addRate(cls.id, zone.id, "B-next", 40, -10);

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.expiringTaxRates).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("does not flag a rate expiring beyond the window", async () => {
    await enable("commerce_tax_rate_expiring_alert");
    await taxRate("C", 90); // 90 days out, past the 30-day horizon

    const result = await runCommerceOpsAlerts(NOW);

    expect(result.expiringTaxRates).toBe(0);
  });
});

describe("a shipping rate checkout cannot quote (#1120)", () => {
  // Since #1087 such a rate makes its method UNAVAILABLE at quote time. Right
  // for the customer, and silent for the shop: a delivery option disappears
  // from checkout. The scenario is the issue's own: authored while convertible,
  // the exchange rate removed, swept twice, restored, broken again.

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await bustCurrencyCache();
  });

  const convertible = () =>
    prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date("2026-01-01") },
    });

  async function usdRate(enabled = true) {
    const method = await prisma.shippingMethod.create({ data: { title: "Courier", enabled } });
    const zone = await prisma.shippingZone.create({ data: { name: "United States" } });
    return prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 2500, currencyCode: "USD" },
    });
  }

  const alerts = () =>
    notifyMock.notify.mock.calls.filter((call) => call[0] === "commerce.shipping_rate.unquotable");

  const day = (n: number) => new Date(NOW.getTime() + n * DAY_MS);

  it("alerts once per day while the rate is unquotable, clears when it is fixed, and alerts again when it breaks", async () => {
    await enable("commerce_shipping_rate_unquotable_alert");
    const rate = await usdRate();
    await convertible();

    // Authored while convertible: nothing to say.
    expect((await runCommerceOpsAlerts(day(0))).unquotableShippingRates).toBe(0);

    // The exchange rate goes, and the delivery option with it.
    await prisma.exchangeRate.deleteMany({});
    expect((await runCommerceOpsAlerts(day(0))).unquotableShippingRates).toBe(1);
    const [, context, options] = alerts()[0]!;
    expect(context).toEqual({
      method: "Courier",
      zone: "United States",
      currency: "USD",
      base: "EUR",
    });
    expect(options.dedupeKey).toBe(`shipping-rate-unquotable:${rate.id}:2026-08-19`);

    // Swept again the same day: the same key, which notify refuses to send twice.
    await runCommerceOpsAlerts(day(0));
    expect(alerts().map(([, , opts]) => opts.dedupeKey)).toEqual([
      options.dedupeKey,
      options.dedupeKey,
    ]);

    // Restored: the next sweep finds nothing.
    await convertible();
    notifyMock.notify.mockClear();
    expect((await runCommerceOpsAlerts(day(1))).unquotableShippingRates).toBe(0);
    expect(alerts()).toEqual([]);

    // Broken again later: announced afresh, under a new day's key.
    await prisma.exchangeRate.deleteMany({});
    await runCommerceOpsAlerts(day(2));
    expect(alerts().map(([, , opts]) => opts.dedupeKey)).toEqual([
      `shipping-rate-unquotable:${rate.id}:2026-08-21`,
    ]);
  });

  it("says nothing about a disabled method, which is off the checkout already", async () => {
    await enable("commerce_shipping_rate_unquotable_alert");
    await usdRate(false);
    expect((await runCommerceOpsAlerts(NOW)).unquotableShippingRates).toBe(0);
    expect(alerts()).toEqual([]);
  });

  it("is silent unless the owner switched it on", async () => {
    await usdRate();
    expect((await runCommerceOpsAlerts(NOW)).unquotableShippingRates).toBe(0);
    expect(alerts()).toEqual([]);
  });

  it("is silent on a shop with no default currency, which has no anchor to convert to (#851)", async () => {
    await enable("commerce_shipping_rate_unquotable_alert");
    await usdRate();
    await prisma.currency.update({ where: { code: "EUR" }, data: { isDefault: false } });
    await bustCurrencyCache();
    expect((await runCommerceOpsAlerts(NOW)).unquotableShippingRates).toBe(0);
  });
});
