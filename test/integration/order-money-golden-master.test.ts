import { writeFileSync } from "node:fs";
import { join } from "node:path";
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
const golden = (
  await import("../fixtures/order-money-golden-master.json", { with: { type: "json" } })
).default as Record<string, unknown>;

/**
 * A golden master of what every order path CHARGES (#550).
 *
 * Captured from the code as it stood before the shipping-tax-class fix, and
 * committed, so that a change to the tax plumbing has to say out loud which
 * figures it moves. The same discipline M38 D38.4 used, for the same reason: a
 * money change that nobody notices is discovered by an accountant.
 *
 * To re-capture after a DELIBERATE change:
 *
 *     GOLDEN_MASTER=write npx vitest run test/integration/order-money-golden-master.test.ts
 *
 * and then read the diff on the fixture before committing it. A re-capture with
 * an unexplained diff is the failure this file exists to prevent.
 */
const FIXTURE = join(import.meta.dirname, "../fixtures/order-money-golden-master.json");
const WRITING = process.env.GOLDEN_MASTER === "write";

describe("what an order charges, pinned (#550)", () => {
  let app: FastifyInstance;
  const captured: Record<string, unknown> = {};

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    if (WRITING) writeFileSync(FIXTURE, `${JSON.stringify(captured, null, 2)}\n`);
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await bustCurrencyCache();
    await bustSaleRules();
  });

  let nextSlug = 0;

  async function seedShop(values: Prisma.InputJsonObject): Promise<void> {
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
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: zone.id,
          name: "VAT 22%",
          components: [{ key: "vat", label: "VAT", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: reduced.id,
          taxZoneId: zone.id,
          name: "VAT 10%",
          components: [{ key: "vat", label: "VAT", percent: 10 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });
    await bustCurrencyCache();
    await bustSaleRules();
  }

  async function makeMethod(taxClassKey?: string): Promise<string> {
    const zone = await prisma.shippingZone.create({
      data: { name: `Zone ${(nextSlug += 1)}`, countryCodes: ["IT", "US"] },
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

  const address = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };
  const usAddress = { address1: "5th Ave", city: "New York", zip: "10001", countryCode: "US" };

  interface Case {
    name: string;
    values: Prisma.InputJsonObject;
    methodTaxClass?: string | undefined;
    lineTaxClass?: string | undefined;
    kinds?: string[];
    destination?: typeof address;
    discountMinor?: number;
  }

  const CASES: Case[] = [
    // Nothing to send, so no courier is involved at all.
    { name: "services only, inclusive", values: { tax_behavior: "INCLUSIVE" }, kinds: ["SERVICE"] },
    { name: "services only, exclusive", values: { tax_behavior: "EXCLUSIVE" }, kinds: ["SERVICE"] },
    { name: "services only, no tax", values: { tax_behavior: "NONE" }, kinds: ["SERVICE"] },
    { name: "with a courier, no method class", values: { tax_behavior: "INCLUSIVE" } },
    // ⭐ The case #550 is about: the courier declares its own class.
    {
      name: "with a courier under its own reduced class",
      values: { tax_behavior: "INCLUSIVE" },
      methodTaxClass: "reduced",
    },
    {
      name: "with a courier under its own reduced class, exclusive",
      values: { tax_behavior: "EXCLUSIVE" },
      methodTaxClass: "reduced",
    },
    // A LINE that names its own class. Never set by any path before M39, so
    // this pins what it does today rather than what it should do.
    {
      name: "a line under its own reduced class",
      values: { tax_behavior: "INCLUSIVE" },
      lineTaxClass: "reduced",
    },
    {
      name: "mixed physical and digital",
      values: { tax_behavior: "INCLUSIVE", require_account: false },
      kinds: ["PHYSICAL", "DIGITAL"],
    },
    // A service in the same basket as goods is its own supply (#1301): the
    // courier's fee and its tax ride on the goods alone, and the discount is
    // shared between the two in proportion to what each is worth.
    {
      name: "mixed physical and service, a discount",
      values: { tax_behavior: "INCLUSIVE" },
      kinds: ["PHYSICAL", "SERVICE"],
      discountMinor: 10000,
    },
    {
      name: "a discount, inclusive",
      values: { tax_behavior: "INCLUSIVE" },
      discountMinor: 10000,
    },
    {
      name: "shipped out of the union",
      values: { tax_behavior: "INCLUSIVE" },
      destination: usAddress,
    },
  ];

  for (const testCase of CASES) {
    it(`pins: ${testCase.name}`, async () => {
      await seedShop(testCase.values);
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      const kinds = testCase.kinds ?? ["PHYSICAL"];
      const entries = await Promise.all(
        kinds.map(async (kind, index) => {
          const slug = `piece-${(nextSlug += 1)}`;
          return prisma.entry.create({
            data: {
              contentTypeId: type.id,
              title: slug,
              slug,
              status: "PUBLISHED",
              data: {
                price_cents: index === 0 ? 100000 : 50000,
                availability: "in_stock",
                product_kind: kind,
              },
            },
          });
        }),
      );

      // A basket with anything physical in it needs a courier, exactly as
      // checkout insists — these cases are the real paths, not contrivances.
      const needsCourier = kinds.includes("PHYSICAL");
      const methodId = needsCourier ? await makeMethod(testCase.methodTaxClass) : undefined;
      const ctx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: null });

      const composition = await composeOrder({
        userId: null,
        currency: ctx.currency,
        priceContext: ctx,
        lines: entries.map((entry, index) => ({
          id: entry.id,
          productEntryId: entry.id,
          quantity: 1,
          unitPriceMinor: index === 0 ? 100000 : 50000,
          kind: (kinds[index] ?? "PHYSICAL") as "PHYSICAL",
          ...(testCase.lineTaxClass ? { taxClassKey: testCase.lineTaxClass } : {}),
        })),
        discountMinor: testCase.discountMinor ?? 0,
        couponCodes: [],
        ...(methodId ? { shipping: { methodId, address: testCase.destination ?? address } } : {}),
      });

      const { money } = composition;
      const actual = {
        subtotalMinor: money.subtotalMinor,
        discountMinor: money.discountMinor,
        shippingMinor: money.shippingMinor,
        totalMinor: money.totalMinor,
        netMinor: money.netMinor,
        taxMinor: money.taxMinor,
        breakdown: money.breakdown,
        // The line ids are cuids and differ every run; the POSITION is the
        // stable identity, and what is being pinned is the money on it.
        lines: money.lines.map((line, index) => ({ ...line, id: `line-${index}` })),
      };
      captured[testCase.name] = actual;
      if (!WRITING) {
        expect(actual).toEqual(golden[testCase.name]);
      }
    });
  }
});
