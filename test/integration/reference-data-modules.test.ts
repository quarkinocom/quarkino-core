import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", async () => Object.assign(queues, makeQueueMocks()));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { MODULES } = await import("../../src/modules/index.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { ORDER_TRANSITIONS } = await import("../../src/services/order/workflow/default-workflow.js");
const { MODULE_TABLES, differences, pinText, snapshotTables, withoutRestoredRows } =
  await import("../helpers/reference-parity.js");
const { commerceSettings, isSettingsDefinition } =
  await import("../../src/services/settings/reference-data.js");

/**
 * The modules' reference data, ported from the seed (M71 T71.4).
 *
 * AC1 is a pin of commerce's, content's and engagement's tables, by natural
 * key: `test/fixtures/reference-data/modules.json`, taken from the sync on the
 * run that last compared it with the old seed functions (T71.11). The two
 * differed only where the port meant them to: the starting costing policy,
 * which only a migration wrote until the sync did, and the demo's description
 * of itself, which is the `corporate-site` recipe's. AC4 is the programme's
 * "turn the shop on later"
 * story end to end: an instance without commerce, then commerce enabled, then
 * an order placed through the API.
 *
 * `upgradeInstance()` arrives in T71.10 and runs this same sync; until then
 * the tests drive the sync directly, and T71.10 points them at it.
 */

const CONTEXT = { siteName: "Quarkino Demo", baseCurrency: "EUR", defaultLocale: "en" };

const MODULE_UNITS = MODULES.modules;
const MODULE_KEYS = MODULE_UNITS.flatMap((unit) =>
  (unit.contributes.referenceData ?? []).map((definition) => definition.key),
);

const sync = (options: Parameters<typeof syncReferenceData>[1] = {}) =>
  syncReferenceData(prisma, { modules: "all", only: MODULE_KEYS, context: CONTEXT, ...options });

/** The setting keys the modules' definitions write. */
async function moduleSettingKeys(): Promise<string[]> {
  const definitions = MODULE_UNITS.flatMap((unit) => unit.contributes.referenceData ?? []).filter(
    isSettingsDefinition,
  );
  const rows = await Promise.all(
    definitions.map((definition) => definition.rows(CONTEXT, {} as never)),
  );
  return rows.flat().map((row) => row.key);
}

const snapshot = async () => snapshotTables(prisma, MODULE_TABLES, await moduleSettingKeys());

/** The commerce tables AC3 watches. */
const COMMERCE_TABLES = {
  customerGroups: () => prisma.customerGroup.count(),
  taxClasses: () => prisma.taxClass.count(),
  units: () => prisma.unitOfMeasure.count(),
  stockReasons: () => prisma.stockReason.count(),
  stockLocations: () => prisma.stockLocation.count(),
  costingPolicies: () => prisma.inventoryCostingPolicy.count(),
  numbering: () => prisma.numberingSeries.count(),
  orderStates: () => prisma.orderState.count(),
  orderTransitions: () => prisma.orderTransition.count(),
  claimStates: () => prisma.claimState.count(),
  claimTransitions: () => prisma.claimTransition.count(),
  claimReasons: () => prisma.claimReason.count(),
  carriers: () => prisma.shippingCarrier.count(),
  reminders: () => prisma.notificationReminder.count(),
  productType: () => prisma.contentType.count({ where: { key: "product" } }),
  // Commerce's own keys: `reports_timezone` and `instance_calendar` sit in the
  // `commerce` group and are the kernel's (D-003, "The settings split").
  settings: async () =>
    prisma.setting.count({
      where: {
        key: {
          in: (await commerceSettings.rows(CONTEXT, {} as never)).map((row) => row.key),
        },
      },
    }),
};

async function commerceCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [table, count] of Object.entries(COMMERCE_TABLES)) counts[table] = await count();
  return counts;
}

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
});

