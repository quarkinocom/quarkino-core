import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { composeOrder } = await import("../../src/services/order/order-composition.js");
const { buildPriceContext } = await import("../../src/services/catalog/price.service.js");
const { PRODUCT_TYPE_KEY } = await import("../../src/services/catalog/catalog-read.service.js");
const { asAdmin } = await import("../helpers/actors.js");

/**
 * M39 T39.1a — the shared composition pipeline.
 *
 * The pipeline is what stops the storefront and the order desk drifting apart,
 * so the properties asserted here are the ones that make it safe to call from
 * two places: it writes nothing, it is deterministic, and it still answers the
 * mixed-basket, digital-only and own-tax-class questions the tail of
 * `createOrderFromCart` used to answer inline.
 */
describe("order composition pipeline (M39 T39.1a)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await bustCurrencyCache();
    await bustSaleRules();
  });

  async function seedShop(values: Prisma.InputJsonObject = {}): Promise<void> {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values } },
      },
    });
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const reduced = await prisma.taxClass.create({ data: { key: "reduced", name: "Reduced" } });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: world.id,
          name: "VAT 22%",
          components: [{ key: "vat", label: "VAT", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: reduced.id,
          taxZoneId: world.id,
          name: "VAT 10%",
          components: [{ key: "vat", label: "VAT", percent: 10 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });
    await bustCurrencyCache();
    await bustSaleRules();
  }

  let nextSlug = 0;

  async function makeProduct(priceCents: number, kind = "PHYSICAL"): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: {
          price_cents: priceCents,
          availability: "in_stock",
          product_kind: kind,
          reference: `REF-${slug}`,
        },
      },
    });
    return entry.id;
  }

  /** A courier that will quote for anywhere, optionally under its own class. */
  async function makeMethod(taxClassKey?: string): Promise<string> {
    const zone = await prisma.shippingZone.create({
      data: { name: `Everywhere ${(nextSlug += 1)}`, countryCodes: ["IT", "US", "FR"] },
    });
    const method = await prisma.shippingMethod.create({
      data: {
        key: `courier-${nextSlug}`,
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
        ...(taxClassKey ? { taxClassKey } : {}),
      },
    });
    await prisma.shippingRate.create({
      data: { zoneId: zone.id, methodId: method.id, amountMinor: 1500, currencyCode: "EUR" },
    });
    return method.id;
  }

  const address = {
    address1: "Via Roma 1",
    city: "Rome",
    zip: "00100",
    countryCode: "IT",
  };

  async function priceContext() {
    return buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: null });
  }

  /** Every row in the public schema, so a stray write cannot hide in a table. */
  async function rowCounts(): Promise<Record<string, number>> {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`;
    const counts: Record<string, number> = {};
    for (const { table_name: name } of tables) {
      const [row] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*)::bigint AS n FROM "${name}"`,
      );
      counts[name] = Number(row?.n ?? 0);
    }
    return counts;
  }

  it("AC3 — writes nothing and answers the same twice", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE" });
    const methodId = await makeMethod();
    const entryId = await makeProduct(120000);
    const ctx = await priceContext();

    const input = {
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        {
          id: entryId,
          productEntryId: entryId,
          quantity: 1,
          unitPriceMinor: 120000,
          kind: "PHYSICAL" as const,
        },
      ],
      discountMinor: 0,
      couponCodes: [],
      shipping: { methodId, address },
    };

    const before = await rowCounts();
    const first = await composeOrder(input);
    const second = await composeOrder(input);
    const after = await rowCounts();

    expect(after).toEqual(before);
    expect(second.money).toEqual(first.money);
    expect(second.shipping.decision).toEqual(first.shipping.decision);
    // Everything in the snapshot except the two timestamps it stamps itself.
    expect(second.rulesSnapshot?.money).toEqual(first.rulesSnapshot?.money);
    expect(second.rulesSnapshot?.pricing).toEqual(first.rulesSnapshot?.pricing);
    expect(second.rulesSnapshot?.shipping).toEqual(first.rulesSnapshot?.shipping);
    expect(second.rulesSnapshot?.tax.rates).toEqual(first.rulesSnapshot?.tax.rates);
  });

  it("AC4 — an all-digital basket needs no method, no address and no fee", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE", require_account: false });
    const entryId = await makeProduct(50000, "DIGITAL");
    const ctx = await priceContext();

    const composition = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        {
          id: entryId,
          productEntryId: entryId,
          quantity: 1,
          unitPriceMinor: 50000,
          kind: "DIGITAL",
        },
      ],
      discountMinor: 0,
      couponCodes: [],
    });

    expect(composition.requiresShipping).toBe(false);
    expect(composition.shipping.amountMinor).toBe(0);
    expect(composition.shipping.shipTo).toBeNull();
    expect(composition.shipping.method).toBeNull();
    expect(composition.money.totalMinor).toBe(50000);
  });

  it("AC2 — a mixed basket resolves two tax contexts, one per supply kind", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE", require_account: false });
    const methodId = await makeMethod();
    const bagId = await makeProduct(120000);
    const guideId = await makeProduct(50000, "DIGITAL");
    const ctx = await priceContext();

    const composition = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        { id: bagId, productEntryId: bagId, quantity: 1, unitPriceMinor: 120000, kind: "PHYSICAL" },
        {
          id: guideId,
          productEntryId: guideId,
          quantity: 1,
          unitPriceMinor: 50000,
          kind: "DIGITAL",
        },
      ],
      discountMinor: 0,
      couponCodes: [],
      shipping: { methodId, address },
    });

    expect(composition.taxContexts.DIGITAL?.snapshot.supplyKind).toBe("DIGITAL");
    // The bag is supplied where it is delivered; the guide where the customer
    // is. Both lines still carry their own net and tax.
    expect(composition.lineMoney.get(bagId)?.netMinor).toBeGreaterThan(0);
    expect(composition.lineMoney.get(guideId)?.netMinor).toBeGreaterThan(0);
  });

  describe("a SERVICE line is taxed by the SERVICE rule, in an order as in the preview (#1301)", () => {
    // A bag at the reduced rate, a membership at the standard one, and a
    // courier. `highest_rate` taxes the fee at the highest rate among the lines
    // it travels with, so the fee's tax says which lines those are: a service
    // is not carried by the courier, any more than a file is (T29.15 AC3).
    async function mixedBasket() {
      await seedShop({
        tax_behavior: "INCLUSIVE",
        tax_origin_country: "IT",
        tax_shipping_basis: "highest_rate",
        require_account: false,
      });
      const methodId = await makeMethod();
      const bagId = await makeProduct(10000);
      const membershipId = await makeProduct(10000, "SERVICE");
      const ctx = await priceContext();
      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: [
          {
            id: bagId,
            productEntryId: bagId,
            quantity: 1,
            unitPriceMinor: 10000,
            kind: "PHYSICAL",
            taxClassKey: "reduced",
          },
          {
            id: membershipId,
            productEntryId: membershipId,
            quantity: 1,
            unitPriceMinor: 10000,
            kind: "SERVICE",
          },
        ],
        discountMinor: 0,
        couponCodes: [],
        shipping: { methodId, address },
      });
      return { composition, bagId, membershipId };
    }

    it("the line is taxed under the context the preview answers with for SERVICE", async () => {
      const { composition } = await mixedBasket();
      const { cookie } = await asAdmin(app, ["settings:manage"]);
      const preview = await app.inject({
        method: "GET",
        url: `/admin/tax/resolve?country=IT&typeKey=${PRODUCT_TYPE_KEY}&supplyKind=SERVICE`,
        headers: { cookie },
      });
      expect(preview.statusCode).toBe(200);

      // The order asked the tax engine about SERVICE, as the preview does, and
      // not about the goods it shipped with.
      const service = composition.taxContexts.SERVICE;
      expect(service?.snapshot.supplyKind).toBe("SERVICE");
      expect(composition.taxContext.snapshot.supplyKind).toBe("PHYSICAL");
      // …and the two agree on where, by which basis, at what rate, and on
      // why: one address is one item of evidence to both (#1317).
      const place = preview.json().place as {
        countryCode: string;
        basisUsed: string;
        reason: string;
      };
      expect(service?.snapshot.place).toMatchObject({
        countryCode: place.countryCode,
        basisUsed: place.basisUsed,
        reason: place.reason,
      });
      expect(place.reason).toBe("digital_evidence_fallback");
      // The membership names no class, so both answer for the shop's default.
      expect(service?.rates["default"]).toEqual(preview.json().rate.components);
      expect(preview.json().rate.components).toEqual([{ key: "vat", label: "VAT", percent: 22 }]);
    });

    it("the courier's fee is the goods', so the service's rate never taxes it", async () => {
      const { composition, bagId, membershipId } = await mixedBasket();

      // €100.00 at 22% is €81.97 net + €18.03 tax; €100.00 at 10% is €90.91 +
      // €9.09; the €15.00 fee at the bag's 10% is €13.64 + €1.36. With the
      // membership in the goods' context, the fee took ITS 22%: €2.70.
      expect(composition.lineMoney.get(membershipId)?.taxMinor).toBe(1803);
      expect(composition.lineMoney.get(bagId)?.taxMinor).toBe(909);
      expect(
        composition.money.breakdown
          .map((component) => [component.percent, component.amountMinor])
          .sort(([a], [b]) => a! - b!),
      ).toEqual([
        [10, 909 + 136],
        [22, 1803],
      ]);
      expect(composition.money.totalMinor).toBe(21500);
      expect(composition.money.netMinor + composition.money.taxMinor).toBe(21500);
    });
  });

  describe("a download or a service is taxed where the customer is, from the evidence checkout has (#1324)", () => {
    // An Italian shop, France taxed at 20%, and a customer in France.
    async function frenchCustomerShop(values: Prisma.InputJsonObject = {}) {
      await seedShop({
        tax_behavior: "INCLUSIVE",
        tax_origin_country: "IT",
        require_account: false,
        ...values,
      });
      await prisma.country.create({ data: { code: "FR", name: "France", isEu: true } });
      const standard = await prisma.taxClass.findUniqueOrThrow({ where: { key: "standard" } });
      const france = await prisma.taxZone.create({
        data: { key: "fr", name: "France", countryCodes: ["FR"] },
      });
      await prisma.taxRate.create({
        data: {
          taxClassId: standard.id,
          taxZoneId: france.id,
          name: "TVA 20%",
          components: [{ key: "vat", label: "TVA", percent: 20 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      });
      await bustSaleRules();
    }

    async function download(customerLocation?: {
      billingCountry?: string | null;
      ipCountry?: string | null;
    }) {
      const entryId = await makeProduct(12000, "DIGITAL");
      const ctx = await priceContext();
      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: [
          {
            id: entryId,
            productEntryId: entryId,
            quantity: 1,
            unitPriceMinor: 12000,
            kind: "DIGITAL",
          },
        ],
        discountMinor: 0,
        couponCodes: [],
        ...(customerLocation ? { customerLocation } : {}),
      });
      return { composition, entryId };
    }

    it("two agreeing items put the sale in the customer's state, at its rate", async () => {
      await frenchCustomerShop();
      const { composition, entryId } = await download({ billingCountry: "FR", ipCountry: "fr" });

      const digital = composition.taxContexts.DIGITAL!.snapshot;
      expect(digital.place).toMatchObject({ countryCode: "FR", reason: "digital_evidence" });
      expect(digital.evidence).toMatchObject({ satisfied: true, agreeing: 2, conflict: false });
      expect(digital.evidence.items).toEqual([
        { source: "billingCountry", countryCode: "FR" },
        { source: "ipCountry", countryCode: "FR" },
      ]);
      // €120.00 including the French 20%, not the Italian 22%.
      expect(composition.lineMoney.get(entryId)?.taxMinor).toBe(2000);
    });

    it("the billing country alone decides, and the snapshot says the bar was not met", async () => {
      await frenchCustomerShop();
      const { composition, entryId } = await download({ billingCountry: "FR" });

      const digital = composition.taxContexts.DIGITAL!.snapshot;
      expect(digital.place).toMatchObject({
        countryCode: "FR",
        reason: "digital_evidence_fallback",
      });
      expect(digital.evidence).toMatchObject({ satisfied: false, agreeing: 1 });
      expect(composition.lineMoney.get(entryId)?.taxMinor).toBe(2000);
    });

    it("contradicting items are recorded as a conflict, and billing is the tie-break", async () => {
      await frenchCustomerShop();
      const { composition } = await download({ billingCountry: "FR", ipCountry: "IT" });

      const digital = composition.taxContexts.DIGITAL!.snapshot;
      expect(digital.place).toMatchObject({
        countryCode: "FR",
        reason: "digital_evidence_fallback",
      });
      expect(digital.evidence).toMatchObject({ satisfied: false, conflict: true });
    });

    it("a mixed basket weighs the delivery country and the edge's country as two items", async () => {
      await frenchCustomerShop();
      const methodId = await makeMethod();
      const bagId = await makeProduct(10000);
      const guideId = await makeProduct(12000, "DIGITAL");
      const ctx = await priceContext();
      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: [
          {
            id: bagId,
            productEntryId: bagId,
            quantity: 1,
            unitPriceMinor: 10000,
            kind: "PHYSICAL",
          },
          {
            id: guideId,
            productEntryId: guideId,
            quantity: 1,
            unitPriceMinor: 12000,
            kind: "DIGITAL",
          },
        ],
        discountMinor: 0,
        couponCodes: [],
        shipping: { methodId, address: { ...address, countryCode: "FR" } },
        customerLocation: { ipCountry: "FR" },
      });

      const digital = composition.taxContexts.DIGITAL!.snapshot;
      expect(digital.place.reason).toBe("digital_evidence");
      expect(digital.evidence.items).toEqual([
        { source: "ipCountry", countryCode: "FR" },
        { source: "shippingCountry", countryCode: "FR" },
      ]);
    });

    it("a shop under the threshold that says so still taxes at its own establishment", async () => {
      await frenchCustomerShop({ tax_micro_business_origin: true });
      const { composition, entryId } = await download({ billingCountry: "FR", ipCountry: "FR" });

      const digital = composition.taxContexts.DIGITAL!.snapshot;
      expect(digital.place).toMatchObject({ countryCode: "IT", reason: "micro_business_origin" });
      // The evidence is kept even so: the year the threshold is crossed, it is asked for.
      expect(digital.evidence.items).toHaveLength(2);
      expect(composition.lineMoney.get(entryId)?.taxMinor).toBe(2164);
    });
  });

  describe("the order records every supply it was taxed as (#1316)", () => {
    it("an all-digital order's snapshot is the digital supply's, not the goods'", async () => {
      await seedShop({
        tax_behavior: "INCLUSIVE",
        tax_origin_country: "IT",
        require_account: false,
      });
      const entryId = await makeProduct(12200, "DIGITAL");
      const ctx = await priceContext();
      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: [
          {
            id: entryId,
            productEntryId: entryId,
            quantity: 1,
            unitPriceMinor: 12200,
            kind: "DIGITAL",
          },
        ],
        discountMinor: 0,
        couponCodes: [],
        customerLocation: { billingCountry: "IT", ipCountry: "IT" },
      });

      expect(composition.taxSnapshot.supplyKind).toBe("DIGITAL");
      expect(composition.taxSnapshot.place.reason).toBe("digital_evidence");
      expect(composition.rulesSnapshot?.tax).toEqual(composition.taxSnapshot);
      // One supply: `tax` says all of it, and there is nothing to split.
      expect(composition.rulesSnapshot?.supplies).toBeUndefined();
    });

    it("a mixed order keeps each supply's explanation and its own share of the money", async () => {
      await seedShop({
        tax_behavior: "INCLUSIVE",
        tax_origin_country: "IT",
        require_account: false,
      });
      const methodId = await makeMethod();
      const bagId = await makeProduct(10000);
      const guideId = await makeProduct(12200, "DIGITAL");
      const ctx = await priceContext();
      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: [
          {
            id: bagId,
            productEntryId: bagId,
            quantity: 1,
            unitPriceMinor: 10000,
            kind: "PHYSICAL",
            taxClassKey: "reduced",
          },
          {
            id: guideId,
            productEntryId: guideId,
            quantity: 1,
            unitPriceMinor: 12200,
            kind: "DIGITAL",
          },
        ],
        discountMinor: 0,
        couponCodes: [],
        shipping: { methodId, address: { ...address, countryCode: "US" } },
        customerLocation: { billingCountry: "IT", ipCountry: "IT" },
      });

      // The order's own snapshot stays the goods': what it ships decides its fee.
      expect(composition.taxSnapshot.supplyKind).toBe("PHYSICAL");
      const supplies = composition.rulesSnapshot!.supplies!;
      expect(supplies.map((supply) => supply.supplyKind)).toEqual(["PHYSICAL", "DIGITAL"]);

      const [goods, digital] = supplies;
      // The bag is exported to the US, with its courier: zero-rated, backed out of the price.
      expect(goods!.tax.place.countryCode).toBe("US");
      expect(goods!.tax.treatment.zeroRatedReason).toBe("export");
      expect(goods!.taxMinor).toBe(0);
      // The guide is supplied in Italy, where the evidence puts the customer.
      expect(digital!.tax.place).toMatchObject({ countryCode: "IT", reason: "digital_evidence" });
      expect(digital).toMatchObject({ netMinor: 10000, taxMinor: 2200, grossMinor: 12200 });
      expect(digital!.breakdown).toEqual([
        expect.objectContaining({ key: "vat", percent: 22, amountMinor: 2200 }),
      ]);

      // The shares are the order: nothing is counted twice or left out.
      const sum = (pick: (supply: (typeof supplies)[number]) => number) =>
        supplies.reduce((total, supply) => total + pick(supply), 0);
      expect(sum((supply) => supply.netMinor)).toBe(composition.money.netMinor);
      expect(sum((supply) => supply.taxMinor)).toBe(composition.money.taxMinor);
      expect(sum((supply) => supply.grossMinor)).toBe(composition.money.totalMinor);
    });
  });

  it("AC5 — a method with its own tax class taxes the fee at that class", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE" });
    const methodId = await makeMethod("reduced");
    const entryId = await makeProduct(100000);
    const ctx = await priceContext();

    const composition = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        {
          id: entryId,
          productEntryId: entryId,
          quantity: 1,
          unitPriceMinor: 100000,
          kind: "PHYSICAL",
        },
      ],
      discountMinor: 0,
      couponCodes: [],
      shipping: { methodId, address },
    });

    // The class travels onto the frozen decision, which is what an invoice
    // reprints from, and into the money computation as an `own_class` basis.
    expect(composition.shipping.decision?.taxClassKey).toBe("reduced");
    expect(composition.money.shippingMinor).toBe(1500);

    // …and the RATE behind that class is now actually resolved (#550). Until
    // that fix, `resolveTaxContext` was never handed the method's class key, so
    // the fee silently fell back to the shop's default and this assertion read
    // `[22]` — the feature looked like it worked and charged the wrong rate.
    //
    // Two rows, not one averaged fiction: the goods at 22%, the courier at 10%,
    // which is what an invoice has to print.
    expect(
      composition.money.breakdown.map((component) => [component.percent, component.amountMinor]),
    ).toEqual([
      [22, 18033],
      [10, 136],
    ]);
    // €15.00 inclusive of 10% is €13.64 net + €1.36 tax.
    expect(composition.money.netMinor + composition.money.taxMinor).toBe(
      composition.money.totalMinor,
    );
  });

  it("AC7 — quantity is representable per line and multiplies the money", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE" });
    const entryId = await makeProduct(10000, "SERVICE");
    const ctx = await priceContext();

    const one = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        {
          id: entryId,
          productEntryId: entryId,
          quantity: 1,
          unitPriceMinor: 10000,
          kind: "SERVICE",
        },
      ],
      discountMinor: 0,
      couponCodes: [],
    });
    const three = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        {
          id: entryId,
          productEntryId: entryId,
          quantity: 3,
          unitPriceMinor: 10000,
          kind: "SERVICE",
        },
      ],
      discountMinor: 0,
      couponCodes: [],
    });

    expect(one.money.totalMinor).toBe(10000);
    expect(three.money.totalMinor).toBe(30000);
    expect(three.lineMoney.get(entryId)?.grossMinor).toBe(30000);
  });

  it("pins a fully loaded order's money so a later refactor cannot drift it", async () => {
    await seedShop({ tax_behavior: "INCLUSIVE", require_account: false });
    const methodId = await makeMethod("reduced");
    const bagId = await makeProduct(120000);
    const guideId = await makeProduct(50000, "DIGITAL");
    const ctx = await priceContext();

    const composition = await composeOrder({
      userId: null,
      currency: ctx.currency,
      priceContext: ctx,
      lines: [
        { id: bagId, productEntryId: bagId, quantity: 1, unitPriceMinor: 120000, kind: "PHYSICAL" },
        {
          id: guideId,
          productEntryId: guideId,
          quantity: 1,
          unitPriceMinor: 50000,
          kind: "DIGITAL",
        },
      ],
      // A €100.00 code, as the coupon engine would have resolved it.
      discountMinor: 10000,
      couponCodes: ["WELCOME"],
      shipping: { methodId, address },
    });

    expect(composition.money).toMatchObject({
      subtotalMinor: 170000,
      discountMinor: 10000,
      shippingMinor: 1500,
      totalMinor: 161500,
    });
    expect(composition.money.netMinor + composition.money.taxMinor).toBe(161500);
    // The lines sum back to the goods they came from, to the cent.
    const lineGross = [...composition.lineMoney.values()].reduce((s, l) => s + l.grossMinor, 0);
    expect(lineGross).toBe(160000);
    expect(composition.rulesSnapshot?.couponCodes).toEqual(["WELCOME"]);
    expect(composition.rulesSnapshot?.shipping?.amountMinor).toBe(1500);
  });
});
