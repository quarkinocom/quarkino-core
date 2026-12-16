import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M29 T29.3 — resolving a type's sale rules through the three-level chain
 * (type rule → legacy setting → default).
 *
 * The headline assertion is the compatibility one: an instance that has never
 * opened the Sale Rules screen must behave EXACTLY as it did before M29, which
 * is why `getReservationConfig()` / `getCheckoutConfig()` are exercised here
 * through their unchanged signatures.
 */

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineSalePanel } = await import("../../src/services/commerce/sale-rules/define.js");
const { assertSaleEnabled, bustSaleRules, forReader, resolveRuleValue, resolveSaleRules } =
  await import("../../src/services/commerce/sale-rules/resolve.js");
const { getCheckoutConfig, getReservationConfig } =
  await import("../../src/services/commerce/commerce-settings.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/** A fixture panel gated on the (real) coupons feature. */
const couponPanel = defineSalePanel({
  key: "coupons",
  titleKey: "sale_rules.coupons.title",
  group: "money",
  featureKey: "coupons",
  requiredCapability: "coupons:manage",
  fields: [
    { key: "coupons_max", type: "number", labelKey: "l", min: 0, max: 10, integer: true },
    { key: "coupons_secret", type: "text", labelKey: "l" },
  ],
  defaults: { coupons_max: 1, coupons_secret: "" },
  redact: (ctx) => (ctx.hasCapability?.("settings:manage") ? [] : ["coupons_secret"]),
});
const fixture = { panels: [couponPanel] };

async function makeShopType(
  key = "products",
  sale?: { enabled: boolean; values: Prisma.InputJsonObject },
) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      isRoutable: true,
      ...(sale ? { config: { sale } } : {}),
    },
  });
}

async function setLegacy(key: string, value: unknown) {
  await prisma.setting.create({
    data: {
      key,
      group: "commerce",
      label: key,
      type: typeof value === "boolean" ? "BOOLEAN" : typeof value === "number" ? "NUMBER" : "TEXT",
      value: value as never,
    },
  });
}

