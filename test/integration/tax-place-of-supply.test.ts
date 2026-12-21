import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.8 — where a sale is taxed, and whether it is taxed at all.
 *
 * The heart of this file is the cross-border matrix: the same basket, the same
 * code, priced for an Italian consumer, a German business, an American buyer
 * and a French downloader — and the reasoning behind each answer readable
 * afterwards from the snapshot.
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

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolveTaxContext } =
  await import("../../src/services/commerce/tax/tax-context.service.js");
const { computeTax } = await import("../../src/services/commerce/tax/compute.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { confirmCustomerVatIdManually, saveCustomerTaxProfile, getBuyerTaxStatus } =
  await import("../../src/services/commerce/tax/customer-tax.service.js");
const { setVatIdProvider, resetVatIdProvider, clearVatIdCache } =
  await import("../../src/services/commerce/tax/vat-id-validator.js");
const { saveOrderTaxSnapshot } =
  await import("../../src/repositories/commerce/customer-tax-profile.repository.js");

const AT = new Date("2026-06-01T00:00:00.000Z");
const IT_VAT = "IT00000010215";
const DE_VAT = "DE136695976";

/** A provider that confirms whatever it is asked — the "VIES is up" fixture. */
function confirming(valid = true) {
  const calls: string[] = [];
  setVatIdProvider({
    key: "fake",
    check: (country, number) => {
      calls.push(`${country}${number}`);
      return Promise.resolve({ valid, name: valid ? "Acme GmbH" : null });
    },
  });
  return calls;
}

describe("place of supply, reverse charge & exemptions (M29 T29.8)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let editorCookie: string;
  let customerCookie: string;
  let customerId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    resetVatIdProvider();
    clearVatIdCache();
    await bustSaleRules();

    const admin = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    editorCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;
    customerCookie = `access_token=${app.jwt.sign({ userId: customer.id })}`;

    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "DE", name: "Germany", isEu: true },
        { code: "FR", name: "France", isEu: true },
        { code: "ES", name: "Spain", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
  });

  afterEach(async () => {
    resetVatIdProvider();
    await bustSaleRules();
  });

  /** An Italian shop selling tax-inclusive, with a 22% home rate and a 19% DE one. */
  async function seedShop(values: Record<string, unknown> = {}) {
    await prisma.contentType.create({
      data: {
        key: "products",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: {
          sale: {
            enabled: true,
            values: {
              tax_behavior: "INCLUSIVE",
              tax_class: "standard",
              tax_origin_country: "IT",
              ...values,
            },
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
  }

  /** One €122.00 line through the whole chain: context → computed tax. */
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

  describe("the cross-border matrix", () => {
    it("AC1 — IT seller to an IT consumer: 22% Italian VAT, unchanged", async () => {
      await seedShop();
      const { context, result } = await priceOne({ shipping: { countryCode: "IT" } });

      expect(context.treatment.kind).toBe("domestic");
      expect(context.zoneKey).toBe("world");
      expect(result.taxMinor).toBe(2200);
      expect(result.netMinor).toBe(10000);
      expect(result.grossMinor).toBe(12200);
    });

    it("AC2 — IT seller to a DE consumer: the German rate applies", async () => {
      await seedShop();
      const { context, result } = await priceOne({ shipping: { countryCode: "DE" } });

      expect(context.zoneKey).toBe("de");
      expect(context.treatment.kind).toBe("standard");
      // 122.00 inclusive of 19% → 102.52 net + 19.48 tax
      expect(result.netMinor).toBe(10252);
      expect(result.taxMinor).toBe(1948);
    });

    it("AC2 — a destination with no rate of its own falls back to the default zone", async () => {
      await seedShop();
      const { context, result } = await priceOne({ shipping: { countryCode: "ES" } });

      expect(context.zoneKey).toBe("world");
      expect(context.zoneLevel).toBe("default");
      expect(result.taxMinor).toBe(2200);
    });

    it("AC2 — with no zone at all it is untaxed, and it does not crash", async () => {
      await seedShop();
      await prisma.taxZone.updateMany({ data: { isDefault: false } });
      const { context, result } = await priceOne({ shipping: { countryCode: "ES" } });

      expect(context.zoneKey).toBeNull();
      expect(context.rates.default).toEqual([]);
      expect(result.taxMinor).toBe(0);
      expect(result.grossMinor).toBe(12200);
    });

    it("AC3 — IT seller to a DE business with a confirmed VAT id: 0% + the note", async () => {
      await seedShop();
      confirming();
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });

      const { context, result } = await priceOne({
        shipping: { countryCode: "DE" },
        userId: customerId,
      });

      expect(context.treatment).toMatchObject({
        kind: "reverse_charge",
        reverseCharge: true,
        noteKey: "tax.note.reverse_charge_goods",
      });
      expect(result.taxMinor).toBe(0);
      expect(result.zeroRatedReason).toBe("reverse_charge");
      // The buyer pays the ex-tax amount: keeping the gross would pocket a tax
      // that is never remitted.
      expect(result.grossMinor).toBe(10000);
    });

    it("AC4 — an unconfirmed VAT id is taxed normally, and the attempt is recorded", async () => {
      await seedShop();
      // No provider installed: the id is well-formed but nothing confirmed it.
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });

      const { context, result } = await priceOne({
        shipping: { countryCode: "DE" },
        userId: customerId,
      });

      expect(context.treatment.reverseCharge).toBe(false);
      expect(context.treatment.reverseChargeDenied).toBe("vat_id_unverified");
      expect(result.taxMinor).toBe(1948);
      expect(context.snapshot.buyer).toMatchObject({
        isBusiness: true,
        vatIdCountry: "DE",
        vatIdSource: "format",
        vatIdUnverified: true,
      });
    });

    it("AC4 — an id the registry rejected is stored as invalid and taxed", async () => {
      await seedShop();
      confirming(false);
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });

      const stored = await prisma.customerTaxProfile.findUniqueOrThrow({
        where: { userId: customerId },
      });
      expect(stored).toMatchObject({ vatIdValid: false, vatIdValidationSource: "vies" });

      const { context } = await priceOne({ shipping: { countryCode: "DE" }, userId: customerId });
      expect(context.treatment.reverseChargeDenied).toBe("vat_id_invalid");
    });

    it("AC5 — IT seller to a US consumer: 0% export with the duties note", async () => {
      await seedShop();
      const { context, result } = await priceOne({ shipping: { countryCode: "US" } });

      expect(context.treatment).toMatchObject({ kind: "export", noteKey: "tax.note.export_goods" });
      expect(result.taxMinor).toBe(0);
      expect(result.netMinor).toBe(10000);
      expect(result.grossMinor).toBeGreaterThan(0);
    });

    it("AC6 — a download to a French consumer is taxed where the customer is", async () => {
      await seedShop();
      const { context, result } = await priceOne({
        supplyKind: "DIGITAL",
        evidence: { billingCountry: "FR", ipCountry: "FR" },
      });

      expect(context.place.reason).toBe("digital_evidence");
      expect(context.zoneKey).toBe("fr");
      expect(result.taxMinor).toBe(2033); // 122.00 inclusive of 20%
      expect(context.snapshot.evidence).toMatchObject({ satisfied: true, agreeing: 2 });
    });

    it("AC7 — disagreeing evidence resolves to billing AND records that it did", async () => {
      await seedShop();
      const { context } = await priceOne({
        supplyKind: "DIGITAL",
        evidence: { billingCountry: "FR", ipCountry: "DE" },
      });

      expect(context.place.reason).toBe("digital_evidence_fallback");
      expect(context.zoneKey).toBe("fr");
      expect(context.snapshot.evidence).toMatchObject({ satisfied: false, conflict: true });
      expect(context.snapshot.evidence.items).toEqual([
        { source: "billingCountry", countryCode: "FR" },
        { source: "ipCountry", countryCode: "DE" },
      ]);
    });

    it("AC8 — under the threshold, a cross-border sale keeps the seller's own rate", async () => {
      await seedShop({ tax_micro_business_origin: true });
      const { context, result } = await priceOne({ shipping: { countryCode: "DE" } });

      expect(context.place.reason).toBe("micro_business_origin");
      expect(context.zoneKey).toBe("world");
      expect(result.taxMinor).toBe(2200);
    });

    it("AC9 — an in-date exemption certificate zero-rates and names its reference", async () => {
      await seedShop();
      await saveCustomerTaxProfile(
        customerId,
        {
          taxExempt: true,
          exemptionReference: "EX-2026-118",
          exemptionValidUntil: new Date("2026-12-31T00:00:00.000Z"),
        },
        { at: AT },
      );

      const { context, result } = await priceOne({
        shipping: { countryCode: "IT" },
        userId: customerId,
      });
      expect(context.treatment.kind).toBe("exempt_customer");
      expect(context.treatment.exemptionReference).toBe("EX-2026-118");
      expect(result.taxMinor).toBe(0);
    });

    it("AC9 — an expired certificate stops exempting, with no admin action", async () => {
      await seedShop();
      await saveCustomerTaxProfile(
        customerId,
        {
          taxExempt: true,
          exemptionReference: "EX-2026-118",
          exemptionValidUntil: new Date("2026-01-01T00:00:00.000Z"),
        },
        { at: AT },
      );

      const { context, result } = await priceOne({
        shipping: { countryCode: "IT" },
        userId: customerId,
      });
      expect(context.treatment.kind).toBe("domestic");
      expect(context.treatment.certificateExpired).toBe(true);
      expect(result.taxMinor).toBe(2200);
    });

    it("an exempt customer group zero-rates without any certificate", async () => {
      await seedShop();
      const { context, result } = await priceOne({
        shipping: { countryCode: "IT" },
        userId: customerId,
        groupTaxExempt: true,
      });
      expect(context.treatment.kind).toBe("exempt_customer");
      expect(result.taxMinor).toBe(0);
    });
  });

  describe("rules drive it, and an undeclared seller changes nothing", () => {
    it("taxes every destination domestically until an origin country is declared", async () => {
      await seedShop({ tax_origin_country: "" });
      for (const country of ["IT", "US", "DE"]) {
        const { context } = await priceOne({ shipping: { countryCode: country } });
        expect(context.treatment.kind).toBe("domestic");
        expect(context.treatment.zeroRated).toBeNull();
      }
    });

    it("honours a seller who switched export zero-rating off", async () => {
      await seedShop({ tax_export_zero_rated: false });
      const { result } = await priceOne({ shipping: { countryCode: "US" } });
      expect(result.taxMinor).toBe(2200);
    });

    it("honours a seller who switched reverse charge off", async () => {
      await seedShop({ tax_reverse_charge: false });
      confirming();
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });

      const { context, result } = await priceOne({
        shipping: { countryCode: "DE" },
        userId: customerId,
      });
      expect(context.treatment.reverseChargeDenied).toBe("disabled");
      expect(result.taxMinor).toBe(1948);
    });

    it("keeps the gross on a zero-rated sale when the seller opts in", async () => {
      await seedShop({ tax_zero_rated_keeps_gross: true });
      const { result } = await priceOne({ shipping: { countryCode: "US" } });
      expect(result.grossMinor).toBe(12200);
      expect(result.taxMinor).toBe(0);
    });

    it("reads the customer's location from billing alone under prefer_billing", async () => {
      await seedShop({ tax_digital_evidence: "prefer_billing" });
      const { context } = await priceOne({
        supplyKind: "DIGITAL",
        evidence: { billingCountry: "FR", ipCountry: "DE", paymentCountry: "DE" },
      });
      expect(context.zoneKey).toBe("fr");
      expect(context.place.reason).toBe("digital_evidence");
    });

    it("treats a non-EU instance's foreign sales as exports, by data alone", async () => {
      await prisma.country.updateMany({ data: { isEu: false } });
      await seedShop();
      expect((await priceOne({ shipping: { countryCode: "DE" } })).context.treatment.kind).toBe(
        "export",
      );
    });
  });

  describe("the snapshot", () => {
    it("freezes the whole reasoning onto the order", async () => {
      await seedShop();
      confirming();
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
      const { context } = await priceOne({
        shipping: { countryCode: "DE" },
        userId: customerId,
      });

      const order = await prisma.order.create({
        data: {
          orderNumber: "DEMO-2026-1",
          email: "buyer@x.com",
          subtotalCents: 12200,
          totalCents: 12200,
          netCents: 12200,
          vatCents: 0,
        },
      });
      await saveOrderTaxSnapshot(order.id, context.snapshot as unknown as Prisma.InputJsonValue);

      const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored.taxSnapshot).toMatchObject({
        originCountry: "IT",
        place: { countryCode: "DE", basisUsed: "destination", reason: "basis" },
        zone: { key: "de", level: "country" },
        treatment: {
          kind: "reverse_charge",
          reverseCharge: true,
          noteKey: "tax.note.reverse_charge_goods",
        },
        buyer: { isBusiness: true, vatIdCountry: "DE", vatIdValid: true, vatIdSource: "vies" },
      });
    });

    it("never stores the VAT number itself — only what was proven about it", async () => {
      await seedShop();
      confirming();
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
      const { context } = await priceOne({
        shipping: { countryCode: "DE" },
        userId: customerId,
      });
      expect(JSON.stringify(context.snapshot)).not.toContain(DE_VAT);
    });
  });

  describe("the customer's own tax details", () => {
    const put = (payload: Record<string, unknown>, cookie = customerCookie) =>
      app.inject({ method: "PUT", url: "/me/tax-profile", headers: { cookie }, payload });

    it("accepts a valid VAT id and reports it as unconfirmed without a registry", async () => {
      const response = await put({ isBusiness: true, businessName: "Acme", vatId: IT_VAT });
      expect(response.statusCode).toBe(200);
      expect(response.json().profile).toMatchObject({
        isBusiness: true,
        vatId: IT_VAT,
        vatIdCountry: "IT",
        vatIdValidationSource: "format",
        vatIdConfirmed: false,
      });
    });

    it("marks it confirmed once a registry vouches for it", async () => {
      confirming();
      const response = await put({ isBusiness: true, vatId: DE_VAT });
      expect(response.json().profile).toMatchObject({
        vatIdConfirmed: true,
        vatIdValidationSource: "vies",
        vatIdRegisteredName: "Acme GmbH",
      });
    });

    it("refuses a malformed VAT id with a field error", async () => {
      const response = await put({ vatId: "IT123" });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.details.fields.vatId).toBeTruthy();
    });

    it("clears every validation field when the id is removed", async () => {
      confirming();
      await put({ isBusiness: true, vatId: DE_VAT });
      const response = await put({ vatId: null });
      expect(response.json().profile).toMatchObject({
        vatId: null,
        vatIdValid: null,
        vatIdValidationSource: null,
        vatIdConfirmed: false,
      });
    });

    it("cannot exempt itself — the field is refused before the service sees it", async () => {
      const response = await put({ taxExempt: true, exemptionReference: "SELF" });
      // Until BUG-API-01 `taxExempt` was stripped and this returned 200, so a
      // customer granting themselves an exemption was told it had worked.
      expect(response.statusCode).toBe(400);
      expect(response.json().error.details.fields).toHaveProperty("taxExempt");
      expect((await getBuyerTaxStatus(customerId)).certificate).toBeNull();
    });

    it("is private: an anonymous caller gets 401", async () => {
      const response = await app.inject({ method: "GET", url: "/me/tax-profile" });
      expect(response.statusCode).toBe(401);
    });

    it("reads back an empty profile rather than 404 for a customer with none", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/me/tax-profile",
        headers: { cookie: customerCookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().profile).toMatchObject({ isBusiness: false, vatId: null });
    });
  });

  describe("the admin surface", () => {
    const validate = (payload: Record<string, unknown>, cookie = adminCookie) =>
      app.inject({
        method: "POST",
        url: "/admin/tax/vat-id/validate",
        headers: { cookie },
        payload,
      });

    it("checks a VAT id offline and says so", async () => {
      const response = await validate({ vatId: " it 000-000.102 15" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        vatId: IT_VAT,
        countryCode: "IT",
        valid: true,
        checksumVerified: true,
        unverified: true,
        confirmed: false,
      });
    });

    it("reports why a bad id was refused", async () => {
      expect((await validate({ vatId: "IT00000010216" })).json()).toMatchObject({
        valid: false,
        reason: "bad_checksum",
      });
    });

    it("writes a customer's exemption, which the pricing path then honours", async () => {
      await seedShop();
      const response = await app.inject({
        method: "PUT",
        url: `/admin/tax/customers/${customerId}/tax-profile`,
        headers: { cookie: adminCookie },
        payload: {
          taxExempt: true,
          exemptionReference: "EX-9",
          exemptionValidUntil: "2027-01-01T00:00:00.000Z",
        },
      });
      expect(response.statusCode).toBe(200);

      const { result } = await priceOne({ shipping: { countryCode: "IT" }, userId: customerId });
      expect(result.taxMinor).toBe(0);
    });

    it("refuses an exemption with no certificate reference", async () => {
      const response = await app.inject({
        method: "PUT",
        url: `/admin/tax/customers/${customerId}/tax-profile`,
        headers: { cookie: adminCookie },
        payload: { taxExempt: true },
      });
      expect(response.statusCode).toBe(422);
    });

    it("lets an admin vouch for an id the registry could not confirm", async () => {
      await seedShop();
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });

      const response = await app.inject({
        method: "POST",
        url: `/admin/tax/customers/${customerId}/vat-id/confirm`,
        headers: { cookie: adminCookie },
        payload: { valid: true, note: "Checked by phone" },
      });
      expect(response.json().profile).toMatchObject({
        vatIdValidationSource: "manual",
        vatIdConfirmed: true,
      });

      const { context } = await priceOne({ shipping: { countryCode: "DE" }, userId: customerId });
      expect(context.treatment.kind).toBe("reverse_charge");
    });

    it("🔴 F-209: with the setting on VIES, the registry is asked and its answer counts", async () => {
      await seedShop();
      await prisma.setting.upsert({
        where: { key: "vat_id_provider" },
        update: { value: "vies" },
        create: {
          key: "vat_id_provider",
          group: "commerce",
          label: "Registry",
          type: "SELECT",
          value: "vies",
        },
      });
      const asked = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response(JSON.stringify({ isValid: true, name: "Acme GmbH" })));
      try {
        const saved = await saveCustomerTaxProfile(
          customerId,
          { isBusiness: true, vatId: DE_VAT },
          { at: AT },
        );
        expect(asked).toHaveBeenCalledTimes(1);
        expect(String(asked.mock.calls[0]![0])).toContain(`/DE/vat/${DE_VAT.slice(2)}`);
        expect(saved).toMatchObject({
          vatIdValid: true,
          vatIdValidationSource: "vies",
          vatIdRegisteredName: "Acme GmbH",
        });
      } finally {
        asked.mockRestore();
      }
      const { context } = await priceOne({ shipping: { countryCode: "DE" }, userId: customerId });
      expect(context.treatment.kind).toBe("reverse_charge");
    });

    it("🔴 F-145: a profile saved again with the same id keeps the confirmation", async () => {
      await saveCustomerTaxProfile(customerId, { vatId: DE_VAT }, { at: AT });
      await confirmCustomerVatIdManually(customerId);
      const same = `${DE_VAT.slice(0, 2)} ${DE_VAT.slice(2)}`.toLowerCase();
      const saved = await saveCustomerTaxProfile(customerId, { businessName: "B", vatId: same });
      expect(saved).toMatchObject({
        businessName: "B",
        vatId: DE_VAT,
        vatIdValidationSource: "manual",
      });

      // Another number is another question, and it is asked.
      const other = await saveCustomerTaxProfile(customerId, { vatId: IT_VAT });
      expect(other.vatIdValidationSource).toBe("format");
    });

    it("audits the manual confirmation with the id masked, never in full", async () => {
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
      await app.inject({
        method: "POST",
        url: `/admin/tax/customers/${customerId}/vat-id/confirm`,
        headers: { cookie: adminCookie },
        payload: { valid: true },
      });

      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: "vat_id.confirm" },
      });
      expect(JSON.stringify(entry.metadata)).toContain("DE•••••••76");
      expect(JSON.stringify(entry.metadata)).not.toContain(DE_VAT);
    });

    it("is closed to an admin without orders:manage", async () => {
      expect((await validate({ vatId: IT_VAT }, editorCookie)).statusCode).toBe(403);
      const read = await app.inject({
        method: "GET",
        url: `/admin/tax/customers/${customerId}/tax-profile`,
        headers: { cookie: editorCookie },
      });
      expect(read.statusCode).toBe(403);
    });

    it("is closed to an anonymous caller", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/admin/tax/customers/${customerId}/tax-profile`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("404s for a user who does not exist", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/tax/customers/nope/tax-profile",
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(404);
    });
  });

  describe("GDPR", () => {
    it("erases the tax profile when a user is erased", async () => {
      await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
      const admin = await prisma.user.findFirstOrThrow({
        where: { roleAssignments: { some: { role: { key: "super_admin" } } } },
      });

      const response = await app.inject({
        method: "DELETE",
        url: `/admin/users/${customerId}`,
        headers: { cookie: `access_token=${app.jwt.sign({ userId: admin.id })}` },
      });
      expect(response.statusCode).toBe(204);
      expect(await prisma.customerTaxProfile.count({ where: { userId: customerId } })).toBe(0);
    });
  });
});
