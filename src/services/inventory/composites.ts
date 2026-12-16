import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ConflictError, ValidationError } from "../../utils/app-error.js";
import { recordMovement } from "./ledger.js";

/**
 * Sets, and what they are made of (M38 T38.5a).
 *
 * ## A composite has no stock of its own
 *
 * Its availability is DERIVED: the minimum over `floor(component balance /
 * quantity needed)`. A set of two A and one B, with five A and one B on the
 * shelf, is one set — and it becomes unavailable the moment any part of it
 * does, with no flag for somebody to forget to set and no second figure to
 * reconcile against the ledger.
 *
 * That is why there is no `isComposite` column: a unit is a composite exactly
 * when it has components, which is a fact about rows rather than a claim
 * somebody made.
 *
 * ## The cycle guard runs at WRITE time
 *
 * A cycle found at READ time is an infinite loop inside a request. So a
 * definition that would close one is refused when it is written, and the depth
 * is capped at the same moment — a set of sets of sets is a modelling mistake
 * long before it is a performance problem, and refusing it early is kinder than
 * discovering it under load.
 */

/**
 * How deep a set may nest. Three is a deliberate, low number: a hamper
 * containing gift boxes containing pairs is already unusual, and every level
 * multiplies the reads a single availability question costs.
 */
export const MAX_COMPOSITE_DEPTH = 3;

export interface ComponentSpec {
  componentUnitId: string;
  quantity: number;
}

/** One line of a set's bill of materials, with the part's own balance. */
export interface ResolvedComponent {
  componentUnitId: string;
  /** How many of the part one set needs. */
  quantity: number;
  /** What the part currently has. */
  available: number;
  /** How many whole sets this part alone could supply. */
  sets: number;
}

/**
 * Replaces a set's bill of materials, refusing anything that would make its
 * availability unanswerable.
 *
 * All-or-nothing, in one transaction: a half-written set is a set that lies
 * about what it contains.
 */
export async function setComponents(
  parentUnitId: string,
  components: readonly ComponentSpec[],
): Promise<void> {
  for (const component of components) {
    if (!Number.isSafeInteger(component.quantity) || component.quantity <= 0) {
      throw new ValidationError({ quantity: "inventory.component_quantity_positive" });
    }
    if (component.componentUnitId === parentUnitId) {
      throw new ConflictError({ messageKey: "inventory.component_cycle" });
    }
  }

  await prisma.$transaction(async (tx) => {
    // Written first, then validated inside the same transaction, so the walk
    // below sees exactly the graph that is about to exist. Validating the
    // proposed graph in memory instead would miss a cycle that a CONCURRENT
    // write is closing from the other side.
    await tx.unitComponent.deleteMany({ where: { parentUnitId } });
    for (const component of components) {
      await tx.unitComponent.create({
        data: {
          parentUnitId,
          componentUnitId: component.componentUnitId,
          quantity: component.quantity,
        },
      });
    }
    await assertAcyclicAndShallow(tx, parentUnitId);
  });
}

/**
 * Walks down from a unit, refusing a cycle or a graph deeper than the cap.
 *
 * Depth-first with the path carried along, so the error can say a cycle exists
 * rather than merely that something went wrong. Throwing rolls the caller's
 * transaction back, which is what makes the write all-or-nothing.
 */
async function assertAcyclicAndShallow(
  tx: Prisma.TransactionClient,
  rootUnitId: string,
): Promise<void> {
  const walk = async (unitId: string, path: readonly string[]): Promise<void> => {
    if (path.includes(unitId)) {
      throw new ConflictError({ messageKey: "inventory.component_cycle" });
    }
    if (path.length >= MAX_COMPOSITE_DEPTH) {
      throw new ConflictError({
        messageKey: "inventory.component_too_deep",
        params: { max: MAX_COMPOSITE_DEPTH },
      });
    }
    const children = await tx.unitComponent.findMany({
      where: { parentUnitId: unitId },
      select: { componentUnitId: true },
    });
    for (const child of children) {
      await walk(child.componentUnitId, [...path, unitId]);
    }
  };
  await walk(rootUnitId, []);
}

