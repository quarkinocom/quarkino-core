import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const {
  COSTING_METHODS,
  DEFAULT_COSTING_METHOD,
  declareCostingMethod,
  methodsInWindow,
  resolveCostingMethod,
} = await import("../../src/services/inventory/costing-policy.js");
const { resolveCostTriple, reverseCostTriple } =
  await import("../../src/services/inventory/cost-entry.js");
const { staticPermissions, permissionGranted } =
  await import("../../src/services/authz/catalog.js");

/**
 * The costing policy and the currency both cost columns lacked (M67 T67.1).
 *
 * Two things are under test and they are the two the milestone said were
 * arbitrary until settled: **which method is in force at a given instant**, and
 * **what a recorded cost actually stores**. Everything downstream — T67.2's
 * fill-in, T67.3's margin — is arithmetic once these are right.
 */

const jan = (day: number) => new Date(Date.UTC(2026, 0, day));

async function twoCurrencies(): Promise<void> {
  await prisma.currency.create({
    data: { code: "AED", name: "UAE Dirham", symbol: "د.إ", minorUnit: 2, isDefault: true },
  });
  await prisma.currency.create({
    data: { code: "TRY", name: "Turkish Lira", symbol: "₺", minorUnit: 2 },
  });
  await bustCurrencyCache();
}

async function oneCurrency(): Promise<void> {
  await prisma.currency.create({
    data: { code: "IRT", name: "Toman", symbol: "تومان", minorUnit: 0, isDefault: true },
  });
  await bustCurrencyCache();
}

describe("the costing policy (D67.1, D67.1a)", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await bustCurrencyCache();
  });

  it("offers a CLOSED set of two, and nothing else", () => {
    // An operator selects a method; they never invent one, because each method
    // is code that must compute it. A third value in this array without an
    // implementation behind it is a report that silently answers with the
    // default.
    expect([...COSTING_METHODS]).toEqual(["WEIGHTED_AVERAGE", "FIFO"]);
    expect(DEFAULT_COSTING_METHOD).toBe("WEIGHTED_AVERAGE");
  });

  it("answers with the instance default when nobody has decided", async () => {
    // `resetDatabase` empties the table the migration seeded, so this is the
    // genuinely undecided instance rather than the seeded one.
    expect(await resolveCostingMethod(jan(5))).toBe("WEIGHTED_AVERAGE");
  });

  it("🔴 a change is EFFECTIVE-DATED: history keeps the method it was computed under", async () => {
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "WEIGHTED_AVERAGE",
      effectiveFrom: jan(1),
    });
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(10),
    });

    // The danger was never which method. It is switching it in month six, when
    // every margin already reported was computed under the old one.
    expect(await resolveCostingMethod(jan(5))).toBe("WEIGHTED_AVERAGE");
    expect(await resolveCostingMethod(jan(9))).toBe("WEIGHTED_AVERAGE");
    // The boundary is inclusive of the new method's own date.
    expect(await resolveCostingMethod(jan(10))).toBe("FIFO");
    expect(await resolveCostingMethod(jan(20))).toBe("FIFO");
  });

  it("resolves an organisation's own policy, falling back to the instance's", async () => {
    const org = await prisma.organization.create({
      data: { key: `tenant-${Date.now()}`, name: "Tenant" },
    });
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "WEIGHTED_AVERAGE",
      effectiveFrom: jan(1),
    });

    // No row of its own yet — the instance's answer, never "no answer".
    expect(await resolveCostingMethod(jan(5), org.id)).toBe("WEIGHTED_AVERAGE");

    await declareCostingMethod({
      organizationId: org.id,
      method: "FIFO",
      effectiveFrom: jan(2),
    });
    expect(await resolveCostingMethod(jan(5), org.id)).toBe("FIFO");
    // And the instance is untouched by the tenant's choice.
    expect(await resolveCostingMethod(jan(5))).toBe("WEIGHTED_AVERAGE");
    expect(await resolveCostingMethod(jan(5), ROOT_ORGANIZATION_ID)).toBe("WEIGHTED_AVERAGE");
  });

  it("🔴 refuses to backdate over a standing policy", async () => {
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(10),
    });
    // Not because the arithmetic cannot: because it silently restates a period
    // somebody may already have reported on.
    await expect(
      declareCostingMethod({
        organizationId: ROOT_ORGANIZATION_ID,
        method: "WEIGHTED_AVERAGE",
        effectiveFrom: jan(5),
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("names BOTH methods and the boundary when a window spans a change (AC 1b)", async () => {
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "WEIGHTED_AVERAGE",
      effectiveFrom: jan(1),
    });
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(10),
    });

    const spanning = await methodsInWindow(jan(5), jan(20));
    expect(spanning).toHaveLength(2);
    expect(spanning[0]).toMatchObject({ method: "WEIGHTED_AVERAGE", until: jan(10) });
    expect(spanning[1]).toMatchObject({ method: "FIFO", until: null });

    // A window inside one period is one basis, and a report over it is
    // comparable with anybody else's.
    const within = await methodsInWindow(jan(11), jan(20));
    expect(within).toHaveLength(1);
    expect(within[0]?.method).toBe("FIFO");
  });

  it("gives cost its own permission, apart from stock and from settings (AC 8, AC 1c)", () => {
    // A warehouse operator needs to know there are two left. They do not
    // thereby need the buying price, which is the number a competitor would
    // most like to have — and changing the METHOD is a third power again.
    const permissions = staticPermissions();
    expect(permissions).toContain("inventory_cost.view");
    expect(permissions).toContain("inventory_cost.report");
    expect(permissions).toContain("inventory_cost.config");
    // Holding stock rights must not imply holding cost rights: they are two
    // resources, so no grant on one expands to the other.
    expect(permissions).toContain("inventory.view");
    expect(permissionGranted(["inventory.*"], "inventory_cost.view")).toBe(false);
    expect(permissionGranted(["inventory_cost.*"], "inventory_cost.config")).toBe(true);
  });
});

