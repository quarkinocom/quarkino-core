import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { recordMovement } = await import("../../src/services/inventory/ledger.js");
const { adjustUnitStock } = await import("../../src/services/inventory/stock-adjust.service.js");
const { createStockReasonForAdmin, deleteStockReasonForAdmin } =
  await import("../../src/services/inventory/reason-admin.service.js");
const { completeStocktake, openStocktake, recordCount } =
  await import("../../src/services/inventory/stocktake.service.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { enInventory } = await import("../../src/modules/commerce/messages/en/inventory.js");
const { faInventory } = await import("../../src/modules/commerce/messages/fa/inventory.js");

await composeFirstParty();

/** Round 2 of the stock ledger, the reasons, the stocktake and the first unit (F-473 to F-478). */
const uid = () => Math.random().toString(36).slice(2, 10);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function aUnit(quantity = 0, over: Record<string, unknown> = {}): Promise<string> {
  const unit = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: `grp-${uid()}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
      quantity,
      tracksQuantity: true,
      ...over,
    },
  });
  return unit.id;
}

/** The outcome of a promise as a value, so a test can read a refusal. */
const outcome = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: { statusCode?: number; messageKey?: string; details?: Record<string, unknown> }) => ({
      ok: false as const,
      error,
    }),
  );

beforeEach(async () => resetDatabase());

describe("a hand-written stock movement (F-473)", () => {
  let actor: string;
  beforeEach(async () => {
    actor = (await prisma.user.create({ data: { email: `op-${uid()}@example.com` } })).id;
  });

  it.each(["stocktake", "opening_balance", "reconciliation", "cost_correction"])(
    "🔴 refuses the reason %s, which only a document writes, and writes nothing",
    async (reasonKey) => {
      const id = await aUnit(5);
      const r = await outcome(adjustUnitStock(id, { quantity: 1, reasonKey }, rootAccess(), actor));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ statusCode: 422 });
      expect(await prisma.stockMovement.count({ where: { productUnitId: id } })).toBe(0);
    },
  );

  it("still takes the operator's own reasons: a delivery, a loss, a correction", async () => {
    const id = await aUnit(5);
    for (const reasonKey of ["delivery", "lost", "correction"]) {
      const quantity = reasonKey === "lost" ? -1 : 1;
      await adjustUnitStock(id, { quantity, reasonKey }, rootAccess(), actor);
    }
    expect(await prisma.stockMovement.count({ where: { productUnitId: id } })).toBe(3);
  });

  it("names the unit when an adjustment would go below nought (F-475)", async () => {
    const id = await aUnit(1);
    const r = await outcome(
      adjustUnitStock(id, { quantity: -3, reasonKey: "lost" }, rootAccess(), actor),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.messageKey).toBe("inventory.stock_below_zero");
      expect(r.error.details).toMatchObject({ units: [{ productUnitId: id }] });
    }
  });
});

describe("the reason vocabulary under a race (F-474)", () => {
  it("🔴 the loser of two creates of one key is a 409, not a 500", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const winner = prisma.$transaction(async (tx) => {
      await tx.stockReason.create({
        data: { kind: "written_off", key: "spilled", name: "Spilled" },
      });
      await held;
    });
    await pause(200);
    const loser = outcome(
      createStockReasonForAdmin({ kind: "written_off", key: "spilled", name: "Spilled again" }),
    );
    await pause(300);
    release();
    await winner;
    const r = await loser;
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.error).toMatchObject({ statusCode: 409, messageKey: "inventory.reason_key_taken" });
  });

  it("🔴 a delete that a movement overtakes is a 409, not a 500", async () => {
    const reason = await prisma.stockReason.create({
      data: { kind: "written_off", key: "dropped", name: "Dropped" },
    });
    const id = await aUnit(5);
    const location = await prisma.stockLocation.findFirstOrThrow();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // A movement naming the reason is being written and not yet committed.
    const writer = prisma.$transaction(async (tx) => {
      await tx.stockMovement.create({
        data: {
          productUnitId: id,
          stockLocationId: location.id,
          kind: "written_off",
          quantity: -1,
          reasonId: reason.id,
        },
      });
      await held;
    });
    await pause(200);
    const deleting = outcome(deleteStockReasonForAdmin(reason.id));
    await pause(300);
    release();
    await writer;
    const r = await deleting;
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.error).toMatchObject({ statusCode: 409, messageKey: "inventory.reason_in_use" });
  });
});

describe("a stocktake (F-475, F-476, F-477)", () => {
  it("🔴 F-475: the refusal below nought names the line and the unit", async () => {
    const id = await aUnit(2);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await recordCount(stocktake.id, [{ productUnitId: id, countedQuantity: 1 }]);
    await pause(30);
    // Three leave after the count was taken: the balance the close reconciles to is below nought.
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: id,
        quantity: -3,
        kind: "written_off",
        reasonKey: "lost",
      }),
    );
    const r = await outcome(completeStocktake({ stocktakeId: stocktake.id }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.messageKey).toBe("inventory.stock_below_zero");
      const lines = r.error.details?.lines as { productUnitId: string; lineId: string }[];
      expect(lines.map((l) => l.productUnitId)).toEqual([id]);
      expect(lines[0]!.lineId).toBeTruthy();
    }
  });

  it("🔴 F-476: ids that cannot be counted are refused at opening, and listed", async () => {
    const good = await aUnit(3);
    const untracked = await aUnit(3, { tracksQuantity: false });
    const retired = await aUnit(3, { retiredAt: new Date() });
    const r = await outcome(
      openStocktake({
        organizationId: ROOT_ORGANIZATION_ID,
        productUnitIds: [good, untracked, retired, "no-such-unit"],
      }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.statusCode).toBe(422);
      expect((r.error.details?.productUnitIds as string[]).sort()).toEqual(
        [untracked, retired, "no-such-unit"].sort(),
      );
    }
    expect(await prisma.stocktake.count()).toBe(0);
  });

  it("F-476: only uncountable ids still lists them rather than saying nothing to count", async () => {
    const untracked = await aUnit(3, { tracksQuantity: false });
    const r = await outcome(
      openStocktake({ organizationId: ROOT_ORGANIZATION_ID, productUnitIds: [untracked] }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.details?.productUnitIds).toEqual([untracked]);
  });

  it("🔴 F-477: a count carries the moment the client counted, and absent means now", async () => {
    const id = await aUnit(5);
    const other = await aUnit(5);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    await pause(100);
    const when = new Date(Date.now() - 20);
    await recordCount(stocktake.id, [
      { productUnitId: id, countedQuantity: 5, countedAt: when.toISOString() },
      { productUnitId: other, countedQuantity: 5 },
    ]);
    const lines = await prisma.stocktakeLine.findMany({ where: { stocktakeId: stocktake.id } });
    const byUnit = new Map(lines.map((l) => [l.productUnitId, l.countedAt]));
    expect(byUnit.get(id)).toEqual(when);
    expect(Math.abs(byUnit.get(other)!.getTime() - Date.now())).toBeLessThan(5000);
  });

  it("🔴 F-477: a moment in the future, or before the stocktake opened, is refused", async () => {
    const id = await aUnit(5);
    const stocktake = await openStocktake({ organizationId: ROOT_ORGANIZATION_ID });
    const future = await outcome(
      recordCount(stocktake.id, [
        { productUnitId: id, countedQuantity: 5, countedAt: new Date(Date.now() + 3_600_000) },
      ]),
    );
    const before = await outcome(
      recordCount(stocktake.id, [
        { productUnitId: id, countedQuantity: 5, countedAt: new Date(Date.now() - 3_600_000) },
      ]),
    );
    for (const r of [future, before]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ statusCode: 422 });
    }
    expect(
      (await prisma.stocktakeLine.findFirstOrThrow({ where: { stocktakeId: stocktake.id } }))
        .countedAt,
    ).toBeNull();
  });

  it("the new refusals have a message in English and in Persian", () => {
    for (const key of [
      "inventory.reason_written_by_documents",
      "inventory.stocktake_units_not_countable",
      "inventory.stocktake_counted_at_out_of_range",
    ]) {
      expect(enInventory[key], key).toBeTruthy();
      expect(faInventory[key], key).toBeTruthy();
    }
  });
});

describe("the first unit of a product, minted twice at once (F-478)", () => {
  it("🔴 the loser reads the winner's unit and is not answered with an aborted transaction", async () => {
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "P",
        slug: "p-r2",
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000 },
      },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let winnerId = "";
    // The winner's insert is in flight and uncommitted.
    const winner = prisma.$transaction(async (tx) => {
      const unitOfMeasure = await tx.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
      winnerId = (
        await tx.productUnit.create({
          data: {
            organizationId: entry.organizationId,
            translationGroupId: entry.translationGroupId,
            unitOfMeasureId: unitOfMeasure.id,
            isImplicit: true,
          },
        })
      ).id;
      await held;
    });
    await pause(200);
    const loser = outcome(ensureImplicitUnit(entry.id));
    await pause(300);
    release();
    await winner;
    const r = await loser;
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) expect(r.value.id).toBe(winnerId);
    expect(
      await prisma.productUnit.count({
        where: { translationGroupId: entry.translationGroupId, isImplicit: true },
      }),
    ).toBe(1);
  });
});
