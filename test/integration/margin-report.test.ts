import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase, seedClaimWorkflowForTest } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const { declareCostingMethod } = await import("../../src/services/inventory/costing-policy.js");
const { allReports } = await import("../../src/services/reports/registry.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The reports are the modules' (M76 D76.4): this file runs them with no app.
await composeFirstParty();

/**
 * Margin, and the three things that make one meaningless (M67 T67.3, #400).
 *
 * A margin figure is only as good as **the method it was computed under**, **the
 * share of stock that had a cost at all**, and **the currency it is expressed
 * in**. Each of those is a way to publish a confident number that means nothing,
 * and each is asserted here rather than assumed.
 */

const uid = () => Math.random().toString(36).slice(2, 10);
const jan = (day: number) => new Date(Date.UTC(2026, 0, day));
const WINDOW = { from: "2026-01-01", to: "2026-01-31" };

let actor: { id: string; organizationId: string; grants: string[] };

beforeEach(async () => {
  await resetDatabase();
  await bustCurrencyCache();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "inventory");
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  await prisma.currency.create({
    data: { code: "AED", name: "UAE Dirham", symbol: "د.إ", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
  const user = await prisma.user.create({
    data: { email: `margin-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: ["inventory_cost.report"],
  };
});

afterAll(async () => prisma.$disconnect());

const margin = (filters: Record<string, unknown> = {}) =>
  runReport({ key: "commerce.margin", ...WINDOW, filters, refresh: "hard" as const }, actor);

async function aUnit(): Promise<string> {
  const unit = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: `grp-${uid()}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
  return unit.id;
}

const receive = (
  productUnitId: string,
  quantity: number,
  amountMinor: number | null,
  day: number,
) =>
  prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId,
      quantity,
      kind: "stock_in",
      reasonKey: "delivery",
      occurredAt: jan(day),
      ...(amountMinor === null ? {} : { cost: { amountMinor } }),
    }),
  );

const sell = (productUnitId: string, quantity: number, day: number) =>
  prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId,
      quantity: -quantity,
      kind: "sold_out",
      reasonKey: "sale",
      occurredAt: jan(day),
    }),
  );

async function paidOrder(netMinor: number, day: number, currency = "AED"): Promise<string> {
  const order = await prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `O-${uid()}`,
      email: `buyer-${uid()}@x.com`,
      stateKey: "processing",
      paidAt: jan(day),
      currency,
      subtotalCents: netMinor,
      totalCents: netMinor,
      netCents: netMinor,
      vatCents: 0,
      lines: {
        create: [
          {
            title: "A thing",
            quantity: 1,
            unitPriceCents: netMinor,
            netCents: netMinor,
            taxCents: 0,
          },
        ],
      },
    },
  });
  return order.id;
}