describe("what a recorded cost stores (D67.2)", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await bustCurrencyCache();
  });

  it("🔴 asks the single-currency shop NOTHING: identity rate, no lookup, no row", async () => {
    await oneCurrency();
    const cost = await resolveCostTriple({ amountMinor: 50_000, at: jan(5) });
    expect(cost).toEqual({
      unitCostMinor: 50_000,
      costCurrencyCode: "IRT",
      unitCostBaseMinor: 50_000,
      costRateId: null,
      costRateApplied: "1",
    });
  });

  it("stores the amount, its currency, the base equivalent AND the rate row (AC 3, AC 5)", async () => {
    await twoCurrencies();
    const rate = await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.1", effectiveAt: jan(1) },
    });

    const cost = await resolveCostTriple({
      amountMinor: 10_000, // ₺100.00
      currencyCode: "TRY",
      at: jan(5),
    });
    expect(cost.unitCostMinor).toBe(10_000);
    expect(cost.costCurrencyCode).toBe("TRY");
    expect(cost.unitCostBaseMinor).toBe(1_000); // د.إ10.00
    // The ROW, not merely the number — so a later correction to a rate can be
    // asked which costs fed from it.
    expect(cost.costRateId).toBe(rate.id);
    expect(cost.costRateApplied).toBe("0.1");
  });

  it("reads the rate effective at the cost's own date, not the newest one", async () => {
    await twoCurrencies();
    await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.1", effectiveAt: jan(1) },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.05", effectiveAt: jan(20) },
    });
    const cost = await resolveCostTriple({ amountMinor: 10_000, currencyCode: "TRY", at: jan(5) });
    expect(cost.costRateApplied).toBe("0.1");
    expect(cost.unitCostBaseMinor).toBe(1_000);
  });

  it("🔴 an operator's own rate belongs to that cost alone — no ExchangeRate is written (AC 3b)", async () => {
    await twoCurrencies();
    const before = await prisma.exchangeRate.count();

    const cost = await resolveCostTriple({
      amountMinor: 10_000,
      currencyCode: "TRY",
      at: jan(5),
      rateOverride: "0.08",
    });
    expect(cost.unitCostBaseMinor).toBe(800);
    expect(cost.costRateApplied).toBe("0.08");
    // Null on purpose: the rate came from a person, not from a row.
    expect(cost.costRateId).toBeNull();
    // One invoice's bank rate is not the rate the rest of the shop prices with.
    expect(await prisma.exchangeRate.count()).toBe(before);
  });

  it("refuses rather than guessing when no rate exists", async () => {
    await twoCurrencies();
    // Coercing at today's rate invents a number; treating the cost as zero
    // produces a margin of 100%. Both are worse than saying so.
    await expect(
      resolveCostTriple({ amountMinor: 10_000, currencyCode: "TRY", at: jan(5) }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("reverses at the ORIGINAL cost's rate, not today's (D67.2b, AC 5a)", async () => {
    await twoCurrencies();
    await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.1", effectiveAt: jan(1) },
    });
    const original = await resolveCostTriple({
      amountMinor: 10_000,
      currencyCode: "TRY",
      at: jan(5),
    });

    // The lira halves against the dirham.
    await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.05", effectiveAt: jan(20) },
    });

    const reversal = reverseCostTriple(original);
    // Converting the return at today's rate would book a foreign-exchange
    // movement as a change in margin — two different things a report must not
    // merge, and the merge is invisible because both are just numbers moving.
    expect(reversal.unitCostBaseMinor).toBe(original.unitCostBaseMinor);
    expect(reversal.costRateApplied).toBe("0.1");
  });

  it("🔴 two costs of 100 in different currencies do not add to 200 (AC 4)", async () => {
    await twoCurrencies();
    await prisma.exchangeRate.create({
      data: { fromCode: "TRY", toCode: "AED", rate: "0.1", effectiveAt: jan(1) },
    });

    const dirhams = await resolveCostTriple({ amountMinor: 100, currencyCode: "AED", at: jan(5) });
    const lira = await resolveCostTriple({ amountMinor: 100, currencyCode: "TRY", at: jan(5) });

    // #686's exact shape: identical minor-unit figures in two currencies. The
    // only column anything sums is the base one, so the total is 110 — and 200
    // is not reachable, because the original amounts are not in the arithmetic.
    expect(dirhams.unitCostBaseMinor + lira.unitCostBaseMinor).toBe(110);
    expect(dirhams.unitCostBaseMinor + lira.unitCostBaseMinor).not.toBe(200);
  });

  it("the database itself refuses half a cost", async () => {
    // A CHECK rather than a service rule, because it must hold for every writer
    // at once — an import, a backfill, a psql session. An amount with no
    // currency is what #686 was made of.
    const unit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId: `grp-cost-${Date.now()}`,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    const location = await prisma.stockLocation.findFirstOrThrow();
    const reason = await prisma.stockReason.findFirstOrThrow();

    await expect(
      prisma.stockMovement.create({
        data: {
          productUnitId: unit.id,
          stockLocationId: location.id,
          reasonId: reason.id,
          quantity: 1,
          kind: "receipt",
          unitCostMinor: 100,
          costCurrencyCode: "TRY",
          // …and no base equivalent. Half a cost.
        },
      }),
    ).rejects.toThrow();
  });
});
