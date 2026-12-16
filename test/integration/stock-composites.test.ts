import { beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { prisma, resetDatabase } from "../helpers/db.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import {
  MAX_COMPOSITE_DEPTH,
  derivedAvailability,
  holdComponents,
  recordCompositeSale,
  releaseComponents,
  resolveComponents,
  setComponents,
} from "../../src/services/inventory/composites.js";
import { ledgerBalanceOf } from "../../src/services/inventory/ledger.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * Composite units (M38 T38.5a) and their reservation (T38.5b).
 *
 * Two properties carry the rest. A composite has no stock of its own, so its
 * availability is derived and cannot go stale. And its parts are taken in a
 * FIXED order, so two sets sharing a part queue instead of deadlocking — which
 * AC1 of T38.5b asserts with forced ordering rather than a race.
 */
describe("composite units (M38 T38.5a, T38.5b)", () => {
  let productTypeId: string;

  async function unitWith(slug: string, quantity: number) {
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
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.productUnit.update({
      where: { id: unit.id },
      data: { tracksQuantity: true, quantity },
    });
    return { entry, unitId: unit.id };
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
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  it("derives availability as the minimum over floor(available / needed) (AC1)", async () => {
    const set = await unitWith("gift-set", 0);
    const a = await unitWith("part-a", 5);
    const b = await unitWith("part-b", 1);

    await setComponents(set.unitId, [
      { componentUnitId: a.unitId, quantity: 2 },
      { componentUnitId: b.unitId, quantity: 1 },
    ]);

    // 2×A with A=5 gives 2 sets; 1×B with B=1 gives 1. The set is 1.
    expect(await derivedAvailability(set.unitId)).toBe(1);

    const components = await resolveComponents(set.unitId);
    expect(components.map((c) => c.sets).sort()).toEqual([1, 2]);
  });

  it("makes a set unavailable when any part is, with no separate flag (AC5)", async () => {
    const set = await unitWith("hamper", 0);
    const a = await unitWith("wine", 4);
    const b = await unitWith("glass", 0);
    await setComponents(set.unitId, [
      { componentUnitId: a.unitId, quantity: 1 },
      { componentUnitId: b.unitId, quantity: 2 },
    ]);

    expect(await derivedAvailability(set.unitId)).toBe(0);
    // Nothing was set to make that true — there is no `isAvailable` column to
    // forget, which is the whole reason availability is derived.
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: set.unitId } });
    expect(row.quantity).toBe(0);
  });

  it("tells 'not a set' apart from 'a set with none available'", async () => {
    const plain = await unitWith("plain", 3);
    expect(await derivedAvailability(plain.unitId)).toBeNull();

    const set = await unitWith("empty-set", 0);
    const part = await unitWith("part", 0);
    await setComponents(set.unitId, [{ componentUnitId: part.unitId, quantity: 1 }]);
    expect(await derivedAvailability(set.unitId)).toBe(0);
  });

  describe("the cycle guard runs at WRITE time (AC3)", () => {
    it("refuses a set that contains itself", async () => {
      const set = await unitWith("self", 0);
      expect(
        await keyOf(() =>
          setComponents(set.unitId, [{ componentUnitId: set.unitId, quantity: 1 }]),
        ),
      ).toBe("inventory.component_cycle");
    });

    it("refuses a cycle closed through a component", async () => {
      const a = await unitWith("a", 0);
      const b = await unitWith("b", 0);
      await setComponents(a.unitId, [{ componentUnitId: b.unitId, quantity: 1 }]);
      // b containing a would close the loop — found by walking, not by luck.
      expect(
        await keyOf(() => setComponents(b.unitId, [{ componentUnitId: a.unitId, quantity: 1 }])),
      ).toBe("inventory.component_cycle");
      // And the refusal left nothing behind.
      expect(await resolveComponents(b.unitId)).toEqual([]);
    });

    it("refuses nesting beyond the cap (AC4)", async () => {
      // The cap counts the PATH walked from the root, so a chain of
      // MAX_COMPOSITE_DEPTH nodes is the deepest that resolves.
      const nodes: { entry: unknown; unitId: string }[] = [];
      for (let i = 0; i < MAX_COMPOSITE_DEPTH + 1; i += 1) {
        nodes.push(await unitWith(`level-${i}`, 0));
      }

      // Bottom-up, the deepest legal chain: level-1 → level-2 → … up to the cap.
      for (let i = MAX_COMPOSITE_DEPTH - 1; i >= 1; i -= 1) {
        await setComponents(nodes[i]!.unitId, [
          { componentUnitId: nodes[i + 1]!.unitId, quantity: 1 },
        ]);
      }
      expect(await resolveComponents(nodes[1]!.unitId)).toHaveLength(1);

      // One level more, and the walk from the new root exceeds the cap.
      expect(
        await keyOf(() =>
          setComponents(nodes[0]!.unitId, [{ componentUnitId: nodes[1]!.unitId, quantity: 1 }]),
        ),
      ).toBe("inventory.component_too_deep");
      // Refused whole: the root kept no components at all.
      expect(await resolveComponents(nodes[0]!.unitId)).toEqual([]);
    });

    it("refuses a component quantity of none", async () => {
      const set = await unitWith("set", 0);
      const part = await unitWith("part", 1);
      // A field-level refusal, so the key is on `details.fields` rather than on
      // the error itself — the shape every other validation in this codebase has.
      await expect(
        setComponents(set.unitId, [{ componentUnitId: part.unitId, quantity: 0 }]),
      ).rejects.toMatchObject({
        statusCode: 422,
        details: { fields: { quantity: "inventory.component_quantity_positive" } },
      });
    });
  });

  it("writes a movement per component, in one transaction (AC2)", async () => {
    const set = await unitWith("boxed", 0);
    const a = await unitWith("a", 10);
    const b = await unitWith("b", 10);
    await setComponents(set.unitId, [
      { componentUnitId: a.unitId, quantity: 2 },
      { componentUnitId: b.unitId, quantity: 3 },
    ]);

    const beforeA = await ledgerBalanceOf(a.unitId);
    const beforeB = await ledgerBalanceOf(b.unitId);

    await prisma.$transaction((tx) =>
      recordCompositeSale(tx, set.unitId, 2, { reasonKey: "sale" }),
    );

    // Two sets: 2×2 of A and 2×3 of B.
    expect(await ledgerBalanceOf(a.unitId)).toBe(beforeA - 4);
    expect(await ledgerBalanceOf(b.unitId)).toBe(beforeB - 6);

    const movements = await prisma.stockMovement.findMany({
      where: { documentType: "composite", documentId: set.unitId },
    });
    expect(movements).toHaveLength(2);
    expect(movements.every((m) => m.kind === "sold_out")).toBe(true);
  });

  it("rolls the whole sale back if one component's movement fails", async () => {
    const set = await unitWith("fragile", 0);
    const a = await unitWith("a", 10);
    await setComponents(set.unitId, [{ componentUnitId: a.unitId, quantity: 1 }]);
    const before = await ledgerBalanceOf(a.unitId);

    await expect(
      prisma.$transaction(async (tx) => {
        await recordCompositeSale(tx, set.unitId, 1, { reasonKey: "sale" });
        throw new Error("checkout blew up after the components moved");
      }),
    ).rejects.toThrow(/blew up/);

    expect(await ledgerBalanceOf(a.unitId)).toBe(before);
  });

  describe("reserving a set reserves its parts (T38.5b)", () => {
    it("fails whole when one component is short, holding none (AC2)", async () => {
      const set = await unitWith("set", 0);
      const plenty = await unitWith("plenty", 10);
      const scarce = await unitWith("scarce", 1);
      await setComponents(set.unitId, [
        { componentUnitId: plenty.unitId, quantity: 1 },
        { componentUnitId: scarce.unitId, quantity: 5 },
      ]);

      const before = (await prisma.productUnit.findUniqueOrThrow({ where: { id: plenty.unitId } }))
        .quantity;

      await expect(
        prisma.$transaction(async (tx) => {
          const blocked = await holdComponents(tx, set.unitId, 1);
          if (blocked) throw new Error(`unavailable:${blocked}`);
        }),
      ).rejects.toThrow(/unavailable:/);

      // The plentiful component was decremented first and must have been rolled
      // back — a partial hold is the failure this is written to prevent.
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: plenty.unitId } })).quantity,
      ).toBe(before);
    });

    it("releases every component (AC3, AC4)", async () => {
      const set = await unitWith("set", 0);
      const a = await unitWith("a", 4);
      const b = await unitWith("b", 4);
      await setComponents(set.unitId, [
        { componentUnitId: a.unitId, quantity: 2 },
        { componentUnitId: b.unitId, quantity: 1 },
      ]);

      await prisma.$transaction((tx) => holdComponents(tx, set.unitId, 1));
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: a.unitId } })).quantity,
      ).toBe(2);

      // The expiry path is the same call — a hold that lapses gives back what a
      // hold that is cancelled gives back.
      await prisma.$transaction((tx) => releaseComponents(tx, set.unitId, 1));
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: a.unitId } })).quantity,
      ).toBe(4);
      expect(
        (await prisma.productUnit.findUniqueOrThrow({ where: { id: b.unitId } })).quantity,
      ).toBe(4);
    });

    it("takes components in a deterministic order (AC5)", async () => {
      const set = await unitWith("ordered", 0);
      const measure = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
      const organizationId = (
        await prisma.productUnit.findUniqueOrThrow({ where: { id: set.unitId } })
      ).organizationId;

      // Ids chosen so that SORT order and INSERTION order disagree. A cuid
      // sorts by creation time, so building these from `ensureImplicitUnit`
      // would make the two orders identical and the assertion vacuous — which
      // is exactly what this test looked like before it was broken on purpose
      // and passed anyway.
      const created = ["u-zzz", "u-aaa", "u-mmm"];
      for (const id of created) {
        await prisma.productUnit.create({
          data: {
            id,
            organizationId,
            translationGroupId: `grp-${id}`,
            unitOfMeasureId: measure.id,
            tracksQuantity: true,
            quantity: 5,
          },
        });
      }
      await setComponents(
        set.unitId,
        created.map((id) => ({ componentUnitId: id, quantity: 1 })),
      );

      // Sorted by id, NOT the order they were declared in — which is what turns
      // two overlapping sets from a deadlock into a queue.
      const resolved = await resolveComponents(set.unitId);
      expect(resolved.map((c) => c.componentUnitId)).toEqual(["u-aaa", "u-mmm", "u-zzz"]);
    });

    /**
     * Two carts, two connections, the interleaving FORCED rather than raced:
     * A takes the last part and holds its transaction open, B blocks on the row
     * lock, A commits, B then sees a balance that can no longer satisfy it.
     * Exactly one wins, every time, for a reason the test controls.
     */
    it("lets exactly one of two concurrent reservations win (AC1)", async () => {
      const set = await unitWith("contested", 0);
      const part = await unitWith("last-one", 1);
      await setComponents(set.unitId, [{ componentUnitId: part.unitId, quantity: 1 }]);

      const url = process.env.DATABASE_URL!;
      const clientA = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      const clientB = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

      try {
        let aBlocked: string | null = "not-run";
        let bBlocked: string | null = "not-run";

        let releaseA!: () => void;
        const aMayCommit = new Promise<void>((resolve) => (releaseA = resolve));
        let announceAHeld!: () => void;
        const aHasHeld = new Promise<void>((resolve) => (announceAHeld = resolve));
        const aTx = clientA.$transaction(async (tx) => {
          aBlocked = await holdComponents(tx, set.unitId, 1);
          announceAHeld();
          await aMayCommit;
        });

        // Wait for the FACT that A holds the row, not for a duration. The lock
        // exists the moment `holdComponents` returns, so this is the real
        // barrier; a sleep only guesses at it, and on a loaded runner the guess
        // is wrong — B takes the last part first and the test fails having
        // proved nothing about the contention it exists to test.
        await aHasHeld;
        const bTx = clientB.$transaction(async (tx) => {
          bBlocked = await holdComponents(tx, set.unitId, 1);
        });

        releaseA();
        await aTx;
        await bTx;

        expect(aBlocked).toBeNull(); // A got the last one
        expect(bBlocked).toBe(part.unitId); // B was refused, naming the part
        expect(
          (await prisma.productUnit.findUniqueOrThrow({ where: { id: part.unitId } })).quantity,
        ).toBe(0);
      } finally {
        await clientA.$disconnect();
        await clientB.$disconnect();
      }
    });
  });
});