describe("commerce.margin (T67.3)", () => {
  it("is a registry definition, not a bespoke endpoint (AC 1)", () => {
    const found = allReports().find((r) => r.key === "commerce.margin");
    expect(found).toBeDefined();
    // 🔒 AC 6: the COST permission, not the order desk's. A margin report
    // discloses buying price to anybody who can subtract.
    expect(found?.permission).toBe("inventory_cost.report");
  });

  it("🔒 refuses a caller holding only orders.report (AC 6)", async () => {
    // 🔴 The refusal is the catalogue's own 404 (#998), not a 403: the run
    // endpoint must not confirm a key `GET /admin/reports` withheld. The
    // premise is the assertion above — the report IS in the registry — so a
    // renamed key cannot pass this for the wrong reason.
    await expect(
      runReport(
        { key: "commerce.margin", ...WINDOW, filters: {}, refresh: "hard" as const },
        { ...actor, grants: ["orders.report", "inventory.report"] },
      ),
    ).rejects.toMatchObject({ statusCode: 404, messageKey: "report.unknown_report" });
  });

  it("subtracts cost of goods from revenue and names the method (AC 2)", async () => {
    const unitId = await aUnit();
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(1),
    });
    await receive(unitId, 2, 100, 2);
    await sell(unitId, 1, 5);
    await paidOrder(1_000, 5);

    const result = await margin();
    const row = result.rows[0]!;
    expect(row.revenueMinor).toBe(1_000);
    expect(row.cogsMinor).toBe(100);
    expect(row.marginMinor).toBe(900);
    expect(row.marginPercent).toBe(90);
    expect(result.meta?.costingMethod).toBe("FIFO");
    expect(result.meta?.currency).toBe("AED");
  });

  it("🔴 the SAME movements give a different margin under a different method", async () => {
    // The proof that `meta.costingMethod` is the unit the figure is in rather
    // than decoration: buy at 100 and 120, sell one, and the margin moves by 10.
    const build = async (method: "FIFO" | "WEIGHTED_AVERAGE") => {
      await resetDatabase();
      await bustCurrencyCache();
      await invalidateReportDataset(ROOT_ORGANIZATION_ID, "inventory");
      await prisma.currency.create({
        data: { code: "AED", name: "UAE Dirham", symbol: "د.إ", minorUnit: 2, isDefault: true },
      });
      await bustCurrencyCache();
      await declareCostingMethod({
        organizationId: ROOT_ORGANIZATION_ID,
        method,
        effectiveFrom: jan(1),
      });
      const unitId = await aUnit();
      await receive(unitId, 1, 100, 2);
      await receive(unitId, 1, 120, 3);
      await sell(unitId, 1, 5);
      await paidOrder(1_000, 5);
      return margin();
    };

    const fifo = await build("FIFO");
    expect(fifo.rows[0]!.cogsMinor).toBe(100);
    expect(fifo.rows[0]!.marginMinor).toBe(900);

    const average = await build("WEIGHTED_AVERAGE");
    expect(average.rows[0]!.cogsMinor).toBe(110);
    expect(average.rows[0]!.marginMinor).toBe(890);
  });

  it("🔴 excludes uncosted stock and says so in the response (AC 3)", async () => {
    const unitId = await aUnit();
    await receive(unitId, 3, null, 2); // never costed
    await receive(unitId, 1, 400, 3);
    await sell(unitId, 4, 5);
    await paidOrder(2_000, 5);

    const result = await margin();
    // Valuing the three at zero would report them at 100% margin — the most
    // flattering wrong answer, and the least likely to be questioned.
    expect(result.rows[0]!.cogsMinor).toBe(400);
    expect(result.meta?.uncostedUnits).toBe(3);
    expect(result.meta?.costedUnits).toBe(1);
    expect(result.meta?.costCoverage).toBe(0.25);
    // And it is on the row too, so a table that shows no `meta` still shows it.
    expect(result.rows[0]!.costCoverage).toBe(25);
  });

  it("🔴 names BOTH methods when the window spans a change (AC 2, D67.1a)", async () => {
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "WEIGHTED_AVERAGE",
      effectiveFrom: jan(1),
    });
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(15),
    });
    const result = await margin();
    expect(result.meta?.spansCostingMethodChange).toBe(true);
    expect(String(result.meta?.costingMethodsInWindow)).toContain("WEIGHTED_AVERAGE");
    expect(String(result.meta?.costingMethodsInWindow)).toContain("FIFO");
  });

  it("subtracts a return in the window it was ACCEPTED in (AC 4)", async () => {
    const unitId = await aUnit();
    await receive(unitId, 2, 100, 2);
    await sell(unitId, 2, 5);
    await paidOrder(1_000, 5);
    await paidOrder(1_000, 6);

    const before = await margin();
    expect(before.rows[0]!.revenueMinor).toBe(2_000);
    expect(before.rows[0]!.marginMinor).toBe(1_800);

    // The unit comes back: revenue falls and the stock returns, both inside
    // this window — which is the point of cutting them the same way.
    await seedClaimWorkflowForTest();
    const line = await prisma.orderLine.findFirstOrThrow();
    const claim = await prisma.claim.create({
      data: {
        claimNumber: `C-${uid()}`,
        orderId: line.orderId,
        email: `claimant-${uid()}@x.com`,
        reasonKey: "damaged",
        stateKey: "finalised",
        raisedAt: jan(6),
        // Dated on RESOLUTION, because that is when the restocking movement is
        // written and therefore when the cost came back.
        resolvedAt: jan(7),
      },
    });
    await prisma.claimItem.create({
      data: {
        claimId: claim.id,
        orderLineId: line.id,
        requestedQty: 1,
        acceptedQty: 1,
        outcome: "ACCEPTED",
      },
    });
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");

    const after = await margin();
    // A margin that counted the sale and not the return would be wrong in the
    // flattering direction, which is the direction nobody checks.
    expect(after.meta?.revenueByCurrency).toContain("returned 1000");
    expect(after.rows[0]!.revenueMinor).toBe(1_000);
  });

  it("🔴 a return of an EARLIER window's sale still lands in the window it was resolved in", async () => {
    // The case that distinguishes this report's cut from best sellers'. Best
    // sellers subtracts a return from the window the unit was SOLD in, so a
    // claim today cannot suppress a product that sold well this month — right
    // for a ranking, wrong here. A margin report asks what THIS period earned,
    // and the cost comes back when the restocking movement is written, which is
    // at resolution. Cut the two halves differently and the subtraction is
    // between two different periods, with every individual query still correct.
    //
    // Without this case the two cuts are indistinguishable: a sale and its
    // return inside one window give the same answer either way. Sabotaging the
    // date column passed until this test existed.
    await seedClaimWorkflowForTest();
    // Sold and paid in DECEMBER — outside the January window entirely.
    const orderId = await paidOrder(1_000, -20);
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
    const claim = await prisma.claim.create({
      data: {
        claimNumber: `C-${uid()}`,
        orderId,
        email: `claimant-${uid()}@x.com`,
        reasonKey: "damaged",
        stateKey: "finalised",
        raisedAt: jan(8),
        resolvedAt: jan(9),
      },
    });
    await prisma.claimItem.create({
      data: {
        claimId: claim.id,
        orderLineId: line.id,
        requestedQty: 1,
        acceptedQty: 1,
        outcome: "ACCEPTED",
      },
    });

    const result = await margin();
    // January sold nothing and gave 1000 back. The net is NEGATIVE, and that is
    // a true and useful thing to be able to see — flooring it at zero would
    // report a bad month as a flat one.
    expect(result.rows[0]!.revenueMinor).toBe(-1_000);
    expect(String(result.meta?.revenueByCurrency)).toContain("returned 1000");
  });

  it("names revenue it could not convert, rather than dropping or coercing it (AC 5)", async () => {
    await prisma.currency.create({
      data: { code: "TRY", name: "Turkish Lira", symbol: "₺", minorUnit: 2 },
    });
    await bustCurrencyCache();
    await paidOrder(1_000, 5, "AED");
    await paidOrder(9_999, 6, "TRY"); // no rate to AED anywhere

    const result = await margin();
    // Silently excluding it would be a total that is quietly not the total;
    // coercing it at today's rate would invent a number.
    expect(result.rows[0]!.revenueMinor).toBe(1_000);
    expect(result.meta?.hasUnconvertibleRevenue).toBe(true);
    expect(String(result.meta?.unconvertibleRevenue)).toContain("TRY");
  });

  it("re-running a closed period produces the same number (AC 7)", async () => {
    const unitId = await aUnit();
    await receive(unitId, 2, 100, 2);
    await sell(unitId, 1, 5);
    await paidOrder(1_000, 5);

    const first = await margin();
    const second = await margin();
    expect(second.rows[0]!.marginMinor).toBe(first.rows[0]!.marginMinor);
    expect(second.meta?.costingMethod).toBe(first.meta?.costingMethod);
  });
});
