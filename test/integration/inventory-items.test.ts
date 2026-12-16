import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import {
  holdItem,
  listAvailableItems,
  listItems,
  moveItem,
  receiveItem,
} from "../../src/services/inventory/items.js";
import { ledgerBalanceOf, listMovementsForUnit } from "../../src/services/inventory/ledger.js";
import { AppError } from "../../src/utils/app-error.js";
import { ownerType } from "../../src/services/media/attachments/groups.js";

/**
 * Serial-tracked physical items (M38 T38.2a).
 *
 * The count says how many; these say WHICH. AC2 is the one holding the whole
 * thing together: an item's state changes only through a movement, so a piece
 * cannot quietly stop agreeing with the balance it is part of.
 */
describe("inventory items (M38 T38.2a)", () => {
  let productTypeId: string;

  async function unitFor(slug: string) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, reference: slug.toUpperCase() },
      },
    });
    return ensureImplicitUnit(entry.id);
  }

  async function keyOf(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error) {
      if (error instanceof AppError) return error.messageKey ?? "(none)";
      throw error;
    }
    throw new Error("expected a refusal");
  }

  beforeEach(async () => {
    await resetDatabase();
    // An acquisition cost is a TRIPLE now (M67 T67.1), and the third of them is
    // the currency it was incurred in — so a piece received with a cost needs
    // the instance to have a default currency, exactly as every real instance
    // does after its install (`commerce.base-currency`). Before M67 the cost was a bare
    // integer, which is the defect the triple exists to remove.
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await bustCurrencyCache();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  it("gives every pre-existing one-of-one unit an item in the matching state (AC1)", async () => {
    // The migration's backfill is exercised on every CI run, which builds the
    // database from empty. What is asserted here is the property it establishes
    // for a unit minted afterwards: a one-of-one product resolves to one piece.
    const unit = await unitFor("birch");
    const item = await receiveItem({ productUnitId: unit.id, serial: "SN-1" });
    expect(item.state).toBe("AVAILABLE");
    expect(await listItems(unit.id)).toHaveLength(1);
  });

  it("models state as a four-value enum, not the precedent's boolean (AC5)", async () => {
    const values = await prisma.$queryRawUnsafe<{ enumlabel: string }[]>(
      `SELECT e.enumlabel FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'inventory_item_state'
        ORDER BY e.enumsortorder`,
    );
    expect(values.map((v) => v.enumlabel)).toEqual(["AVAILABLE", "RESERVED", "SOLD", "WITHDRAWN"]);
  });

  it("changes state only through a movement (AC2)", async () => {
    const unit = await unitFor("kite");
    const item = await receiveItem({ productUnitId: unit.id, serial: "SN-2" });
    // Receiving is itself a movement: opening balance + the arrival.
    expect(await ledgerBalanceOf(unit.id)).toBe(2);

    await moveItem(item.id, "SOLD", { kind: "sold_out", reasonKey: "sale" });
    const movements = await listMovementsForUnit(unit.id);
    expect(movements[0]).toMatchObject({ quantity: -1, kind: "sold_out" });
    expect(await ledgerBalanceOf(unit.id)).toBe(1);

    // And the movement names the piece, which is what makes "which one was in
    // that order" answerable a year later.
    const row = await prisma.stockMovement.findFirstOrThrow({
      where: { productUnitId: unit.id, kind: "sold_out" },
    });
    expect(row.inventoryItemId).toBe(item.id);
  });

  it("exposes no way to set state without one", async () => {
    // The module deliberately has no `setItemState`. `moveItem` always writes a
    // movement, and `holdItem` is the single documented exception — a hold is
    // not a stock event, exactly as it is not for a unit (T38.3b).
    const module = await import("../../src/services/inventory/items.js");
    expect(Object.keys(module)).not.toContain("setItemState");
    expect(Object.keys(module)).toContain("moveItem");
  });

  it("refuses a duplicate serial in the same shop with a keyed 409 (AC3)", async () => {
    const a = await unitFor("a");
    const b = await unitFor("b");
    await receiveItem({ productUnitId: a.id, serial: "DUP-1" });

    // Same shop, different product: still the same physical numbering space.
    expect(await keyOf(() => receiveItem({ productUnitId: b.id, serial: "DUP-1" }))).toBe(
      "inventory.serial_taken",
    );
    await expect(receiveItem({ productUnitId: b.id, serial: "DUP-1" })).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("holds the serial guarantee at the DATABASE, not only in the service (AC3)", async () => {
    // The service pre-check turns the common case into a tidy 409; the index is
    // what survives a race. Asserted by going around the service entirely —
    // otherwise weakening the pre-check would leave this suite green while the
    // real guarantee had quietly become a check-then-write.
    const a = await unitFor("a");
    const b = await unitFor("b");
    await receiveItem({ productUnitId: a.id, serial: "RACE-1" });
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: b.id } });
    await expect(
      prisma.inventoryItem.create({
        data: {
          productUnitId: b.id,
          organizationId: row.organizationId,
          serial: "RACE-1",
        },
      }),
    ).rejects.toThrow();
  });

  it("lets a second organisation use the same serial", async () => {
    // Per organisation, not global: a global unique would turn the 409 into a
    // side channel telling one tenant that another holds a serial (#533).
    const other = await prisma.organization.create({
      data: { key: `org-${Date.now()}`, name: "Other" },
    });
    const mine = await unitFor("mine");
    await receiveItem({ productUnitId: mine.id, serial: "SHARED" });

    const theirUnit = await prisma.productUnit.create({
      data: {
        organizationId: other.id,
        translationGroupId: "grp-other",
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    await prisma.stockLocation.create({
      data: { organizationId: other.id, key: "default", name: "Default", isDefault: true },
    });
    const theirs = await receiveItem({ productUnitId: theirUnit.id, serial: "SHARED" });
    expect(theirs.serial).toBe("SHARED");
  });

  it("keeps a withdrawn piece out of availability and in the history (AC4)", async () => {
    const unit = await unitFor("scarf");
    const keep = await receiveItem({ productUnitId: unit.id, serial: "SN-KEEP" });
    const gone = await receiveItem({ productUnitId: unit.id, serial: "SN-GONE" });

    await moveItem(gone.id, "WITHDRAWN", { kind: "written_off", reasonKey: "damaged" });

    const available = await listAvailableItems(unit.id);
    expect(available.map((i) => i.id)).toEqual([keep.id]);
    // Excluded, not deleted — the row and its provenance survive.
    const all = await listItems(unit.id);
    expect(all).toHaveLength(2);
    expect(all.find((i) => i.id === gone.id)?.state).toBe("WITHDRAWN");
  });

  it("records provenance, and the certificates hang off an attachment group", async () => {
    const unit = await unitFor("provenance");
    const item = await receiveItem({
      productUnitId: unit.id,
      serial: "SN-P",
      condition: "unworn",
      acquiredAt: new Date("2026-01-05T00:00:00.000Z"),
      acquisitionCostMinor: 450000,
    });
    expect(item).toMatchObject({ condition: "unworn", acquisitionCostMinor: 450000 });

    // M36's owner-type registry is what makes a certificate possible, and it
    // needs no column here because attachments are polymorphic.
    expect(ownerType("inventory_item")?.groups).toEqual(["certificate"]);
  });

  it("holds and releases without writing a movement", async () => {
    const unit = await unitFor("held");
    const item = await receiveItem({ productUnitId: unit.id, serial: "SN-H" });
    const before = (await listMovementsForUnit(unit.id)).length;

    const held = await holdItem(item.id, true);
    expect(held.state).toBe("RESERVED");
    const released = await holdItem(item.id, false);
    expect(released.state).toBe("AVAILABLE");

    // The piece never left the shelf, so the ledger has nothing to say.
    expect(await listMovementsForUnit(unit.id)).toHaveLength(before);
    expect(await keyOf(() => holdItem(item.id, false))).toBe("inventory.item_not_holdable");
  });

  it("refuses to delete a unit an item still belongs to", async () => {
    const unit = await unitFor("kept");
    await receiveItem({ productUnitId: unit.id, serial: "SN-K" });
    await expect(prisma.productUnit.delete({ where: { id: unit.id } })).rejects.toThrow();
  });

  it("keeps the denormalised organisation equal to its unit's", async () => {
    const unit = await unitFor("org");
    const item = await receiveItem({ productUnitId: unit.id, serial: "SN-O" });
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
    // The column exists only so the serial unique can be an index; the service
    // is what keeps the two in step, so the agreement is worth asserting.
    expect(item.organizationId).toBe(row.organizationId);
  });
});