describe("sale-rule resolution (M29 T29.3)", () => {
  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await bustSaleRules();
    await bustFeatureStatesCache();
  });
  afterEach(async () => {
    await bustSaleRules();
    await bustFeatureStatesCache();
  });

  it("falls back to the code default when neither a rule nor a setting exists", async () => {
    await makeShopType();
    const rules = await resolveSaleRules("products");

    expect(rules.values.reserve_ttl_hours).toBe(48);
    expect(rules.source.reserve_ttl_hours).toBe("default");
    expect(rules.values.checkout_guest_enabled).toBe(false);
    expect(rules.source.checkout_guest_enabled).toBe("default");
  });

  it("uses the legacy global setting when the type has no rule — today's behaviour", async () => {
    await makeShopType();
    await setLegacy("reserve_ttl_hours", 72);

    const rules = await resolveSaleRules("products");
    expect(rules.values.reserve_ttl_hours).toBe(72);
    expect(rules.source.reserve_ttl_hours).toBe("setting");

    // The unchanged reader signature must see the same value (compatibility).
    expect(await getReservationConfig()).toEqual({ enabled: true, ttlHours: 72 });
    expect((await getReservationConfig("products")).ttlHours).toBe(72);
  });

  it("lets a type rule win over the legacy setting", async () => {
    await setLegacy("reserve_ttl_hours", 72);
    await makeShopType("products", { enabled: true, values: { reserve_ttl_hours: 12 } });

    const rules = await resolveSaleRules("products");
    expect(rules.values.reserve_ttl_hours).toBe(12);
    expect(rules.source.reserve_ttl_hours).toBe("type");
    // The global reader (no type in hand) still sees the legacy value.
    expect((await getReservationConfig()).ttlHours).toBe(72);
    expect((await getReservationConfig("products")).ttlHours).toBe(12);
  });

  it("keeps the whole checkout config on the same chain", async () => {
    await setLegacy("checkout_guest_enabled", true);
    await setLegacy("consent_doc_version", "2.1");
    await makeShopType("products", { enabled: true, values: { shipping_vat_inclusive: false } });

    expect(await getCheckoutConfig("products")).toEqual({
      guestEnabled: true,
      shippingVatInclusive: false,
      autoReserve: true,
      consentDocVersion: "2.1",
    });
  });

  it("floors a nonsensical stored TTL instead of creating holds that expire on arrival", async () => {
    await makeShopType("products", { enabled: true, values: { reserve_ttl_hours: 0 } });
    expect((await getReservationConfig("products")).ttlHours).toBe(48);
  });

  it("drops malformed stored values instead of failing the read", async () => {
    await prisma.contentType.create({
      data: {
        key: "products",
        name: "Products",
        kind: "COLLECTION",
        config: {
          sale: {
            enabled: true,
            values: { reserve_ttl_hours: 24, bogus: { nested: true }, other: [1, 2] },
          },
        },
      },
    });

    const rules = await resolveSaleRules("products");
    expect(rules.enabled).toBe(true);
    expect(rules.values.reserve_ttl_hours).toBe(24);
    expect(rules.values).not.toHaveProperty("bogus");
    expect(rules.values).not.toHaveProperty("other");
  });

  it("treats an unknown content type as a non-shop type rather than throwing", async () => {
    const rules = await resolveSaleRules("ghost");
    expect(rules.enabled).toBe(false);
    expect(rules.values.reserve_ttl_hours).toBe(48);
    await expect(assertSaleEnabled("ghost")).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "sale_rules.not_enabled",
    });
  });

  it("guards a commerce write path on the type being a shop type", async () => {
    await makeShopType("pages", { enabled: false, values: {} });
    await expect(assertSaleEnabled("pages")).rejects.toMatchObject({ statusCode: 404 });

    await makeShopType("products", { enabled: true, values: {} });
    expect((await assertSaleEnabled("products")).enabled).toBe(true);
  });

  it("serves repeated reads from cache — one lookup, not one per read", async () => {
    await makeShopType();
    await bustSaleRules();

    const realFindUnique = prisma.contentType.findUnique.bind(prisma.contentType);
    let loads = 0;
    prisma.contentType.findUnique = ((args: unknown) => {
      loads += 1;
      return realFindUnique(args as never);
    }) as typeof prisma.contentType.findUnique;

    try {
      for (let i = 0; i < 25; i += 1) await resolveSaleRules("products");
    } finally {
      prisma.contentType.findUnique = realFindUnique as typeof prisma.contentType.findUnique;
    }
    expect(loads).toBe(1);
  });

  it("busts the cache when the type's rules change", async () => {
    const type = await makeShopType("products", {
      enabled: true,
      values: { reserve_ttl_hours: 5 },
    });
    expect((await resolveSaleRules("products")).values.reserve_ttl_hours).toBe(5);

    await prisma.contentType.update({
      where: { id: type.id },
      data: { config: { sale: { enabled: true, values: { reserve_ttl_hours: 9 } } } },
    });
    // Still cached until the write path busts it — then fresh.
    expect((await resolveSaleRules("products")).values.reserve_ttl_hours).toBe(5);
    await bustSaleRules("products");
    expect((await resolveSaleRules("products")).values.reserve_ttl_hours).toBe(9);
  });

  it("busts every type's bundle at once (what a feature toggle needs)", async () => {
    await makeShopType("products", { enabled: true, values: { reserve_ttl_hours: 5 } });
    await makeShopType("services", { enabled: true, values: { reserve_ttl_hours: 6 } });
    await resolveSaleRules("products");
    await resolveSaleRules("services");
    const saleKeys = () => [...fakeRedis.store.keys()].filter((k) => k.startsWith("sale:v1:"));
    expect(saleKeys()).toHaveLength(2);

    await bustSaleRules();
    expect(saleKeys()).toHaveLength(0);
  });

  describe("feature gating", () => {
    it("includes a panel's rules while its feature is on", async () => {
      await makeShopType("products", { enabled: true, values: { coupons_max: 3 } });
      const rules = await resolveSaleRules("products", fixture);
      expect(rules.values.coupons_max).toBe(3);
      expect(rules.source.coupons_max).toBe("type");
    });

    it("drops them entirely once the feature is switched off", async () => {
      await makeShopType("products", { enabled: true, values: { coupons_max: 3 } });
      await prisma.featureFlag.create({ data: { key: "coupons", enabled: false } });
      await bustFeatureStatesCache();

      const rules = await resolveSaleRules("products", fixture);
      expect(rules.values).not.toHaveProperty("coupons_max");
      expect(rules.source).not.toHaveProperty("coupons_max");
      // The legacy keys are unaffected — only the disabled module's rules vanish.
      expect(rules.values.reserve_ttl_hours).toBe(48);
    });
  });

  describe("reader filtering", () => {
    it("hides a panel the reader may not touch", async () => {
      await makeShopType("products", { enabled: true, values: { coupons_max: 3 } });
      const rules = await resolveSaleRules("products", fixture);

      const limited = forReader(rules, { hasCapability: (c) => c === "settings:manage" }, fixture);
      expect(limited.values).not.toHaveProperty("coupons_max");
      expect(limited.values.reserve_ttl_hours).toBe(48);
    });

    it("honors a panel's redact list for a permitted but unprivileged reader", async () => {
      await makeShopType("products", { enabled: true, values: { coupons_max: 3 } });
      const rules = await resolveSaleRules("products", fixture);

      const limited = forReader(rules, { hasCapability: (c) => c === "coupons:manage" }, fixture);
      expect(limited.values.coupons_max).toBe(3);
      expect(limited.values).not.toHaveProperty("coupons_secret");

      const full = forReader(rules, { hasCapability: () => true }, fixture);
      expect(full.values).toHaveProperty("coupons_secret");
    });
  });

  it("resolves a single rule with its source", async () => {
    await setLegacy("checkout_auto_reserve", false);
    await makeShopType();

    expect(await resolveRuleValue("checkout_auto_reserve", "products")).toEqual({
      value: false,
      source: "setting",
    });
    expect(await resolveRuleValue("nope", "products")).toEqual({ value: null, source: "default" });
  });
});