/** A set's bill of materials, with each part's balance. */
export async function resolveComponents(parentUnitId: string): Promise<ResolvedComponent[]> {
  const rows = await prisma.unitComponent.findMany({
    where: { parentUnitId },
    select: {
      componentUnitId: true,
      quantity: true,
      componentUnit: { select: { quantity: true } },
    },
    orderBy: { componentUnitId: "asc" },
  });
  return rows.map((row) => ({
    componentUnitId: row.componentUnitId,
    quantity: row.quantity,
    available: row.componentUnit.quantity,
    sets: Math.floor(row.componentUnit.quantity / row.quantity),
  }));
}

/**
 * How many whole sets could be made right now.
 *
 * `null` means the unit is not a composite at all — deliberately distinct from
 * `0`, which means it IS one and none can currently be made. Collapsing the two
 * would make "this product has no bill of materials" and "this set is sold out"
 * the same answer.
 */
export async function derivedAvailability(parentUnitId: string): Promise<number | null> {
  const components = await resolveComponents(parentUnitId);
  if (components.length === 0) return null;
  return Math.min(...components.map((component) => component.sets));
}

/**
 * Writes the movements a sale of `count` sets implies — one per component, in
 * the caller's transaction.
 *
 * Components are taken in a deterministic (sorted) order for the reason
 * T38.5b's reservations are: two sets sharing a part must queue behind one
 * another rather than each holding what the other needs next.
 */
export async function recordCompositeSale(
  tx: Prisma.TransactionClient,
  parentUnitId: string,
  count: number,
  movement: { reasonKey: string; actorId?: string | null; documentId?: string | null },
): Promise<number> {
  const rows = await tx.unitComponent.findMany({
    where: { parentUnitId },
    select: { componentUnitId: true, quantity: true },
    orderBy: { componentUnitId: "asc" },
  });

  for (const row of rows) {
    await recordMovement(tx, {
      productUnitId: row.componentUnitId,
      quantity: -(row.quantity * count),
      kind: "sold_out",
      reasonKey: movement.reasonKey,
      actorId: movement.actorId ?? null,
      documentType: "composite",
      documentId: movement.documentId ?? parentUnitId,
      note: `Consumed as part of a set (${count} × ${row.quantity}).`,
    });
  }
  return rows.length;
}

/**
 * Reserving a set means reserving its PARTS (M38 T38.5b).
 *
 * All-or-nothing, in one transaction, taking the parts in a deterministic
 * (sorted) order. The ordering is the half people leave out: two sets that
 * share a part, reserved concurrently in different orders, each hold what the
 * other needs next and the pair deadlocks. Sorted, they queue.
 *
 * Returns the component that could not be held, or `null` when every one was.
 * A partial hold is never left behind: the caller's transaction rolls back.
 */
export async function holdComponents(
  tx: Prisma.TransactionClient,
  parentUnitId: string,
  count = 1,
): Promise<string | null> {
  const rows = await tx.unitComponent.findMany({
    where: { parentUnitId },
    select: { componentUnitId: true, quantity: true },
    // The fixed order that turns a deadlock into a queue.
    orderBy: { componentUnitId: "asc" },
  });

  for (const row of rows) {
    const needed = row.quantity * count;
    // A guarded conditional update, exactly as a single unit's reserve is: the
    // decision is part of the write, so two callers cannot both pass it.
    const affected = await tx.$executeRaw`
      UPDATE "product_units"
         SET "quantity" = "quantity" - ${needed}
       WHERE "id" = ${row.componentUnitId}
         AND "quantity" >= ${needed}
         AND ("stop_sell_threshold" IS NULL OR "quantity" - ${needed} >= "stop_sell_threshold")`;
    if (affected === 0) return row.componentUnitId;
  }
  return null;
}

/**
 * Gives a set's parts back — the release and the expiry path (AC3, AC4).
 *
 * Same fixed order, for the same reason. Unconditional: a release must always
 * succeed, or an expiring hold would strand stock nobody can recover.
 */
export async function releaseComponents(
  tx: Prisma.TransactionClient,
  parentUnitId: string,
  count = 1,
): Promise<void> {
  const rows = await tx.unitComponent.findMany({
    where: { parentUnitId },
    select: { componentUnitId: true, quantity: true },
    orderBy: { componentUnitId: "asc" },
  });
  for (const row of rows) {
    await tx.$executeRaw`
      UPDATE "product_units"
         SET "quantity" = "quantity" + ${row.quantity * count}
       WHERE "id" = ${row.componentUnitId}`;
  }
}
