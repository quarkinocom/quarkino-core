import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";

/**
 * M29 T29.18(e) — the commerce dashboard widgets. Proves `commerce.rules`
 * summarises each shop type and flags misconfiguration, and `commerce.wallet`
 * sums the outstanding store-credit liability per currency. Neither exposes a
 * rate id or a secret (AC9).
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { getWidget } = await import("../../src/services/dashboard/widgets/registry.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

function ctx() {
  const now = new Date("2026-08-19T12:00:00.000Z");
  return {
    config: {},
    range: { days: 30, since: new Date(now.getTime() - 30 * 86_400_000), until: now },
    admin: { id: "admin1", adminRole: null },
    now,
  };
}

async function shopType(key: string, values: Prisma.InputJsonObject) {
  await prisma.contentType.create({
    data: {
      key,
      name: `Type ${key}`,
      kind: "COLLECTION",
      config: { sale: { enabled: true, values } },
    },
  });
  await bustSaleRules(key);
}

describe("commerce dashboard widgets (T29.18e)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  it("commerce.rules summarises a healthy shop with no warnings", async () => {
    await prisma.taxClass.create({ data: { key: "standard", name: "Standard", isDefault: true } });
    await shopType("products", {
      pricing_enabled: true,
      currency_main: "EUR",
      tax_behavior: "INCLUSIVE",
    });

    const data = await getWidget("commerce.rules")!.resolve(ctx() as never);
    expect(data.kind).toBe("list");
    const item = (data as { items: Record<string, unknown>[] }).items.find(
      (i) => i.type === "products",
    );
    expect(item).toMatchObject({ currency: "EUR", taxBehavior: "INCLUSIVE", warnings: [] });
    expect(JSON.stringify(data)).not.toMatch(/secret|token/i);
  });

  it("commerce.rules flags a misconfigured shop", async () => {
    // pricing on but no currency; a non-NONE behaviour but no default tax class
    await shopType("broken", { pricing_enabled: true, tax_behavior: "EXCLUSIVE" });

    const data = await getWidget("commerce.rules")!.resolve(ctx() as never);
    const item = (data as { items: Record<string, unknown>[] }).items.find(
      (i) => i.type === "broken",
    );
    expect(item?.warnings).toEqual(
      expect.arrayContaining(["no_main_currency", "no_default_tax_class"]),
    );
  });

  it("commerce.rules ignores a non-shop content type", async () => {
    await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    const data = await getWidget("commerce.rules")!.resolve(ctx() as never);
    expect((data as { items: Record<string, unknown>[] }).items).toHaveLength(0);
  });

  it("commerce.wallet sums the outstanding liability per currency", async () => {
    const user = await prisma.user.create({ data: { email: "w@x.com" } });
    await prisma.wallet.createMany({
      data: [
        { ownerUserId: user.id, currencyCode: "EUR", code: "a", title: "A", balanceMinor: 5000 },
        { ownerUserId: user.id, currencyCode: "EUR", code: "b", title: "B", balanceMinor: 2500 },
      ],
    });

    const data = await getWidget("commerce.wallet")!.resolve(ctx() as never);
    const eur = (data as { items: Record<string, unknown>[] }).items.find(
      (i) => i.currency === "EUR",
    );
    expect(eur).toMatchObject({ outstandingMinor: 7500, wallets: 2 });
  });

  it("commerce.tax_summary rolls collected tax up per currency over the range", async () => {
    await prisma.order.create({
      data: {
        orderNumber: "w-o1",
        email: "buyer@x.com",
        currency: "EUR",
        subtotalCents: 10000,
        totalCents: 12200,
        netCents: 10000,
        vatCents: 2200,
        paidAt: new Date("2026-08-10T00:00:00.000Z"), // inside the widget's range
        taxBreakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 2200 }],
        rulesSnapshot: {
          tax: { place: { countryCode: "IT" }, treatment: { reverseCharge: false } },
        },
      },
    });

    const data = await getWidget("commerce.tax_summary")!.resolve(ctx() as never);
    const eur = (data as { items: Record<string, unknown>[] }).items.find(
      (i) => i.currency === "EUR",
    );
    expect(eur).toMatchObject({ netMinor: 10000, taxMinor: 2200, grossMinor: 12200 });
  });
});
