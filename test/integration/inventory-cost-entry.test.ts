import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const { receiveItem } = await import("../../src/services/inventory/items.js");
const { costOfGoodsSold, correctReceiptCost } =
  await import("../../src/services/inventory/cost-of-goods.js");
const { declareCostingMethod } = await import("../../src/services/inventory/costing-policy.js");

/**
 * Filling the cost in, from where it is actually known (M67 T67.2, #247).
 *
 * T67.1 decided what a cost IS. This is about the three ways one can be wrong
 * on the way in: supplied by a caller that has no business knowing it, recorded
 * twice for one physical piece, or quietly edited afterwards.
 */

const jan = (day: number) => new Date(Date.UTC(2026, 0, day));

async function baseCurrency(): Promise<void> {
  await prisma.currency.create({
    data: { code: "AED", name: "UAE Dirham", symbol: "د.إ", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
}

async function aUnit(): Promise<string> {
  const unit = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: `grp-${Math.random().toString(36).slice(2)}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
  return unit.id;
}

const receive = (productUnitId: string, quantity: number, amountMinor: number, day: number) =>
  prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId,
      quantity,
      kind: "stock_in",
      reasonKey: "delivery",
      occurredAt: jan(day),
      cost: { amountMinor },
    }),
  );

const issue = (productUnitId: string, quantity: number, day: number) =>
  prisma.$transaction((tx) =>
    recordMovement(tx, {
      productUnitId,
      quantity: -quantity,
      kind: "sold_out",
      reasonKey: "sale",
      occurredAt: jan(day),
    }),
  );

describe("recording a cost (T67.2)", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await bustCurrencyCache();
    await baseCurrency();
  });

  it("writes the whole triple on a receipt, not a bare integer (AC 1)", async () => {
    const unitId = await aUnit();
    const movement = await receive(unitId, 3, 1_500, 1);
    const row = await prisma.stockMovement.findUniqueOrThrow({ where: { id: movement.id } });
    expect(row.unitCostMinor).toBe(1_500);
    expect(row.costCurrencyCode).toBe("AED");
    expect(row.unitCostBaseMinor).toBe(1_500);
    expect(row.costRateApplied?.toString()).toBe("1");
  });

  it("🔴 refuses a cost on an OUTBOUND movement — a sale does not price the goods (AC 4)", async () => {
    const unitId = await aUnit();
    await receive(unitId, 5, 1_000, 1);
    // A caller that could state what a sale cost could state any margin it
    // liked, and afterwards the figure is indistinguishable from a computed one.
    await expect(
      prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unitId,
          quantity: -1,
          kind: "sold_out",
          reasonKey: "sale",
          occurredAt: jan(2),
          cost: { amountMinor: 1 },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("🔴 refuses two costs for one physical piece (AC 3)", async () => {
    const unitId = await aUnit();
    const item = await receiveItem({
      productUnitId: unitId,
      serial: "SER-1",
      acquisitionCostMinor: 2_000,
      acquiredAt: jan(1),
    });
    // The item says 2000 and this movement says 2500. Both are defensible, the
    // valuation reads one and the margin report reads the other, and nobody
    // wins that reconciliation — so it is refused at the only moment anybody
    // could still be told.
    await expect(
      prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unitId,
          inventoryItemId: item.id,
          quantity: 1,
          kind: "stock_in",
          reasonKey: "delivery",
          occurredAt: jan(2),
          cost: { amountMinor: 2_500 },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("gives a serial-tracked piece and its receipt the SAME cost, by construction", async () => {
    const unitId = await aUnit();
    const item = await receiveItem({
      productUnitId: unitId,
      serial: "SER-2",
      acquisitionCostMinor: 4_200,
      acquiredAt: jan(1),
    });
    const stored = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.acquisitionCostMinor).toBe(4_200);
    expect(stored.acquisitionCurrencyCode).toBe("AED");
    expect(stored.acquisitionCostBaseMinor).toBe(4_200);

    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { inventoryItemId: item.id },
    });
    expect(movement.unitCostBaseMinor).toBe(4_200);
  });

  it("🔴 corrects a cost with a compensating PAIR, never an edit (AC 5)", async () => {
    const unitId = await aUnit();
    const receipt = await receive(unitId, 10, 1_000, 1);

    const { reversalId, replacementId } = await correctReceiptCost({
      movementId: receipt.id,
      organizationId: ROOT_ORGANIZATION_ID,
      amountMinor: 1_200,
    });

    // The original row is untouched — that is what append-only means, and it is
    // what lets somebody see that a figure they reported was computed on 1000.
    const original = await prisma.stockMovement.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(original.unitCostBaseMinor).toBe(1_000);

    const reversal = await prisma.stockMovement.findUniqueOrThrow({ where: { id: reversalId } });
    const replacement = await prisma.stockMovement.findUniqueOrThrow({
      where: { id: replacementId },
    });
    expect(reversal.quantity).toBe(-10);
    expect(replacement.quantity).toBe(10);
    expect(replacement.unitCostBaseMinor).toBe(1_200);
    // The three are recognisable as one event without a foreign key that could
    // delete the evidence.
    expect(reversal.documentType).toBe("cost_correction");
    expect(reversal.documentId).toBe(receipt.id);

    // And the shelf is where it was.
    const unit = await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } });
    expect(unit.quantity).toBe(10);
  });

  it("refuses to 'correct' the cost of an issue, which has none to correct", async () => {
    const unitId = await aUnit();
    await receive(unitId, 5, 1_000, 1);
    const sale = await issue(unitId, 1, 2);
    await expect(
      correctReceiptCost({
        movementId: sale.id,
        organizationId: ROOT_ORGANIZATION_ID,
        amountMinor: 900,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("cost of goods sold, and its coverage (AC 7)", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await bustCurrencyCache();
    await baseCurrency();
  });

  it("computes the window's figure under the method in force, and names it", async () => {
    const unitId = await aUnit();
    await declareCostingMethod({
      organizationId: ROOT_ORGANIZATION_ID,
      method: "FIFO",
      effectiveFrom: jan(1),
    });
    await receive(unitId, 1, 100, 1);
    await receive(unitId, 1, 120, 2);
    await issue(unitId, 1, 3);

    const reading = await costOfGoodsSold({ from: jan(3), to: jan(4), productUnitId: unitId });
    expect(reading.method).toBe("FIFO");
    expect(reading.cogsBaseMinor).toBe(100);
    expect(reading.coverage).toBe(1);
  });

  it("🔴 reads the layers from BEFORE the window, not only inside it", async () => {
    // The plausible wrong version slices the movements to the window first. It
    // is smaller and faster and confidently wrong: every issue whose layer
    // arrived earlier becomes unexplained, and the figure collapses to zero.
    const unitId = await aUnit();
    await receive(unitId, 5, 200, 1);
    await issue(unitId, 2, 10);

    const reading = await costOfGoodsSold({ from: jan(9), to: jan(11), productUnitId: unitId });
    expect(reading.cogsBaseMinor).toBe(400);
    expect(reading.unexplainedUnits).toBe(0);
  });

  it("counts only what left INSIDE the window", async () => {
    const unitId = await aUnit();
    await receive(unitId, 10, 300, 1);
    await issue(unitId, 3, 5);
    await issue(unitId, 2, 15);

    const first = await costOfGoodsSold({ from: jan(4), to: jan(6), productUnitId: unitId });
    expect(first.cogsBaseMinor).toBe(900);
    const second = await costOfGoodsSold({ from: jan(14), to: jan(16), productUnitId: unitId });
    expect(second.cogsBaseMinor).toBe(600);
  });

  it("reports coverage when some of what left was never costed", async () => {
    const unitId = await aUnit();
    // A receipt with no cost at all — the pre-M67 shape, and the one an import
    // without cost columns still produces.
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: unitId,
        quantity: 3,
        kind: "stock_in",
        reasonKey: "delivery",
        occurredAt: jan(1),
      }),
    );
    await receive(unitId, 1, 500, 2);
    await issue(unitId, 4, 5);

    const reading = await costOfGoodsSold({ from: jan(4), to: jan(6), productUnitId: unitId });
    expect(reading.uncostedUnits).toBe(3);
    expect(reading.costedUnits).toBe(1);
    expect(reading.coverage).toBe(0.25);
    // Never zero-valued: 3 units contributed nothing to the figure and said so.
    expect(reading.cogsBaseMinor).toBe(500);
  });
});