describe("the modules' reference data (M71 T71.4)", () => {
  it("writes what the old seed wrote, with EUR as the base currency (AC1)", async () => {
    await withoutRestoredRows(prisma);
    const report = await sync();
    expect(report.failed).toEqual([]);
    const synced = await snapshot();

    // Reach: a pin of empty tables is green and proves nothing.
    const empty = Object.entries(synced)
      .filter(([, rows]) => Object.keys(rows).length === 0)
      .map(([table]) => table);
    expect(empty).toEqual([]);
    expect(Object.keys(synced.settings!).length).toBeGreaterThan(30);

    // A change here is a change to what every install writes, and to every
    // default an upgrade moves on an instance that never edited it: say so in
    // the commit that regenerates this with `-u`.
    await expect(pinText(synced)).toMatchFileSnapshot("../fixtures/reference-data/modules.json");
  });

  it("names the default customer group in the instance's language (#221)", async () => {
    await sync({ context: { ...CONTEXT, defaultLocale: "fa" } });
    const group = await prisma.customerGroup.findUniqueOrThrow({ where: { key: "default" } });
    expect(group.name).toBe("خرده‌فروشی");
  });

  it("changes nothing on a second sync", async () => {
    await withoutRestoredRows(prisma);
    await sync();
    const before = await snapshot();
    const second = await sync();
    const touched = second.definitions.filter(
      (d) =>
        d.created.length + d.converged.length + d.defaultUpdated.length + d.customised.length > 0,
    );
    expect(touched.map((d) => d.definition)).toEqual([]);
    expect(second.definitions.map((d) => d.definition).toSorted()).toEqual(MODULE_KEYS.toSorted());
    expect(differences(before, await snapshot())).toEqual([]);
  });

  it("makes the install's base currency the only one, with its own minor unit (AC2)", async () => {
    // The base currency is the kernel's since M76 T76.2 (IDEA-76.4); the
    // product's price field, which names it, is still commerce's.
    const report = await sync({
      context: { ...CONTEXT, baseCurrency: "IRR" },
      only: [...MODULE_KEYS, "commerce.base-currency"],
    });
    expect(report.failed).toEqual([]);
    const currencies = await prisma.currency.findMany();
    expect(currencies.map((c) => [c.code, c.minorUnit, c.isDefault, c.roundingMode])).toEqual([
      ["IRR", 0, true, "HALF_UP"],
    ]);
    const price = await prisma.contentFieldDefinition.findUniqueOrThrow({
      where: { key: "price_cents" },
    });
    // A rial has no cents, and the form says what an operator types.
    expect(price.label).toBe("Price (IRR)");
  });

  it("refuses a base currency it cannot describe, and writes none", async () => {
    const report = await sync({
      context: { ...CONTEXT, baseCurrency: "XYZ" },
      only: ["commerce.base-currency"],
    });
    expect(report.failed).toEqual([
      {
        definition: "commerce.base-currency",
        error: expect.stringContaining('"XYZ" is not a currency this runtime knows') as string,
      },
    ]);
    expect(await prisma.currency.count()).toBe(0);
  });

  it("keeps an operator's changed minor unit", async () => {
    await sync({ only: ["commerce.base-currency"] });
    await prisma.currency.update({ where: { code: "EUR" }, data: { minorUnit: 3 } });
    const kept = await sync({ only: ["commerce.base-currency"] });
    expect(kept.definitions[0]!.customised).toEqual(["EUR"]);
    expect((await prisma.currency.findUniqueOrThrow({ where: { code: "EUR" } })).minorUnit).toBe(3);
  });

  it("refuses to move an untouched currency to a newer minor unit, which a new CLDR could propose", async () => {
    await sync({ only: ["commerce.base-currency"] });
    // What the sync would do for an untouched row whose default changed: the
    // runtime's currency data is the only source of that default, so the
    // store is asked directly.
    await expect(
      baseCurrency.store.update(prisma as never, "EUR", { minorUnit: 3 }),
    ).rejects.toThrow(/EUR's minor unit would change to 3/);
    expect((await prisma.currency.findUniqueOrThrow({ where: { code: "EUR" } })).minorUnit).toBe(2);
  });

  it("gives an instance without commerce no commerce reference data (AC3)", async () => {
    const before = await commerceCounts();
    const report = await syncReferenceData(prisma, { modules: ["content"], context: CONTEXT });
    expect(report.failed).toEqual([]);
    expect(report.definitions.map((d) => d.owner).filter((o) => o === "commerce")).toEqual([]);
    // The reset restores a few rows many tests need (units, reasons, numbering,
    // a location), so the rule is the AC's own: nothing gains a row.
    expect(await commerceCounts()).toEqual(before);
    // The base currency is the kernel's since M76 T76.2 (IDEA-76.4): an
    // instance without commerce has it, for `/config` to list and a metered
    // spend to convert into.
    expect(
      (await prisma.currency.findMany()).map((c) => [c.code, c.isDefault, c.isActive]),
    ).toEqual([["EUR", true, true]]);
  });

  it("brings commerce in when it is enabled later, and an order can be placed (AC4)", async () => {
    await syncReferenceData(prisma, { modules: ["content"], context: CONTEXT });
    const later = await syncReferenceData(prisma, { modules: "all", context: CONTEXT });
    expect(later.failed).toEqual([]);
    const counts = await commerceCounts();
    expect(Object.entries(counts).filter(([, count]) => count === 0)).toEqual([]);
    bustWorkflowCache();

    // What the shop configures itself: somewhere to ship, and a product.
    const zone = await prisma.shippingZone.create({
      data: { name: "European Union", matchesUnion: true, sortOrder: 0 },
    });
    const method = await prisma.shippingMethod.create({
      data: { key: "courier", title: "Courier", deliveryType: "HOME_DELIVERY", sortOrder: 0 },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 0 },
    });
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A chair",
        slug: "a-chair",
        status: "PUBLISHED",
        data: { price_cents: 12_000, availability: "in_stock" },
      },
    });

    const user = await prisma.user.create({ data: { email: "buyer@example.com" } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const line = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    expect(line.statusCode).toBe(201);
    const order = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: method.id,
        address: { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" },
        consentAccepted: true,
      },
    });
    expect(order.statusCode).toBe(201);
    expect(order.json().order).toMatchObject({ status: "pending_payment", currency: "EUR" });
  });

  describe("the order workflow (AC5)", () => {
    const original = structuredClone(ORDER_TRANSITIONS[0]!);

    afterEach(() => {
      Object.assign(ORDER_TRANSITIONS[0]!, structuredClone(original));
    });

    it("keeps an operator's edits and deletions: every field is a default", async () => {
      await sync({ only: ["order.states", "order.transitions"] });
      await prisma.orderState.update({
        where: { key: "paid" },
        data: { name: "Settled", customerVisible: false },
      });
      const [first, second] = await prisma.orderTransition.findMany({
        orderBy: { sortOrder: "asc" },
      });
      await prisma.orderTransition.update({
        where: { key: first!.key },
        data: { label: "An operator's label", postEffectKeys: [] },
      });
      await prisma.orderTransition.delete({ where: { key: second!.key } });

      const report = await sync({ only: ["order.states", "order.transitions"] });
      expect(report.failed).toEqual([]);
      const paid = await prisma.orderState.findUniqueOrThrow({ where: { key: "paid" } });
      expect([paid.name, paid.customerVisible]).toEqual(["Settled", false]);
      const kept = await prisma.orderTransition.findUniqueOrThrow({ where: { key: first!.key } });
      expect([kept.label, kept.postEffectKeys]).toEqual(["An operator's label", []]);
      expect(await prisma.orderTransition.findUnique({ where: { key: second!.key } })).toBeNull();
      const transitions = report.definitions.find((d) => d.definition === "order.transitions")!;
      expect(transitions.deletedByOperator).toEqual([second!.key]);
    });

    it("refuses a shipped transition naming an effect the registry does not have", async () => {
      ORDER_TRANSITIONS[0]!.effectKeys = ["effect.does_not_exist"];
      const report = await sync({ only: ["order.states", "order.transitions"] });
      expect(report.failed).toEqual([
        {
          definition: "order.transitions",
          error: expect.stringContaining(
            `${ORDER_TRANSITIONS[0]!.key}: effectKeys names "effect.does_not_exist"`,
          ) as string,
        },
      ]);
      expect(await prisma.orderTransition.count()).toBe(0);
    });

    it("refuses a gate that is not a capability", async () => {
      ORDER_TRANSITIONS[0]!.requiredCapability = "orders.process";
      const report = await sync({ only: ["order.states", "order.transitions"] });
      expect(report.failed[0]?.error).toContain('"orders.process" is not a capability');
    });
  });

  it("never recreates a numbering series an operator deleted, and never touches a counter", async () => {
    await sync({ only: ["numbering.series"] });
    await prisma.numberingSeries.update({
      where: { key: "invoice" },
      data: { prefix: "FAT", currentValue: 41, periodKey: "2026" },
    });
    await prisma.numberingSeries.delete({ where: { key: "credit_note" } });

    const report = await sync({ only: ["numbering.series"] });
    expect(report.definitions[0]!.deletedByOperator).toEqual(["credit_note"]);
    expect(await prisma.numberingSeries.findUnique({ where: { key: "credit_note" } })).toBeNull();
    const invoice = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect([invoice.prefix, invoice.currentValue, invoice.periodKey]).toEqual(["FAT", 41, "2026"]);
  });

  it("keeps a renamed preset, and never recreates a deleted one, soft deletes included (T71.3 AC5)", async () => {
    // Content's since M76 T76.2 (`LayoutTemplate` is content's model); the rule
    // is still T71.3's.
    const first = await sync({ only: ["layout.presets"] });
    expect(first.definitions.map((d) => [d.definition, d.owner])).toEqual([
      ["layout.presets", "content"],
    ]);
    await prisma.layoutTemplate.update({
      where: { key: "single-column" },
      data: { name: "Plain page" },
    });
    await prisma.layoutTemplate.delete({ where: { key: "hero-and-halves" } });
    await prisma.layoutTemplate.update({
      where: { key: "three-features" },
      data: { deletedAt: new Date() },
    });

    const report = await sync({ only: ["layout.presets"] });
    expect(report.definitions[0]!.deletedByOperator).toEqual(["hero-and-halves"]);
    expect(report.definitions[0]!.customised).toEqual(["single-column"]);
    expect(report.definitions[0]!.created).toEqual([]);
    const presets = await prisma.layoutTemplate.findMany({ orderBy: { key: "asc" } });
    expect(presets.map((p) => [p.key, p.name, p.deletedAt !== null])).toEqual([
      ["content-with-sidebar", "Content with sidebar", false],
      ["single-column", "Plain page", false],
      ["three-features", "Three features", true],
    ]);
  });

  it("converges a claim transition's gate, and keeps what an operator made of a reason", async () => {
    await sync({ only: ["claims.states", "claims.transitions", "claims.reasons"] });
    const transition = await prisma.claimTransition.findFirstOrThrow({
      where: { requiredCapability: { not: null } },
    });
    // The #1028 shape: a permission string where a capability belongs.
    await prisma.claimTransition.update({
      where: { id: transition.id },
      data: { requiredCapability: "claims.process" },
    });
    await prisma.claimReason.update({
      where: { key: "withdrawal" },
      data: { name: "Changed my mind", deadlineDays: 7 },
    });

    await sync({ only: ["claims.states", "claims.transitions", "claims.reasons"] });
    const gate = await prisma.claimTransition.findUniqueOrThrow({ where: { id: transition.id } });
    expect(gate.requiredCapability).toBe(transition.requiredCapability);
    const reason = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
    expect([reason.name, reason.deadlineDays]).toEqual(["Changed my mind", 7]);
  });

  it("gives every organisation its default stock location, and one created later on the next sync", async () => {
    await sync({ only: ["inventory.stock-locations"] });
    const organization = await prisma.organization.create({
      data: { key: "second-shop", name: "Second shop" },
    });
    const report = await sync({ only: ["inventory.stock-locations"] });
    expect(report.definitions[0]!.created).toEqual([`${organization.id}:default`]);
    const locations = await prisma.stockLocation.findMany({ orderBy: { organizationId: "asc" } });
    expect(locations.map((l) => [l.organizationId, l.key, l.isDefault]).sort()).toEqual(
      [
        [organization.id, "default", true],
        ["org_root", "default", true],
      ].sort(),
    );
  });
});
