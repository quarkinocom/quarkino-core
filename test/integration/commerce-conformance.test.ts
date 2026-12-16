import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M29 T29.20 — the international conformance capstone (Exit Criteria 9). One
 * place that proves the five documented cross-border scenarios all produce the
 * right numbers from DATA alone: an EU domestic sale, an EU B2C cross-border
 * sale, an EU B2B reverse charge, a non-EU export, and a digital sale taxed at
 * the customer's location. Every figure is the pure tax engine over seeded
 * rules — the same code, four destinations.
 */

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveTaxContext } =
  await import("../../src/services/commerce/tax/tax-context.service.js");
const { computeTax } = await import("../../src/services/commerce/tax/compute.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { saveCustomerTaxProfile } =
  await import("../../src/services/commerce/tax/customer-tax.service.js");
const { setVatIdProvider, resetVatIdProvider, clearVatIdCache } =
  await import("../../src/services/commerce/tax/vat-id-validator.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const AT = new Date("2026-06-01T00:00:00.000Z");

describe("international conformance capstone (T29.20 / Exit Criteria 9)", () => {
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    clearVatIdCache();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    // EU membership decides cross-border vs export; the US is outside.
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "DE", name: "Germany", isEu: true },
        { code: "FR", name: "France", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
    // An Italian shop, tax-inclusive, home 22% + a German 19% + a French 20%.
    await prisma.contentType.create({
      data: {
        key: "products",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: {
          sale: {
            enabled: true,
            values: { tax_behavior: "INCLUSIVE", tax_class: "standard", tax_origin_country: "IT" },
          },
        },
      },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    const de = await prisma.taxZone.create({
      data: { key: "de", name: "Germany", countryCodes: ["DE"], priority: 10 },
    });
    const fr = await prisma.taxZone.create({
      data: { key: "fr", name: "France", countryCodes: ["FR"], priority: 10 },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: world.id,
          name: "IT 22%",
          components: [{ key: "vat", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: standard.id,
          taxZoneId: de.id,
          name: "DE 19%",
          components: [{ key: "vat", percent: 19 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: standard.id,
          taxZoneId: fr.id,
          name: "FR 20%",
          components: [{ key: "vat", percent: 20 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });
    await bustSaleRules();
  });

  afterEach(async () => {
    resetVatIdProvider();
    await bustSaleRules();
  });

  /** One €122.00 line through the whole chain: place of supply → computed tax. */
  async function priceOne(input: Parameters<typeof resolveTaxContext>[0]) {
    const context = await resolveTaxContext({ typeKey: "products", at: AT, ...input });
    const result = computeTax({
      currency: { code: "EUR", minorUnit: 2 },
      behavior: context.behavior,
      lines: [{ id: "l1", amountMinor: 12200 }],
      rates: context.rates,
      ...(context.defaultClassKey ? { defaultClassKey: context.defaultClassKey } : {}),
      rounding: { strategy: context.rounding },
      zeroRated: context.treatment.zeroRated,
    });
    return { context, result };
  }

  it("① EU domestic (IT→IT): 22% Italian VAT", async () => {
    const { context, result } = await priceOne({ shipping: { countryCode: "IT" } });
    expect(context.treatment.kind).toBe("domestic");
    expect(result).toMatchObject({ netMinor: 10000, taxMinor: 2200, grossMinor: 12200 });
  });

  it("② EU B2C cross-border (IT→DE): the German rate applies", async () => {
    const { context, result } = await priceOne({ shipping: { countryCode: "DE" } });
    expect(context.zoneKey).toBe("de");
    expect(result).toMatchObject({ netMinor: 10252, taxMinor: 1948, grossMinor: 12200 });
  });

  it("③ EU B2B reverse charge (IT→DE business, valid VAT id): 0% + the note", async () => {
    setVatIdProvider({
      key: "fake",
      check: () => Promise.resolve({ valid: true, name: "Acme GmbH" }),
    });
    const user = await prisma.user.create({ data: { email: "biz@de.com" } });
    await saveCustomerTaxProfile(user.id, { isBusiness: true, vatId: "DE136695976" }, { at: AT });

    const { context, result } = await priceOne({
      shipping: { countryCode: "DE" },
      userId: user.id,
    });
    expect(context.treatment.kind).toBe("reverse_charge");
    // Goods: the intra-Community exemption, not the services article (#1326).
    expect(context.treatment.noteKey).toBe("tax.note.reverse_charge_goods");
    expect(result.taxMinor).toBe(0);
  });

  it("④ non-EU export (IT→US): 0% with the duties note", async () => {
    const { context, result } = await priceOne({ shipping: { countryCode: "US" } });
    expect(context.treatment).toMatchObject({ kind: "export", noteKey: "tax.note.export_goods" });
    expect(result.taxMinor).toBe(0);
  });

  it("⑤ digital, taxed at the customer's location (FR download): 20%", async () => {
    const { context, result } = await priceOne({
      supplyKind: "DIGITAL",
      evidence: { billingCountry: "FR", ipCountry: "FR" },
    });
    expect(context.place.reason).toBe("digital_evidence");
    // 122.00 inclusive of 20% → 101.67 net + 20.33 tax
    expect(result).toMatchObject({ netMinor: 10167, taxMinor: 2033, grossMinor: 12200 });
  });
});
