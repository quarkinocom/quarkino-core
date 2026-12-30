import { readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What stored data depends on a currency (M76 T76.2, IDEA-76.4 #1315): the
 * `currencyUses` slot, the read-only client its checks read through, and the
 * kernel's currency administration refusing a change a unit's data forbids,
 * with that unit enabled and with it known but disabled.
 *
 * The disabled case is the reason the kernel reads the KNOWN units' checks: a
 * module that is off keeps its rows (M72 T72.3), so an order stored while
 * commerce ran still holds its amounts in its currency's minor units when
 * commerce is switched off, and a minor-unit change then would rescale them
 * silently by the time commerce returns.
 */

vi.mock("../../src/lib/queue/queues.js", async () =>
  (await import("../helpers/queue-mocks.js")).makeQueueMocks(),
);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { FIRST_PARTY_UNITS } = await import("../../src/modules/first-party-units.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { composeUnits, SLOT_SPECS } = await import("../../src/modules/composition.js");
const { composeRegistry } = await import("../../src/modules/compose-registry.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { defineCurrencyUse } = await import("../../src/services/currency/uses/define.js");
const { currencyUsesOf } = await import("../../src/services/currency/uses/registry.js");
const { readOnlyClient } = await import("../../src/database/read-only.js");
const { SCHEMA_DIR, readSchemaSources } = await import("../../src/data/models/schema-source.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { updateCurrencyForAdmin } =
  await import("../../src/services/currency/currency-admin.service.js");

type Composition = ReturnType<typeof composeUnits>;

const EVERY = composeSelection(selectModules("all"), undefined);
/** Content alone, with commerce known and off: what an instance without the shop composes. */
const WITHOUT_COMMERCE = composeSelection(selectModules(["content"]), undefined);

const within = <T>(composition: Composition, fn: () => Promise<T>) =>
  runInComposition(composition, fn);

const noop = defineCurrencyUse({
  key: "probe_uses.nothing",
  guards: ["deactivate"],
  find: async () => [],
});

describe("the slot", () => {
  /** Every table that stores integer minor units beside a currency column (#1331), by owner. */
  const KERNEL_USES = [
    "kernel:kernel.notification-attempts",
    "kernel:kernel.model-usage",
    "kernel:kernel.bulk-translation-runs",
  ];
  // The wallet's own since M80 T80.2: its tables are its module's.
  const WALLET_USES = [
    "wallet:wallet.wallets",
    "wallet:wallet.deposits",
    "wallet:wallet.top-up-products",
  ];
  // The payments module's own since M81 T81.7, for the same reason.
  const PAYMENTS_USES = ["payments:payments.payment-transactions"];
  const COMMERCE_USES = [
    "commerce:commerce.orders",
    "commerce:commerce.sale-config",
    "commerce:commerce.order-refund-attempts",
    "commerce:commerce.legal-documents",
    "commerce:commerce.subscription-charge-attempts",
    "commerce:commerce.subscription-cycles",
    "commerce:commerce.entry-prices",
    "commerce:commerce.entry-price-history",
    "commerce:commerce.campaigns",
    "commerce:commerce.shipping-rates",
    "commerce:commerce.shipments",
    "commerce:commerce.stock-movements",
    "commerce:commerce.inventory-items",
    "commerce:commerce.gift-packaging-prices",
  ];
  /**
   * The checks the core's units contribute. The lists above are the core's:
   * a project built on it (#1380) contributes checks of its own beside them,
   * which `a unit outside the core` below holds.
   */
  const CORE = new Set(FIRST_PARTY_UNITS.map((unit) => unit.id));
  const owned = (composition: Composition) =>
    composition
      .slot<{ key: string }>("currencyUses")
      .owned.filter(({ owner }) => CORE.has(owner))
      .map(({ owner, entry }) => `${owner}:${entry.key}`);

  it("composes the kernel's checks, then commerce's, each from the unit that owns its table", () => {
    expect(owned(composeUnits(FIRST_PARTY_UNITS))).toEqual([
      ...KERNEL_USES,
      ...WALLET_USES,
      ...PAYMENTS_USES,
      ...COMMERCE_USES,
    ]);
  });

  it("holds commerce's checks where commerce is known and off, and composes none of them", () => {
    expect(owned(WITHOUT_COMMERCE)).toEqual(KERNEL_USES);
    expect(owned(WITHOUT_COMMERCE.known!)).toEqual([
      ...KERNEL_USES,
      ...WALLET_USES,
      ...PAYMENTS_USES,
      ...COMMERCE_USES,
    ]);
  });

  it("refuses a check that guards nothing, guards what a currency has not, or has no find", () => {
    expect(() => defineCurrencyUse({ ...noop, guards: [] })).toThrow(/guards no change/);
    expect(() => defineCurrencyUse({ ...noop, guards: ["rename" as "deactivate"] })).toThrow(
      /guards "rename", which is not a change a currency has/,
    );
    expect(() => defineCurrencyUse({ ...noop, find: undefined as never })).toThrow(
      /does not implement `find`/,
    );
    expect(() => defineCurrencyUse({ ...noop, key: "Not a key" })).toThrow(/<unit>\.<name>/);
  });

  it("refuses a check keyed by another unit than the one contributing it", () => {
    expect(() =>
      composeRegistry(SLOT_SPECS.currencyUses, [
        { id: "probe_other", contributes: { currencyUses: [noop] } },
      ]),
    ).toThrow(/"probe_other" contributes the currency use "probe_uses.nothing", whose key names/);
  });
});

describe("a check reads, and cannot write", () => {
  const db = readOnlyClient(prisma);

  it("reads each model", async () => {
    await resetDatabase();
    expect(await db.currency.count()).toBe(0);
    expect(await db.order.findMany({ take: 1 })).toEqual([]);
  });

  it("refuses a write, a transaction and raw SQL, naming each, even past the types", () => {
    const loose = db as unknown as Record<string, Record<string, unknown>>;
    expect(() => loose.order!.update).toThrow(/cannot "order\.update"/);
    expect(() => loose.currency!.deleteMany).toThrow(/cannot "currency\.deleteMany"/);
    expect(() => loose.$transaction).toThrow(/cannot "\$transaction"/);
    expect(() => loose.$executeRaw).toThrow(/cannot "\$executeRaw"/);
    expect(() => loose.$queryRaw).toThrow(/cannot "\$queryRaw"/);
    // And the types refuse them before anything runs (checked by the
    // typecheck; never called, since the client would throw).
    const typesOnly = () => {
      // @ts-expect-error a read-only client has no update
      void db.order.update;
      // @ts-expect-error nor a transaction
      void db.$transaction;
    };
    void typesOnly;
  });
});

describe("the kernel's currency administration asks every known unit (enabled or not)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.createMany({
      data: [
        { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
        { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 },
        { code: "GBP", name: "Pound sterling", symbol: "£", minorUnit: 2 },
      ],
    });
    // Stored while commerce ran: an order whose amounts are USD minor units.
    await prisma.order.create({
      data: {
        orderNumber: "ORD-USES-1",
        email: "buyer@x.test",
        currency: "USD",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
      },
    });
    await bustCurrencyCache();
  });

  describe.each([
    ["with commerce enabled", EVERY],
    ["with commerce known but disabled", WITHOUT_COMMERCE],
  ] as const)("%s", (_name, composition) => {
    it("finds commerce's orders in USD, and nothing in GBP", async () => {
      expect(await within(composition, () => currencyUsesOf("USD", "minorUnit"))).toEqual([
        "orders:1",
      ]);
      expect(await within(composition, () => currencyUsesOf("GBP", "minorUnit"))).toEqual([]);
    });

    it("refuses USD's minor unit, which would rescale the stored order", async () => {
      await expect(
        within(composition, () => updateCurrencyForAdmin("USD", { minorUnit: 3 })),
      ).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "currency.minor_unit_locked",
        messageParams: { code: "USD" },
      });
      expect((await prisma.currency.findUniqueOrThrow({ where: { code: "USD" } })).minorUnit).toBe(
        2,
      );
    });

    it("refuses to switch USD off, naming the orders that hold it", async () => {
      await expect(
        within(composition, () => updateCurrencyForAdmin("USD", { isActive: false })),
      ).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "currency.in_use",
        messageParams: { code: "USD" },
        details: { uses: [{ use: "orders", count: 1 }] },
      });
    });

    it("changes a currency nothing uses", async () => {
      const rescaled = await within(composition, () =>
        updateCurrencyForAdmin("GBP", { minorUnit: 3 }),
      );
      expect(rescaled.minorUnit).toBe(3);
      const off = await within(composition, () =>
        updateCurrencyForAdmin("GBP", { isActive: false }),
      );
      expect(off.isActive).toBe(false);
    });
  });
});

