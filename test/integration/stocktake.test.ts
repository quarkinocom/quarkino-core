import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const {
  abandonStocktake,
  completeStocktake,
  openStocktake,
  recordCount,
  reconcileSerial,
  reviewStocktake,
} = await import("../../src/services/inventory/stocktake.service.js");
const { receiveItem, moveItem } = await import("../../src/services/inventory/items.js");
const { staticPermissions } = await import("../../src/services/authz/catalog.js");

/**
 * Counting the shelf, and the race every stocktake feature ships with
 * (M67 T67.4, #249).
 *
 * The centre of this file is one test: **stock moves while the count is in
 * progress**. Every implementation is correct when nothing moves, which is
 * every test and no real warehouse — so that case is written first and the rest
 * follow it.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

async function aUnit(quantity = 0): Promise<string> {
  const unit = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: `grp-${uid()}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
      quantity,
      // A unit nobody counts is a unit nobody tracks, and `openStocktake`
      // snapshots only tracked ones.
      tracksQuantity: true,
    },
  });
  return unit.id;
}

const move = (productUnitId: string, quantity: number, kind: string, reasonKey: string) =>
  prisma.$transaction((tx) => recordMovement(tx, { productUnitId, quantity, kind, reasonKey }));

describe("stocktake (T67.4)", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => resetDatabase());

  it("🔴 reconciles against what MOVED during the count, not against a stale figure (AC 3)", async () => {
    // The defect this whole task exists to avoid. The shelf held 10 when the
    // count opened; two were shipped while the counter walked the aisle; the
    // counter found 8. Nothing is missing.
    const unitId = await aUnit(10);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await move(unitId, -2, "sold_out", "sale");
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 8 }]);

    const result = await completeStocktake({ stocktakeId: stocktake.id });
    // Computed against the 10, this writes off 2 that were never lost — a
    // discrepancy the stocktake INVENTED.
    expect(result.linesAdjusted).toBe(0);
    expect(result.movementsWritten).toBe(0);

    const review = await reviewStocktake(stocktake.id);
    const line = review!.lines[0]!;
    expect(line.expectedAtSnapshot).toBe(10);
    expect(line.movedSinceSnapshot).toBe(-2);
    expect(line.adjustment).toBe(0);
  });

  it("still finds a REAL shortfall while stock is moving", async () => {
    // The other half of the same arithmetic, and the reason the first test is
    // not just "always report zero": 10 on the shelf, 2 shipped, 6 found — two
    // are genuinely gone.
    const unitId = await aUnit(10);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await move(unitId, -2, "sold_out", "sale");
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 6 }]);

    const result = await completeStocktake({ stocktakeId: stocktake.id });
    expect(result.linesAdjusted).toBe(1);

    const line = (await reviewStocktake(stocktake.id))!.lines[0]!;
    expect(line.adjustment).toBe(-2);
    const unit = await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } });
    expect(unit.quantity).toBe(6);
  });

  it("🔴 leaves alone what moved AFTER the count, up to the close", async () => {
    // Counted at 10:00, one sold at 10:30, closed at 11:00. The counter saw ten
    // and there were ten; the sale is already off the balance. A close that put
    // it back would offer a piece the shelf does not hold.
    const unitId = await aUnit(10);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 10 }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await move(unitId, -1, "sold_out", "sale");

    const result = await completeStocktake({ stocktakeId: stocktake.id });
    expect(result.linesAdjusted).toBe(0);
    const unit = await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } });
    expect(unit.quantity).toBe(9);
  });

  it("finds a shortfall at the count and keeps a sale after it", async () => {
    const unitId = await aUnit(10);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await move(unitId, -2, "sold_out", "sale");
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 7 }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await move(unitId, -3, "sold_out", "sale");

    await completeStocktake({ stocktakeId: stocktake.id });
    const line = (await reviewStocktake(stocktake.id))!.lines[0]!;
    expect(line.movedSinceSnapshot).toBe(-2);
    expect(line.adjustment).toBe(-1);
    const unit = await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } });
    expect(unit.quantity).toBe(4);
  });

  it("does not count a retired unit", async () => {
    const unitId = await aUnit(1);
    await prisma.productUnit.update({ where: { id: unitId }, data: { retiredAt: new Date() } });
    await expect(openStocktake({ organizationId: ROOT_ORGANIZATION_ID })).rejects.toThrow();
  });

  it("writes NO movement when the count agrees (AC 2)", async () => {
    const unitId = await aUnit(5);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 5 }]);
    const result = await completeStocktake({ stocktakeId: stocktake.id });

    // A ledger full of zero-quantity rows is a ledger nobody reads.
    expect(result.movementsWritten).toBe(0);
    expect(await prisma.stockMovement.count({ where: { productUnitId: unitId } })).toBe(0);
    // The count is still recorded — on the line, where it belongs.
    expect((await reviewStocktake(stocktake.id))!.lines[0]!.countedQuantity).toBe(5);
  });

  it("cites the document, so the adjustments are one recognisable event (AC 1)", async () => {
    const unitId = await aUnit(5);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 3 }]);
    await completeStocktake({ stocktakeId: stocktake.id });

    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { productUnitId: unitId },
      include: { reason: true },
    });
    expect(movement.documentType).toBe("stocktake");
    expect(movement.documentId).toBe(stocktake.id);
    // AC 4: a reason from the existing vocabulary, not improvised per row.
    expect(movement.reason.key).toBe("stocktake");
    expect(movement.kind).toBe("adjustment");
  });

  it("🔴 adjusts only what it COUNTED — an uncounted shelf is not an empty one (AC 7)", async () => {
    const counted = await aUnit(4);
    const untouched = await aUnit(7);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: counted, countedQuantity: 2 }]);
    await completeStocktake({ stocktakeId: stocktake.id });

    // Treating "nobody counted this" as "this is empty" would write off the
    // warehouse on the strength of one aisle.
    expect(
      (await prisma.productUnit.findUniqueOrThrow({ where: { id: untouched } })).quantity,
    ).toBe(7);
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: counted } })).quantity).toBe(
      2,
    );
  });

  it("can narrow the snapshot to the units it intends to count", async () => {
    const inScope = await aUnit(4);
    const outOfScope = await aUnit(9);
    const stocktake = await openStocktake({
      organizationId: ROOT_ORGANIZATION_ID,
      productUnitIds: [inScope],
    });
    const review = await reviewStocktake(stocktake.id);
    expect(review!.lines).toHaveLength(1);
    expect(review!.lines[0]!.productUnitId).toBe(inScope);
    // And a count for something outside the snapshot is refused rather than
    // invented: a line with no snapshot has no expected figure.
    await expect(
      recordCount(stocktake.id, [{ productUnitId: outOfScope, countedQuantity: 1 }]),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("🔴 a serial found that the system believed SOLD is its own discrepancy (AC 6)", async () => {
    const unitId = await aUnit(1);
    const item = await receiveItem({ productUnitId: unitId, serial: "SER-SOLD" });
    await moveItem(item.id, "SOLD", { kind: "sold_out", reasonKey: "sale" });

    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    const verdict = await prisma.$transaction((tx) =>
      reconcileSerial(tx, stocktake.id, "SER-SOLD", ROOT_ORGANIZATION_ID),
    );
    expect(verdict).toBe("PRESENT_BUT_SOLD");

    // Not folded into a quantity delta: the quantity may even be right, and the
    // only actionable part is WHICH serial — a number would lose it.
    const line = (await reviewStocktake(stocktake.id))!.lines.find(
      (l) => l.inventoryItemId === item.id,
    );
    expect(line?.discrepancy).toBe("PRESENT_BUT_SOLD");
  });

  it("says so when a counted serial belongs to nobody", async () => {
    await aUnit(1);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    const verdict = await prisma.$transaction((tx) =>
      reconcileSerial(tx, stocktake.id, "NEVER-SEEN", ROOT_ORGANIZATION_ID),
    );
    expect(verdict).toBe("UNKNOWN_SERIAL");
  });

  it("keeps counted, expected, moved-since and delta for the September question (AC 9)", async () => {
    const unitId = await aUnit(10);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID, note: "Q1" });
    await move(unitId, -3, "sold_out", "sale");
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 5 }]);
    await completeStocktake({ stocktakeId: stocktake.id });

    const review = await reviewStocktake(stocktake.id);
    expect(review!.state).toBe("COMPLETED");
    const line = review!.lines[0]!;
    // All four kept rather than recomputed: by September the ledger has moved
    // on, and recomputing would answer with today's arithmetic.
    expect(line.expectedAtSnapshot).toBe(10);
    expect(line.movedSinceSnapshot).toBe(-3);
    expect(line.countedQuantity).toBe(5);
    expect(line.adjustment).toBe(-2);
    expect(line.movementId).not.toBeNull();
  });

  it("refuses to complete twice", async () => {
    const unitId = await aUnit(1);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: unitId, countedQuantity: 0 }]);
    await completeStocktake({ stocktakeId: stocktake.id });
    await expect(completeStocktake({ stocktakeId: stocktake.id })).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("🔴 F-094 — a unit already on an open count is refused a second one, and the difference is corrected once", async () => {
    const unitId = await aUnit(10);
    const first = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });

    await expect(
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID, productUnitIds: [unitId] }),
    ).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "inventory.stocktake_unit_already_counted",
    });
    expect(await prisma.stocktake.count()).toBe(1);

    // The one count corrects the shortfall once.
    await recordCount(first.id, [{ productUnitId: unitId, countedQuantity: 8 }]);
    await completeStocktake({ stocktakeId: first.id });
    expect((await prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } })).quantity).toBe(
      8,
    );
  });

  it("🔴 F-094 — two counts of one unit opened at once: one opens, the other is refused", async () => {
    await aUnit(5);
    const results = await Promise.allSettled([
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID }),
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.stocktake.count({ where: { state: "OPEN" } })).toBe(1);
  });

  it("F-094 — other units, and the same unit once its count is closed or abandoned, still open", async () => {
    const a = await aUnit(1);
    const b = await aUnit(1);
    const first = await openStocktake({
      organizationId: ROOT_ORGANIZATION_ID,
      productUnitIds: [a],
    });
    await expect(
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID, productUnitIds: [b] }),
    ).resolves.toMatchObject({ id: expect.any(String) });
    const actor = await prisma.user.create({
      data: { email: `count-${uid()}@x.co`, role: "ADMIN" },
    });
    await abandonStocktake(first.id, actor.id);
    await expect(
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID, productUnitIds: [a] }),
    ).resolves.toMatchObject({ id: expect.any(String) });
  });

  it("🔒 completing a count is a permission of its own (AC 8)", () => {
    // A stocktake can write off any quantity with a reason, which is the same
    // power the order desk's money permissions were separated for.
    const permissions = staticPermissions();
    expect(permissions).toContain("stocktake.create");
    expect(permissions).toContain("stocktake.process");
    expect(permissions).toContain("inventory.edit");
    expect(permissions).not.toContain("inventory.stocktake");
  });
});
