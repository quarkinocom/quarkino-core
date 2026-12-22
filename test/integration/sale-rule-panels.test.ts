import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { giveSystemRole } from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * M29 T29.16 — the sale-rule panel suite, enforced.
 *
 * These cover the ACs where a toggle must have a SERVER effect, not just a
 * hidden field: the product-code generator, shipping being switchable off and
 * narrowable, the customer required-field gate, and the compatibility matrix
 * that proves a legacy global setting still drives behaviour through the new
 * panels (D29.6).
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

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const { getCheckoutConfig, getReservationConfig } =
  await import("../../src/services/commerce/commerce-settings.js");
const { missingRequiredCustomerFields } =
  await import("../../src/services/checkout/checkout.service.js");
const { shippingFixture } = await import("../fixtures/shipping.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

describe("sale-rule panel suite enforcement (T29.16)", () => {
  let authorId: string;

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    const author = await prisma.user.create({
      data: { email: "author@x.com", role: "ADMIN" },
    });
    await giveSystemRole(author.id, "super_admin");
    authorId = author.id;
  });

  /** Create the shop content type (with a `reference` field) and given sale rules. */
  async function makeShopType(values: Prisma.InputJsonObject) {
    const reference = await prisma.contentFieldDefinition.create({
      data: { key: "reference", label: "Reference code", type: "TEXT" },
    });
    return prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values } },
        fields: { create: [{ fieldId: reference.id, sortOrder: 0 }] },
      },
    });
  }

  describe("product code generation (AC5/AC6)", () => {
    it("mints a prefixed, unique code when auto-generate is on and none was given", async () => {
      const type = await makeShopType({
        product_code_auto_generate: true,
        product_code_prefix: "ACME",
      });
      const entry = await createEntryForAdmin(
        { contentTypeId: type.id, title: "A Ring", slug: "a-ring", data: {} },
        authorId,
        rootAccess(),
      );
      const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
      expect((row.data as Record<string, unknown>).reference).toMatch(/^ACME-[0-9A-HJ-NP-Z]{6}$/);
    });

    it("never overwrites an operator-supplied code", async () => {
      const type = await makeShopType({
        product_code_auto_generate: true,
        product_code_prefix: "ACME",
      });
      const entry = await createEntryForAdmin(
        { contentTypeId: type.id, title: "B Ring", slug: "b-ring", data: { reference: "HOUSE-9" } },
        authorId,
        rootAccess(),
      );
      const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
      expect((row.data as Record<string, unknown>).reference).toBe("HOUSE-9");
    });

    it("assigns nothing when auto-generate is off (AC6)", async () => {
      const type = await makeShopType({ product_code_auto_generate: false });
      const entry = await createEntryForAdmin(
        { contentTypeId: type.id, title: "C Ring", slug: "c-ring", data: {} },
        authorId,
        rootAccess(),
      );
      const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
      // No code was minted — the field is simply left as the author left it.
      expect((row.data as Record<string, unknown>).reference ?? null).toBeNull();
    });
  });

  describe("shipping active & allow-list (AC2/AC3)", () => {
    async function seedShop() {
      await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
      await prisma.currency.create({
        data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
      });
      await bustCurrencyCache();
      await shippingFixture();
    }

    it("offers home delivery when shipping is active with no allow-list", async () => {
      await seedShop();
      await makeShopType({ shipping_active: true, shipping_allowed_methods: [] });
      const { offers, unavailableReason } = await resolveShippingOffers({ countryCode: "IT" });
      expect(offers.length).toBeGreaterThan(0);
      expect(unavailableReason ?? null).toBeNull();
    });

    it("AC2 — shipping off yields an empty set with a typed reason", async () => {
      await seedShop();
      await makeShopType({ shipping_active: false });
      const { offers, pickup, unavailableReason } = await resolveShippingOffers({
        countryCode: "IT",
      });
      expect(offers).toHaveLength(0);
      expect(pickup).toHaveLength(0);
      expect(unavailableReason).toBe("shipping.inactive");
    });

    it("AC3 — an allow-list naming one method drops the others", async () => {
      await seedShop();
      const keep = await prisma.shippingMethod.findFirstOrThrow({
        where: { key: "express_courier" },
      });
      await makeShopType({ shipping_active: true, shipping_allowed_methods: [keep.id] });
      const { offers, pickup } = await resolveShippingOffers({ countryCode: "IT" });
      expect(offers.map((offer) => offer.methodId)).toEqual([keep.id]);
      expect(pickup).toHaveLength(0);
    });

    it("🔴 F-495 — the id of a deleted method is ignored, and a list of only such ids narrows nothing", async () => {
      await seedShop();
      const keep = await prisma.shippingMethod.findFirstOrThrow({
        where: { key: "express_courier" },
      });
      await makeShopType({
        shipping_active: true,
        shipping_allowed_methods: ["not-a-real-method"],
      });
      const all = await resolveShippingOffers({ countryCode: "IT" });
      expect(all.offers.length + all.pickup.length, "every method was refused").toBeGreaterThan(1);
    });

    it("F-495 — a live id beside a deleted one still narrows to the live one", async () => {
      await seedShop();
      const keep = await prisma.shippingMethod.findFirstOrThrow({
        where: { key: "express_courier" },
      });
      await makeShopType({
        shipping_active: true,
        shipping_allowed_methods: ["not-a-real-method", keep.id],
      });
      const one = await resolveShippingOffers({ countryCode: "IT" });
      expect(one.offers.map((offer) => offer.methodId)).toEqual([keep.id]);
      expect(one.pickup).toHaveLength(0);
    });
  });

  describe("required customer fields (AC8)", () => {
    it("reports each missing field, and passes once present", () => {
      const required = ["first_name", "phone"];
      const addr = { address1: "Via Roma 1", city: "Milan", zip: "20121", countryCode: "IT" };
      expect(missingRequiredCustomerFields(required, addr).sort()).toEqual(["first_name", "phone"]);
      expect(
        missingRequiredCustomerFields(required, { ...addr, firstName: "A", phone: "123" }),
      ).toEqual([]);
      // No requirement ⇒ nothing is missing, whatever the address.
      expect(missingRequiredCustomerFields([], undefined)).toEqual([]);
    });
  });

  describe("compatibility matrix (AC9) — legacy setting still drives behaviour", () => {
    async function setLegacy(key: string, value: unknown) {
      await prisma.setting.create({
        data: { key, group: "commerce", label: key, type: "BOOLEAN", value: value as never },
      });
    }

    it("reserve_ttl_hours: a legacy row still sets the hold duration", async () => {
      await prisma.setting.create({
        data: {
          key: "reserve_ttl_hours",
          group: "commerce",
          label: "ttl",
          type: "NUMBER",
          value: 72,
        },
      });
      const { ttlHours } = await getReservationConfig();
      expect(ttlHours).toBe(72);
    });

    it("checkout_guest_enabled: a legacy row still opens guest checkout", async () => {
      await setLegacy("checkout_guest_enabled", true);
      const { guestEnabled } = await getCheckoutConfig();
      expect(guestEnabled).toBe(true);
    });

    it("inventory_transitions_enabled off disables reservations (T29.16)", async () => {
      await makeShopType({ inventory_transitions_enabled: false, reserve_enabled: true });
      const { enabled } = await getReservationConfig("product");
      expect(enabled).toBe(false);
    });
  });
});
