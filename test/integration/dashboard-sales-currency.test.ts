import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { prisma, resetDatabase, seedOrderWorkflowForTest } from "../helpers/db.js";
import { getWidget } from "../../src/services/dashboard/widgets/registry.js";
import { resolveRange } from "../../src/services/dashboard/range.js";
import type {
  WidgetData,
  WidgetResolveContext,
} from "../../src/services/dashboard/widgets/types.js";
import { bustCurrencyConfigCache } from "../../src/lib/cache/currency-cache.js";
import { composeFirstParty } from "../helpers/composition.js";

await composeFirstParty();

/**
 * GET /admin/dashboard/widgets/{key} — #134: the sales widgets say their currency.
 * Resolved with no app, as test/integration/dashboard-commerce-widgets.test.ts does.
 */
const NOW = new Date("2026-08-12T12:00:00Z");
const ctx = (): WidgetResolveContext => ({
  config: {},
  range: resolveRange(30, NOW, "UTC"),
  admin: {
    id: "a",
    capabilities: NO_CAPABILITIES,
    organizationId: ROOT_ORGANIZATION_ID,
  },
  reach: { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" },
  now: NOW,
});
const resolve = (key: string): Promise<WidgetData> => getWidget(key)!.resolve(ctx());

let seq = 0;
async function order(currency: string, totalCents: number, paid: boolean): Promise<void> {
  seq += 1;
  await prisma.order.create({
    data: {
      orderNumber: `DEMO-2026-${String(seq).padStart(4, "0")}`,
      email: "buyer@x.com",
      stateKey: paid ? "paid" : "pending_payment",
      paidAt: paid ? new Date(NOW.getTime() - 86_400_000) : null,
      subtotalCents: totalCents,
      totalCents,
      netCents: Math.round(totalCents / 1.22),
      vatCents: totalCents - Math.round(totalCents / 1.22),
      currency,
      createdAt: new Date(NOW.getTime() - 86_400_000),
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  seq = 0;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.currency.create({
    data: { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2 },
  });
});

describe("GET /admin/dashboard/widgets/{key} — #134: orders.recent and sales.timeseries", () => {
  it("🔴 #134: orders.recent items carry the currency of each order", async () => {
    await order("EUR", 1000, true);
    await order("USD", 2000, true);
    const data = await resolve("orders.recent");
    if (data.kind !== "list") throw new Error("expected list");
    const byTotal = Object.fromEntries(data.items.map((i) => [i.totalCents, i.currency]));
    expect(byTotal).toEqual({ 1000: "EUR", 2000: "USD" });
  });

  it("🔴 #134: sales.timeseries names its unit and currency, and counts only that currency", async () => {
    await order("EUR", 1000, true);
    await order("USD", 5000, true);
    const data = await resolve("sales.timeseries");
    if (data.kind !== "timeseries") throw new Error("expected timeseries");
    expect(data).toMatchObject({ unit: "minor_units", currency: "EUR" });
    expect(data.series.reduce((a, b) => a + b.v, 0)).toBe(1000);
  });

  it("🔴 with no default set, each currency has its own figure and nothing adds them up", async () => {
    await prisma.currency.updateMany({ data: { isDefault: false } });
    await bustCurrencyConfigCache();
    await order("EUR", 1000, true);
    await order("USD", 5000, true);
    const stat = await resolve("sales.revenue");
    if (stat.kind !== "stat") throw new Error("expected stat");
    expect(stat).toMatchObject({ value: null, currency: null });
    expect(stat).not.toHaveProperty("delta");
    expect(stat.byCurrency).toEqual([
      { currency: "EUR", value: 1000, delta: 1000, percent: null, direction: "up" },
      { currency: "USD", value: 5000, delta: 5000, percent: null, direction: "up" },
    ]);
    const trend = await resolve("sales.timeseries");
    if (trend.kind !== "timeseries") throw new Error("expected timeseries");
    expect([trend.currency, trend.series]).toEqual([null, []]);
    expect(
      trend.byCurrency!.map((line) => [line.currency, line.series.reduce((a, b) => a + b.v, 0)]),
    ).toEqual([
      ["EUR", 1000],
      ["USD", 5000],
    ]);
  });

  it("with no default and one currency, that one is the figure", async () => {
    await prisma.currency.updateMany({ data: { isDefault: false } });
    await bustCurrencyConfigCache();
    await order("USD", 5000, true);
    expect(await resolve("sales.revenue")).toMatchObject({ value: 5000, currency: "USD" });
  });

  it("#134: sales.revenue says the same currency and counts the same orders as the trend", async () => {
    await order("EUR", 1000, true);
    await order("USD", 5000, true);
    const stat = await resolve("sales.revenue");
    if (stat.kind !== "stat") throw new Error("expected stat");
    expect(stat).toMatchObject({ value: 1000, unit: "minor_units", currency: "EUR" });
  });
});