/**
 * #1331 (BUG-MONEY-01): every table that stores integer minor units beside a
 * currency column holds that currency's minor unit, not only orders. Until
 * this, a wallet balance or an entry price in a currency no order used let the
 * minor unit change, and the stored integers silently meant ten times more or
 * less. Each row below is made in USD, its parents in EUR, so it is named by
 * its own table's check and by no other.
 */
describe("#1331: every table holding amounts in a currency holds its minor unit", () => {
  let seq = 0;
  const next = () => `t1331-${(seq += 1)}`;

  const eurOrder = () =>
    prisma.order.create({
      data: {
        orderNumber: next(),
        email: "buyer@x.test",
        currency: "EUR",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
      },
    });
  const entry = async () => {
    const type = await prisma.contentType.create({
      data: { key: next(), name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: { contentTypeId: type.id, title: "Piece", slug: next(), status: "PUBLISHED", data: {} },
    });
  };
  const productUnit = async () =>
    prisma.productUnit.create({
      data: {
        organizationId: "org_root",
        translationGroupId: next(),
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
  const subscription = async () => {
    const user = await prisma.user.create({ data: { email: `${next()}@x.test` } });
    const category = await prisma.membershipPlanCategory.create({
      data: { key: next(), name: "Category" },
    });
    const plan = await prisma.membershipPlan.create({
      data: {
        key: next(),
        name: "Plan",
        categoryId: category.id,
        volumeType: "QUOTA",
        quotaAmount: 10,
        quotaUnit: "download",
      },
    });
    return prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        planCategoryId: category.id,
        startsAt: new Date(),
        source: "GRANTED",
        grantReason: "#1331",
        status: "ACTIVE",
      },
    });
  };

  /**
   * Each table, the blocker it is named by, whether the row made here also
   * forbids switching the currency off (money in flight, or a balance), and
   * one row of it in USD.
   */
  const TABLES: ReadonlyArray<
    readonly [model: string, name: string, deactivates: boolean, make: () => Promise<unknown>]
  > = [
    [
      "OrderRefundAttempt",
      "orderRefundAttempts",
      true,
      async () =>
        prisma.orderRefundAttempt.create({
          data: {
            orderId: (await eurOrder()).id,
            amountMinor: 500,
            currencyCode: "USD",
            refundedBeforeMinor: 0,
            providerKey: "manual",
            providerRef: next(),
            idempotencyKey: next(),
          },
        }),
    ],
    [
      "LegalDocument",
      "legalDocuments",
      false,
      async () => {
        const now = new Date();
        return prisma.legalDocument.create({
          data: {
            kind: "INVOICE",
            seriesId: (await prisma.numberingSeries.findFirstOrThrow()).id,
            periodKey: "2026",
            number: 1,
            documentNumber: next(),
            issuedAt: now,
            effectiveAt: now,
            documentedAt: now,
            dueAt: now,
            sellerLegalName: "Seller",
            currency: "USD",
            netMinor: 1000,
            taxMinor: 220,
            grossMinor: 1220,
            taxBreakdown: [],
            jurisdictions: [],
            contentHash: next(),
            hashVersion: 1,
          },
        });
      },
    ],
    [
      "PaymentTransaction",
      "paymentTransactions",
      true,
      () =>
        prisma.paymentTransaction.create({
          data: { providerKey: "manual", amountMinor: 1000, currencyCode: "USD" },
        }),
    ],
    [
      "SubscriptionChargeAttempt",
      "subscriptionChargeAttempts",
      true,
      async () =>
        prisma.subscriptionChargeAttempt.create({
          data: {
            subscriptionId: (await subscription()).id,
            periodKey: "2026-10",
            attemptNumber: 1,
            amountMinor: 1000,
            currencyCode: "USD",
            idempotencyKey: next(),
          },
        }),
    ],
    [
      "SubscriptionCycle",
      "subscriptionCycles",
      false,
      async () =>
        prisma.subscriptionCycle.create({
          data: {
            subscriptionId: (await subscription()).id,
            cycleNumber: 1,
            periodKey: "2026-10",
            periodStart: new Date("2026-10-01T00:00:00Z"),
            periodEnd: new Date("2026-11-01T00:00:00Z"),
            netMinor: 1000,
            taxMinor: 0,
            grossMinor: 1000,
            currencyCode: "USD",
          },
        }),
    ],
    [
      "EntryPrice",
      "entryPrices",
      false,
      async () =>
        prisma.entryPrice.create({
          data: { entryId: (await entry()).id, currencyCode: "USD", amountMinor: 4200 },
        }),
    ],
    [
      "EntryPriceHistory",
      "entryPriceHistory",
      false,
      async () => {
        const at = new Date();
        return prisma.entryPriceHistory.create({
          data: {
            entryId: (await entry()).id,
            currencyCode: "USD",
            day: new Date("2026-09-30"),
            listOpenMinor: 4200,
            listHighMinor: 4200,
            listLowMinor: 4200,
            listCloseMinor: 4200,
            effectiveOpenMinor: 4200,
            effectiveHighMinor: 4200,
            effectiveLowMinor: 4200,
            effectiveCloseMinor: 4200,
            firstObservedAt: at,
            lastObservedAt: at,
          },
        });
      },
    ],
    [
      "Campaign",
      "campaigns",
      false,
      () =>
        prisma.campaign.create({
          data: {
            key: next(),
            name: "Sale",
            discountKind: "FIXED",
            value: 500,
            currencyCode: "USD",
          },
        }),
    ],
    [
      "ShippingRate",
      "shippingRates",
      false,
      async () => {
        const zone = await prisma.shippingZone.create({ data: { name: next() } });
        const method = await prisma.shippingMethod.create({
          data: { key: next(), title: "Courier", deliveryType: "HOME_DELIVERY" },
        });
        return prisma.shippingRate.create({
          data: { methodId: method.id, zoneId: zone.id, amountMinor: 700, currencyCode: "USD" },
        });
      },
    ],
    [
      "Shipment",
      "shipments",
      false,
      async () =>
        prisma.shipment.create({
          data: { orderId: (await eurOrder()).id, costMinor: 900, currencyCode: "USD" },
        }),
    ],
    [
      "Wallet",
      "wallets",
      true,
      () =>
        prisma.wallet.create({
          data: { code: next(), title: "Store credit", currencyCode: "USD", balanceMinor: 2500 },
        }),
    ],
    [
      "WalletDeposit",
      "walletDeposits",
      true,
      async () => {
        const wallet = await prisma.wallet.create({
          data: { code: next(), title: "Store credit", currencyCode: "EUR" },
        });
        return prisma.walletDeposit.create({
          data: { walletId: wallet.id, amountMinor: 1000, currencyCode: "USD" },
        });
      },
    ],
    [
      "WalletTopUpProduct",
      "walletTopUpProducts",
      // On sale: a product switched off rests, as a settled deposit does.
      true,
      () =>
        prisma.walletTopUpProduct.create({
          data: {
            key: next(),
            title: "Coins",
            creditMinor: 1000,
            priceMinor: 900,
            currencyCode: "USD",
            priceCurrencyCode: "USD",
            providerKey: "probe_store",
            providerProductId: "sku.1",
            enabled: true,
          },
        }),
    ],
    [
      "StockMovement",
      "stockMovements",
      false,
      async () =>
        prisma.stockMovement.create({
          data: {
            productUnitId: (await productUnit()).id,
            stockLocationId: (await prisma.stockLocation.findFirstOrThrow()).id,
            reasonId: (await prisma.stockReason.findFirstOrThrow()).id,
            quantity: 1,
            kind: "stock_in",
            unitCostMinor: 100,
            costCurrencyCode: "USD",
            unitCostBaseMinor: 50,
            costRateApplied: "0.5",
          },
        }),
    ],
    [
      "InventoryItem",
      "inventoryItems",
      false,
      async () =>
        prisma.inventoryItem.create({
          data: {
            productUnitId: (await productUnit()).id,
            organizationId: "org_root",
            serial: next(),
            acquisitionCostMinor: 100,
            acquisitionCurrencyCode: "USD",
            acquisitionCostBaseMinor: 50,
            acquisitionRateApplied: "0.5",
          },
        }),
    ],
    [
      "GiftPackagingPrice",
      "giftPackagingPrices",
      false,
      async () =>
        prisma.giftPackagingPrice.create({
          data: {
            option: { create: { key: `wrap-${next()}`.toLowerCase(), name: "Box" } },
            currencyCode: "USD",
            amountMinor: 450,
          },
        }),
    ],
    [
      "NotificationAttempt",
      "notificationAttempts",
      false,
      async () => {
        const delivery = await prisma.notificationDelivery.create({
          data: {
            eventKey: "order.confirmation",
            channelType: "SMS_TWILIO",
            channelKind: "sms",
            audience: "USER",
            recipient: "+390000000",
            status: "SENT",
          },
        });
        return prisma.notificationAttempt.create({
          data: {
            deliveryId: delivery.id,
            routePosition: 0,
            attemptNumber: 1,
            channelType: "SMS_TWILIO",
            outcome: "OK",
            units: 1,
            costMinor: 7,
            currencyCode: "USD",
          },
        });
      },
    ],
    [
      "ModelUsage",
      "modelUsage",
      false,
      () =>
        prisma.modelUsage.create({
          data: {
            organizationId: "org_root",
            purpose: "translation",
            providerKey: "deepl",
            actorKind: "system",
            units: 100,
            unitKind: "characters",
            costMinor: 3,
            currencyCode: "USD",
            outcome: "ok",
          },
        }),
    ],
    [
      "BulkTranslationRun",
      "bulkTranslationRuns",
      false,
      () =>
        prisma.bulkTranslationRun.create({
          data: {
            organizationId: "org_root",
            targetLocales: ["fa"],
            estimatedCostMinor: 240,
            currencyCode: "USD",
          },
        }),
    ],
  ];

  /**
   * Each model in a schema folder that is not the core's, with that folder
   * (its unit's id) and whether it has a currency column. Empty in the core.
   */
  const projectModels = () => {
    const core = new Set(FIRST_PARTY_UNITS.map((unit) => unit.id));
    const found = new Map<string, { folder: string; holdsCurrency: boolean }>();
    for (const folder of readdirSync(SCHEMA_DIR, { withFileTypes: true })) {
      if (!folder.isDirectory() || core.has(folder.name)) continue;
      const source = readSchemaSources(join(SCHEMA_DIR, folder.name));
      for (const [, model, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
        found.set(model!, {
          folder: folder.name,
          holdsCurrency: /^\s+(?:currency|\w+Currency)(?:Code|Codes)?\s+String\b/m.test(body!),
        });
      }
    }
    return found;
  };

  /** The models with a currency column that hold no amount of their own, and why. */
  const NO_AMOUNT: Readonly<Record<string, string>> = {
    PriceList:
      "names the currency of its prices, which are `EntryPrice` rows with their own column",
    PaymentMethod: "lists the currencies a gateway offers; it stores no amount",
    InstanceBootstrap: "records the base currency the install was given; it stores no amount",
  };

  it("covers every model the schema gives a currency column, or says why it holds no amount", () => {
    // Measured from the schema, not listed from memory: a String column named
    // for a currency (`currency`, `currencyCode`, `costCurrencyCode`,
    // `baseCurrency`, …). `Order` is the check this issue did not add.
    const measured: string[] = [];
    for (const [, model, body] of readSchemaSources().matchAll(
      /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm,
    )) {
      if (/^\s+(?:currency|\w+Currency)(?:Code|Codes)?\s+String\b/m.test(body!)) {
        measured.push(model!);
      }
    }
    expect(measured.length, "the measurement matched nothing").toBeGreaterThan(15);
    // Cross-checked against what the schema already enforces: every model
    // with a foreign key to `Currency` is among the measured.
    const keyed = [...readSchemaSources().matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)]
      .filter(([, , body]) => /^\s+\w+\s+Currency\??\s+@relation\(fields/m.test(body!))
      .map(([, model]) => model!);
    expect(keyed.length).toBeGreaterThan(4);
    expect(measured).toEqual(expect.arrayContaining(keyed));
    // The lists here are the core's; a model in a project's schema folder is
    // held below, to its own unit.
    const outside = new Set(projectModels().keys());
    const covered = ["Order", ...TABLES.map(([model]) => model), ...Object.keys(NO_AMOUNT)];
    expect(measured.filter((model) => !outside.has(model)).sort()).toEqual(covered.sort());
  });

  it("a unit outside the core whose table holds an amount in a currency contributes a check for it (#1380)", () => {
    // A project's table that holds an amount beside a currency column (a price
    // paid, a fee charged) is what a currency's minor unit must not change
    // under, exactly as a first-party one is. The check is its unit's to
    // contribute; the core cannot write one for a table it does not know.
    const checks = new Set(
      (EVERY.known ?? EVERY).slot<{ key: string }>("currencyUses").owned.map(({ owner }) => owner),
    );
    const unchecked = [...projectModels()]
      .filter(([, { holdsCurrency }]) => holdsCurrency)
      .filter(([, { folder }]) => !checks.has(folder))
      .map(([model, { folder }]) => `${model} (${folder})`);
    expect(unchecked).toEqual([]);
  });

  beforeEach(async () => {
    await resetDatabase();
    await prisma.currency.createMany({
      data: [
        { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
        { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 },
      ],
    });
    await bustCurrencyCache();
  });

  describe.each([
    ["with commerce enabled", EVERY],
    ["with commerce known but disabled", WITHOUT_COMMERCE],
  ] as const)("%s", (_name, composition) => {
    it("refuses USD's minor unit over a wallet balance no order explains, naming the wallet", async () => {
      await prisma.wallet.create({
        data: { code: next(), title: "Store credit", currencyCode: "USD", balanceMinor: 2500 },
      });
      await expect(
        within(composition, () => updateCurrencyForAdmin("USD", { minorUnit: 3 })),
      ).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "currency.minor_unit_locked",
        messageParams: { code: "USD", blockers: "wallets:1" },
      });
    });

    it("refuses USD's minor unit over an entry price no order explains, naming the price", async () => {
      await TABLES.find(([, name]) => name === "entryPrices")![3]();
      await expect(
        within(composition, () => updateCurrencyForAdmin("USD", { minorUnit: 3 })),
      ).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "currency.minor_unit_locked",
        messageParams: { code: "USD", blockers: "entryPrices:1" },
      });
    });

    it.each(TABLES.map(([, name, deactivates, make]) => ({ name, deactivates, make })))(
      "names $name for a minor-unit change, and for a deactivation only if it must",
      async ({ name, deactivates, make }) => {
        await make();
        expect(await within(composition, () => currencyUsesOf("USD", "minorUnit"))).toEqual([
          `${name}:1`,
        ]);
        expect(await within(composition, () => currencyUsesOf("USD", "deactivate"))).toEqual(
          deactivates ? [`${name}:1`] : [],
        );
      },
    );
  });

  it("names a top-up product and its open deposit by the PRICE's currency too, which need not be the credit's (M81 T81.9)", async () => {
    // Credited in EUR, paid for in USD: USD is in use by both rows, and
    // neither holds it in the column the check read before.
    const product = await prisma.walletTopUpProduct.create({
      data: {
        key: next(),
        title: "Coins",
        creditMinor: 1000,
        currencyCode: "EUR",
        priceMinor: 1100,
        priceCurrencyCode: "USD",
        soldByPayment: true,
        enabled: true,
      },
    });
    const wallet = await prisma.wallet.create({
      data: { code: next(), title: "Store credit", currencyCode: "EUR" },
    });
    await prisma.walletDeposit.create({
      data: {
        walletId: wallet.id,
        amountMinor: 1000,
        currencyCode: "EUR",
        productId: product.id,
        priceMinor: 1100,
        priceCurrencyCode: "USD",
      },
    });
    for (const change of ["minorUnit", "deactivate"] as const) {
      expect(await within(EVERY, () => currencyUsesOf("USD", change)), change).toEqual([
        "walletDeposits:1",
        "walletTopUpProducts:1",
      ]);
    }
  });

  it("lets a zero-balance wallet and a settled deposit rest while the currency is switched off", async () => {
    const wallet = await prisma.wallet.create({
      data: { code: next(), title: "Store credit", currencyCode: "USD" },
    });
    await prisma.walletDeposit.create({
      data: { walletId: wallet.id, amountMinor: 1000, currencyCode: "USD", status: "PAID" },
    });
    expect(await within(EVERY, () => currencyUsesOf("USD", "deactivate"))).toEqual([]);
    expect(await within(EVERY, () => currencyUsesOf("USD", "minorUnit"))).toEqual([
      "wallets:1",
      "walletDeposits:1",
    ]);
  });
});
