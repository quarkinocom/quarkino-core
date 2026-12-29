import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import {
  ledgerBalanceOf,
  listMovementsForUnit,
  recordMovement,
} from "../../src/services/inventory/ledger.js";
import {
  markProductSold,
  releaseProduct,
  reserveProduct,
  restockSoldProduct,
} from "../../src/repositories/cart/reservation.repository.js";
import { AppError } from "../../src/utils/app-error.js";
import { MOVEMENT_KINDS } from "../../src/services/inventory/movement-kinds.js";

/**
 * The append-only stock ledger (M38 T38.3a + T38.3b).
 *
 * The two sub-tasks are tested together because they are one mechanism: the
 * vocabulary is only meaningful as the thing a movement is filed under, and
 * "a reason in use cannot be deleted" cannot be asserted without movements to
 * use it.
 */
describe("the stock ledger (M38 T38.3a, T38.3b)", () => {
  let productTypeId: string;

  async function unitFor(slug: string, data: Record<string, unknown> = {}) {
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, ...data },
      },
    });
    return { entry, unit: await ensureImplicitUnit(entry.id) };
  }

  /** The message key a refusal carries, per field. */
  async function fieldsOf(run: () => Promise<unknown>): Promise<Record<string, string>> {
    try {
      await run();
    } catch (error) {
      if (error instanceof AppError) {
        return (error.details?.fields ?? { _: error.messageKey ?? "" }) as Record<string, string>;
      }
      throw error;
    }
    throw new Error("expected a refusal");
  }

  beforeEach(async () => {
    await resetDatabase();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  describe("the vocabulary (T38.3a)", () => {
    it("declares a sign for every kind, and refuses a movement contradicting it (AC1)", async () => {
      const { unit } = await unitFor("a");
      expect(MOVEMENT_KINDS.every((k) => ["in", "out", "either"].includes(k.sign))).toBe(true);

      // `written_off` takes stock away; a positive one would quietly INCREASE it.
      expect(
        await fieldsOf(() =>
          prisma.$transaction((tx) =>
            recordMovement(tx, {
              productUnitId: unit.id,
              quantity: 5,
              kind: "written_off",
              reasonKey: "damaged",
            }),
          ),
        ),
      ).toMatchObject({ quantity: "inventory.movement_sign_mismatch" });

      // And the same the other way round.
      expect(
        await fieldsOf(() =>
          prisma.$transaction((tx) =>
            recordMovement(tx, {
              productUnitId: unit.id,
              quantity: -5,
              kind: "stock_in",
              reasonKey: "delivery",
            }),
          ),
        ),
      ).toMatchObject({ quantity: "inventory.movement_sign_mismatch" });
    });

    it("refuses a reason used under a kind it does not belong to (AC2)", async () => {
      const { unit } = await unitFor("b");
      // `damaged` is a write-off, not an arrival.
      expect(
        await fieldsOf(() =>
          prisma.$transaction((tx) =>
            recordMovement(tx, {
              productUnitId: unit.id,
              quantity: 5,
              kind: "stock_in",
              reasonKey: "damaged",
            }),
          ),
        ),
      ).toMatchObject({ reasonKey: "inventory.reason_kind_mismatch" });
    });

    it("refuses a reason nobody declared, at the write (AC6)", async () => {
      const { unit } = await unitFor("c");
      expect(
        await fieldsOf(() =>
          prisma.$transaction((tx) =>
            recordMovement(tx, {
              productUnitId: unit.id,
              quantity: 5,
              kind: "stock_in",
              reasonKey: "made_up",
            }),
          ),
        ),
      ).toMatchObject({ reasonKey: "inventory.reason_not_declared" });
    });

    it("lets an operator add a reason without a deploy (AC3)", async () => {
      const { createStockReasonForAdmin } =
        await import("../../src/services/inventory/reason-admin.service.js");
      const reason = await createStockReasonForAdmin({
        kind: "written_off",
        key: "water_damage",
        name: "Water damage",
      });
      expect(reason.isSystem).toBe(false);

      const { unit } = await unitFor("d");
      const movement = await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: -1,
          kind: "written_off",
          reasonKey: "water_damage",
        }),
      );
      expect(movement.reasonId).toBe(reason.id);
    });

    it("refuses to delete a reason in use, with a keyed 409 (AC4)", async () => {
      const { createStockReasonForAdmin, deleteStockReasonForAdmin } =
        await import("../../src/services/inventory/reason-admin.service.js");
      const reason = await createStockReasonForAdmin({
        kind: "written_off",
        key: "chewed",
        name: "Chewed by the shop cat",
      });
      // Unused, so it goes.
      await expect(deleteStockReasonForAdmin(reason.id)).resolves.toBeUndefined();

      const again = await createStockReasonForAdmin({
        kind: "written_off",
        key: "chewed",
        name: "Chewed by the shop cat",
      });
      const { unit } = await unitFor("e");
      await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: -1,
          kind: "written_off",
          reasonKey: "chewed",
        }),
      );
      await expect(deleteStockReasonForAdmin(again.id)).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "inventory.reason_in_use",
      });
    });

    it("refuses to delete or deactivate a reason the system writes", async () => {
      const { deleteStockReasonForAdmin, updateStockReasonForAdmin } =
        await import("../../src/services/inventory/reason-admin.service.js");
      const sale = await prisma.stockReason.findUniqueOrThrow({ where: { key: "sale" } });
      await expect(deleteStockReasonForAdmin(sale.id)).rejects.toMatchObject({ statusCode: 409 });
      await expect(updateStockReasonForAdmin(sale.id, { isActive: false })).rejects.toMatchObject({
        statusCode: 409,
      });
      // Renaming IS allowed — the wording belongs to the operator.
      const renamed = await updateStockReasonForAdmin(sale.id, { name: "Sold" });
      expect(renamed.name).toBe("Sold");
    });

    it("refuses to re-file a reason under another kind once it exists", async () => {
      const { updateStockReasonForAdmin } =
        await import("../../src/services/inventory/reason-admin.service.js");
      const damaged = await prisma.stockReason.findUniqueOrThrow({ where: { key: "damaged" } });
      await expect(
        updateStockReasonForAdmin(damaged.id, { kind: "stock_in" }),
      ).rejects.toMatchObject({ messageKey: "inventory.reason_kind_immutable" });
    });
  });

  describe("the ledger (T38.3b)", () => {
    it("is immutable — update and delete are refused by the database (AC1, AC2)", async () => {
      const { unit } = await unitFor("f");
      const movement = await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: 3,
          kind: "stock_in",
          reasonKey: "delivery",
        }),
      );

      // Not merely absent from the service: refused for anything that goes
      // around it, which is what makes the rows evidence.
      await expect(
        prisma.stockMovement.update({ where: { id: movement.id }, data: { quantity: 99 } }),
      ).rejects.toThrow(/append-only/);
      await expect(prisma.stockMovement.delete({ where: { id: movement.id } })).rejects.toThrow(
        /append-only/,
      );
    });

    it("corrects with a compensating entry, never an edit (AC2)", async () => {
      const { unit } = await unitFor("g");
      await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: 10,
          kind: "stock_in",
          reasonKey: "delivery",
        }),
      );
      // The delivery was really 7. The fix ADDS a row.
      await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: -3,
          kind: "adjustment",
          reasonKey: "stocktake",
          note: "Delivery miscounted",
        }),
      );
      // 1 opening + 10 − 3
      expect(await ledgerBalanceOf(unit.id)).toBe(8);
      expect((await listMovementsForUnit(unit.id)).length).toBe(3);
    });

    it("leaves neither the movement nor the state change when one fails (AC4)", async () => {
      const { unit } = await unitFor("h");
      const before = await ledgerBalanceOf(unit.id);

      await expect(
        prisma.$transaction(async (tx) => {
          await recordMovement(tx, {
            productUnitId: unit.id,
            quantity: 5,
            kind: "stock_in",
            reasonKey: "delivery",
          });
          throw new Error("the caller failed after writing the movement");
        }),
      ).rejects.toThrow(/the caller failed/);

      expect(await ledgerBalanceOf(unit.id)).toBe(before);
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).quantity,
      ).toBe(before);
    });

    it("moves the cached figure by exactly what it wrote", async () => {
      const { unit } = await unitFor("i");
      await prisma.$transaction((tx) =>
        recordMovement(tx, {
          productUnitId: unit.id,
          quantity: 4,
          kind: "stock_in",
          reasonKey: "delivery",
        }),
      );
      const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } });
      expect(row.quantity).toBe(await ledgerBalanceOf(unit.id));
      expect(row.quantity).toBe(5); // 1 opening + 4
    });

    it("records a location on every row, from the first (D38.3)", async () => {
      const { unit } = await unitFor("j");
      const movements = await prisma.stockMovement.findMany({ where: { productUnitId: unit.id } });
      expect(movements.length).toBeGreaterThan(0);
      for (const m of movements) expect(m.stockLocationId).toBeTruthy();

      const location = await prisma.stockLocation.findFirstOrThrow({ where: { isDefault: true } });
      expect(movements[0]!.stockLocationId).toBe(location.id);
      // And the location cannot be tidied away while movements cite it.
      await expect(prisma.stockLocation.delete({ where: { id: location.id } })).rejects.toThrow();
    });

    it("reaches its organisation through the product, never a column of its own (D38.3)", async () => {
      const columns = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'stock_movements'`,
      );
      expect(columns.map((c) => c.column_name)).not.toContain("organization_id");
    });

    describe("every path that changes stock writes exactly one movement (AC3)", () => {
      it("minting a unit records its opening balance", async () => {
        const { unit } = await unitFor("k");
        const movements = await listMovementsForUnit(unit.id);
        expect(movements).toHaveLength(1);
        expect(movements[0]).toMatchObject({ quantity: 1, kind: "stock_in" });
        expect(movements[0]!.reason.key).toBe("opening_balance");
      });

      it("a sale writes one `sold_out`", async () => {
        const { entry, unit } = await unitFor("l");
        await markProductSold(entry.id);
        const movements = await listMovementsForUnit(unit.id);
        expect(movements).toHaveLength(2); // opening + sale
        expect(movements[0]).toMatchObject({ quantity: -1, kind: "sold_out" });
        expect(await ledgerBalanceOf(unit.id)).toBe(0);
      });

      it("a cancelled sale writes one `returned_in`", async () => {
        const { entry, unit } = await unitFor("m");
        await markProductSold(entry.id);
        await restockSoldProduct(entry.id);
        const movements = await listMovementsForUnit(unit.id);
        expect(movements).toHaveLength(3);
        expect(movements[0]).toMatchObject({ quantity: 1, kind: "returned_in" });
        expect(await ledgerBalanceOf(unit.id)).toBe(1);
      });

      it("a hold and its release write NONE — a claim is not a movement", async () => {
        const { entry, unit } = await unitFor("n");
        const before = await listMovementsForUnit(unit.id);
        await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000));
        await releaseProduct(entry.id);
        // The piece never left the shelf, so the balance never moved. Writing a
        // row here would make the ledger disagree with what is physically there.
        expect(await listMovementsForUnit(unit.id)).toHaveLength(before.length);
        expect(await ledgerBalanceOf(unit.id)).toBe(1);
      });
    });
  });

  describe("where a sale takes from, and a return goes back to (#356)", () => {
    const inTx = (input: Parameters<typeof recordMovement>[1]) =>
      prisma.$transaction((tx) => recordMovement(tx, input));
    /** What each place holds of the unit, by its key. */
    async function heldBy(productUnitId: string) {
      const sums = await prisma.stockMovement.groupBy({
        by: ["stockLocationId"],
        where: { productUnitId },
        _sum: { quantity: true },
      });
      const places = await prisma.stockLocation.findMany();
      return Object.fromEntries(
        sums.map((row) => [
          places.find((place) => place.id === row.stockLocationId)!.key,
          row._sum.quantity ?? 0,
        ]),
      );
    }
    /** A counted unit of `quantity`, `away` of them moved to a second place. */
    async function spread(slug: string, quantity: number, away: number) {
      const { unit } = await unitFor(slug);
      const main = await prisma.stockLocation.findFirstOrThrow({ where: { isDefault: true } });
      const store = await prisma.stockLocation.upsert({
        where: { organizationId_key: { organizationId: main.organizationId, key: "store" } },
        update: {},
        create: { organizationId: main.organizationId, key: "store", name: "Store room" },
      });
      if (quantity > 1) {
        await inTx({
          productUnitId: unit.id,
          quantity: quantity - 1,
          kind: "stock_in",
          reasonKey: "delivery",
        });
      }
      const moved = { productUnitId: unit.id, kind: "adjustment", reasonKey: "reconciliation" };
      await inTx({ ...moved, quantity: -away, stockLocationId: main.id });
      await inTx({ ...moved, quantity: away, stockLocationId: store.id });
      return { unit, store, main };
    }
    const sale = (productUnitId: string, quantity = -1) =>
      inTx({ productUnitId, quantity, kind: "sold_out", reasonKey: "sale" });
    const back = (productUnitId: string) =>
      inTx({ productUnitId, quantity: 1, kind: "returned_in", reasonKey: "sale_cancelled" });

    it("🔴 a piece moved out of the default place is sold from where it is, and comes back there", async () => {
      const { unit } = await spread("moved", 1, 1);
      const entry = await prisma.entry.findFirstOrThrow({ where: { slug: "moved" } });
      await markProductSold(entry.id);
      expect(await heldBy(unit.id)).toEqual({ default: 0, store: 0 });
      await restockSoldProduct(entry.id);
      expect(await heldBy(unit.id)).toEqual({ default: 0, store: 1 });
    });

    it("the default place is preferred while it holds enough, then the one that does", async () => {
      const { unit } = await spread("both", 5, 3);
      await sale(unit.id, -2);
      expect(await heldBy(unit.id)).toEqual({ default: 0, store: 3 });
      await sale(unit.id, -2);
      expect(await heldBy(unit.id)).toEqual({ default: 0, store: 1 });
      // One back to each sale's own place, the latest sale's first.
      await back(unit.id);
      await back(unit.id);
      await back(unit.id);
      expect(await heldBy(unit.id)).toEqual({ default: 1, store: 3 });
    });

    it("🔴 two sales at once do not both take the last piece of one place", async () => {
      const { unit } = await spread("two", 2, 1);
      // The first sale has chosen its place and not committed when the second asks.
      let chosen!: () => void;
      const first = new Promise<void>((resolve) => (chosen = resolve));
      let letGo!: () => void;
      const second = new Promise<void>((resolve) => (letGo = resolve));
      const input = { productUnitId: unit.id, quantity: -1, kind: "sold_out", reasonKey: "sale" };
      const one = prisma.$transaction(async (tx) => {
        await recordMovement(tx, input);
        chosen();
        await second;
      });
      await first;
      const two = inTx(input);
      await vi.waitFor(async () => {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        expect(row!.n).toBe(1);
      });
      letGo();
      await Promise.all([one, two]);
      expect(await heldBy(unit.id)).toEqual({ default: 0, store: 0 });
    });

    it("a return whose place is no longer used goes to the default", async () => {
      const { unit, store } = await spread("retired", 1, 1);
      await sale(unit.id);
      await prisma.stockLocation.update({
        where: { id: store.id },
        data: { retiredAt: new Date() },
      });
      await back(unit.id);
      expect(await heldBy(unit.id)).toEqual({ default: 1, store: 0 });
    });

    it("a correction that names no place is still the default's", async () => {
      const { unit } = await spread("correction", 1, 1);
      await inTx({
        productUnitId: unit.id,
        quantity: 1,
        kind: "adjustment",
        reasonKey: "reconciliation",
      });
      expect(await heldBy(unit.id)).toEqual({ default: 1, store: 1 });
    });
  });
});
