import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ensureImplicitUnit, projectToSisters } from "../catalog/product-unit.repository.js";
import { recordMovement } from "../../services/inventory/ledger.js";
import { NotFoundError } from "../../utils/app-error.js";
import { reportsChangedForUnit } from "../../services/reports/invalidation.js";

/**
 * The availability state machine, now stated about the UNIT (M38 T38.1d).
 *
 * Every transition is a **guarded conditional update**, so two concurrent
 * reserves cannot both win: the second sees a row that is no longer `in_stock`
 * and affects 0 rows. That was true before M38 and is still the mechanism —
 * what changed is which row is guarded.
 *
 * ## Which column is the truth, and which is the copy
 *
 * `product_units.availability` is authoritative: it is what every guard tests
 * and what decides whether a hold may be taken. `entries.data->>'availability'`
 * is a PROJECTION, written in the same transaction, and it exists because the
 * public payload serialises an entry's `data` wholesale — a storefront reads
 * the entry, and this milestone's whole promise is that what it reads does not
 * change. `test/integration/one-of-one-golden-master.test.ts` is what holds
 * that promise to its word.
 *
 * The direction is the reverse of T38.1b's, deliberately: while the entry was
 * still the guard, the unit was the copy. Now that the unit decides, the entry
 * is. Nothing was ever authoritative in two places at once.
 *
 * ## At most one active hold, and when that stops being true
 *
 * `reservations_one_active_per_unit` is a partial unique index — the real
 * guarantee, of which the guarded update is the polite half. It applies only to
 * `exclusive` holds, because a quantity-bearing unit may legitimately be held
 * by several carts at once (AC3). A hold snapshots its own exclusivity for the
 * same reason it snapshots its own `expiresAt`: an index cannot join.
 *
 * The three single-piece transitions take an optional transaction client (M29
 * T29.13): the order workflow runs them inside the same transaction as the
 * state change, so "the effect failed" and "the order moved" can never both be
 * true. Called without one they open their own, exactly as before.
 */

/** Run `body` in the caller's transaction, or in one of our own. */
function inTransaction<T>(
  client: Prisma.TransactionClient | undefined,
  body: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return client ? body(client) : prisma.$transaction(body);
}

/**
 * Moves a unit from one availability to another, guarded.
 *
 * Returns true when THIS call made the change. The entry's projection is
 * rewritten only then, and only inside the same transaction — a projection
 * written outside the transaction that moved the state is wrong exactly when it
 * matters.
 *
 * The soft-delete check stays on the ENTRY, where it has always been: a deleted
 * product's units are not sellable, and the unit deliberately does not carry a
 * `deleted_at` of its own to disagree about it.
 */
async function moveUnitAvailability(
  tx: Prisma.TransactionClient,
  unitId: string,
  from: readonly string[],
  to: string,
  opts: { requireLiveEntry?: boolean } = {},
): Promise<boolean> {
  const unit = await tx.productUnit.findUnique({
    where: { id: unitId },
    select: { translationGroupId: true },
  });
  if (!unit) return false;

  if (opts.requireLiveEntry !== false) {
    // The unit has no `deleted_at` of its own and no FK to a row (D38.5), so
    // "is this product still live" is a question about its GROUP: a piece is
    // sellable while any sister of it is. Deleting only the Persian
    // translation must not take the product off sale.
    const live = await tx.entry.count({
      where: { translationGroupId: unit.translationGroupId, deletedAt: null },
    });
    if (live === 0) return false;
  }

  // Raw, because the stop-sell rule compares two COLUMNS — `quantity` against
  // `stop_sell_threshold` — which Prisma's `where` cannot express, and because
  // the whole point is that it is part of the guarded write rather than a check
  // before it. A read-then-decide would let two concurrent customers both pass
  // it and both take the last piece: the BUG-WALLET-02 shape.
  //
  // The threshold applies only when stock is LEAVING. Putting something back
  // must never be refused for being below a selling threshold, or a cancelled
  // order could not be restocked.
  //
  // A retired unit (M79 D79.5) is refused the same way, and only on the way
  // out: what was held or sold before it was retired can still come back.
  const leaving = to === "reserved" || to === "sold";
  const count = await tx.$executeRaw`
    UPDATE "product_units"
       SET "availability" = ${to}
     WHERE "id" = ${unitId}
       AND "availability" = ANY(${[...from]}::text[])
       AND (${!leaving} OR "retired_at" IS NULL)
       AND (${!leaving} OR "stop_sell_threshold" IS NULL OR "quantity" > "stop_sell_threshold")`;
  if (count === 0) return false;

  await projectToSisters(tx, unit.translationGroupId);
  return true;
}

/* -------------------------------------------------------------------------- */
/*  A counted unit (#8: F-092)                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A counted unit (`tracksQuantity`) is not one piece. Its holds are not
 * exclusive, each carries a quantity, and what may still be held or sold is
 * its count less what is already held:
 *
 *     free = quantity − Σ quantity of its ACTIVE holds
 *
 * The test spans two tables, so one guarded UPDATE cannot decide it the way it
 * decides a one-of-one piece. Every transition of a counted unit takes the
 * unit's row with `FOR UPDATE` first: two carts after the last three of five
 * queue on the row, and the second one sees what the first took.
 *
 * Its `availability` then follows from the numbers ({@link settleCountedUnit}):
 * `sold` when nothing is left, `reserved` when all that is left is held, and
 * `in_stock` otherwise. Before this a counted unit was moved like a single
 * piece: one cart's hold took the whole unit off sale, and one sale sold it
 * out, whatever its count said.
 */
interface CountedUnit {
  id: string;
  translationGroupId: string;
  quantity: number;
  availability: string;
  retiredAt: Date | null;
  stopSellThreshold: number | null;
}

/** The unit's row, locked for the rest of the caller's transaction. */
async function lockCountedUnit(tx: Prisma.TransactionClient, unitId: string): Promise<CountedUnit> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      translation_group_id: string;
      quantity: number;
      availability: string;
      retired_at: Date | null;
      stop_sell_threshold: number | null;
    }[]
  >`SELECT "id", "translation_group_id", "quantity", "availability", "retired_at", "stop_sell_threshold"
      FROM "product_units" WHERE "id" = ${unitId} FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  return {
    id: row.id,
    translationGroupId: row.translation_group_id,
    quantity: row.quantity,
    availability: row.availability,
    retiredAt: row.retired_at,
    stopSellThreshold: row.stop_sell_threshold,
  };
}

/** What a counted unit's ACTIVE holds keep, other than the ones named. */
async function heldOf(
  tx: Prisma.TransactionClient,
  unitId: string,
  except: readonly string[] = [],
): Promise<number> {
  const { _sum } = await tx.reservation.aggregate({
    where: {
      productUnitId: unitId,
      status: "ACTIVE",
      ...(except.length > 0 ? { id: { notIn: [...except] } } : {}),
    },
    _sum: { quantity: true },
  });
  return _sum.quantity ?? 0;
}

/**
 * Whether `wanted` more may leave a counted unit: it is not retired, its
 * product is still live, and what is left free after it stays above the
 * stop-sell threshold, the same rule {@link moveUnitAvailability} applies to a
 * single piece.
 */
async function countedAllows(
  tx: Prisma.TransactionClient,
  unit: CountedUnit,
  wanted: number,
  heldByOthers: number,
): Promise<boolean> {
  if (unit.retiredAt !== null) return false;
  const live = await tx.entry.count({
    where: { translationGroupId: unit.translationGroupId, deletedAt: null },
  });
  if (live === 0) return false;
  const left = unit.quantity - heldByOthers - wanted;
  return left >= (unit.stopSellThreshold ?? 0);
}

/**
 * Sets a counted unit's availability from its numbers, and the entry's copy of
 * it. Call it in the transaction that changed the count or the holds, with the
 * unit's row already locked.
 */
async function settleCountedUnit(tx: Prisma.TransactionClient, unitId: string): Promise<void> {
  const unit = await tx.productUnit.findUniqueOrThrow({
    where: { id: unitId },
    select: { quantity: true, availability: true, translationGroupId: true },
  });
  const held = await heldOf(tx, unitId);
  const next = unit.quantity <= 0 ? "sold" : unit.quantity - held <= 0 ? "reserved" : "in_stock";
  if (next !== unit.availability) {
    await tx.productUnit.update({ where: { id: unitId }, data: { availability: next } });
  }
  await projectToSisters(tx, unit.translationGroupId);
}

/**
 * A counted unit's availability, worked out again after its count moved by a
 * delivery, an adjustment or a stocktake (#8: F-092): the same rule the holds
 * and sales use, so a fully held unit that receives goods is offered again.
 */
export async function settleCountedAvailability(
  tx: Prisma.TransactionClient,
  unitId: string,
): Promise<void> {
  await lockCountedUnit(tx, unitId);
  await settleCountedUnit(tx, unitId);
}

/**
 * Holds `quantity` of a counted unit, locked and counted. Returns the hold, or
 * null when that many are not free.
 */
async function holdCounted(
  tx: Prisma.TransactionClient,
  unitId: string,
  quantity: number,
  hold: {
    productEntryId: string;
    cartId?: string | null;
    orderId?: string | null;
    expiresAt: Date;
  },
): Promise<{ id: string; expiresAt: Date } | null> {
  const unit = await lockCountedUnit(tx, unitId);
  if (!(await countedAllows(tx, unit, quantity, await heldOf(tx, unitId)))) return null;
  const created = await tx.reservation.create({
    data: {
      productEntryId: hold.productEntryId,
      productUnitId: unitId,
      exclusive: false,
      quantity,
      cartId: hold.cartId ?? null,
      orderId: hold.orderId ?? null,
      expiresAt: hold.expiresAt,
    },
    select: { id: true, expiresAt: true },
  });
  await settleCountedUnit(tx, unitId);
  return created;
}

/**
 * How many of a unit one cart may ask for (#246): `null` when the unit is not
 * counted, because a single piece is one or nothing.
 *
 * A read, not a hold. It counts what OTHER baskets and orders keep, so a cart
 * that already holds some of the unit is not refused its own; the stop-sell
 * threshold stays off the shelf as it does for a hold. Checkout takes the hold
 * under the unit's lock, so a race this read loses is refused there, not sold.
 */
export async function countedRoomForCart(unitId: string, cartId: string): Promise<number | null> {
  const unit = await prisma.productUnit.findUnique({
    where: { id: unitId },
    select: { tracksQuantity: true, quantity: true, stopSellThreshold: true, retiredAt: true },
  });
  if (!unit || !unit.tracksQuantity) return null;
  if (unit.retiredAt !== null) return 0;
  const { _sum } = await prisma.reservation.aggregate({
    where: {
      productUnitId: unitId,
      status: "ACTIVE",
      OR: [{ cartId: null }, { cartId: { not: cartId } }],
    },
    _sum: { quantity: true },
  });
  return Math.max(0, unit.quantity - (_sum.quantity ?? 0) - (unit.stopSellThreshold ?? 0));
}

/**
 * Takes a counted unit's lock before its holds are touched, so a release and a
 * sale of the same unit take their locks in the same order (#8: F-092). A
 * one-of-one piece is guarded by its own conditional update and needs none.
 */
async function lockIfCounted(
  tx: Prisma.TransactionClient,
  unitIds: readonly string[],
): Promise<void> {
  const counted = await tx.productUnit.findMany({
    where: { id: { in: [...new Set(unitIds)] }, tracksQuantity: true },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  for (const unit of counted) await lockCountedUnit(tx, unit.id);
}

/**
 * What follows a hold on a unit ending: a counted unit's availability is
 * worked out again, and a one-of-one piece goes back on the shelf once nothing
 * holds it.
 */
async function afterHoldsEnded(tx: Prisma.TransactionClient, unitId: string): Promise<void> {
  const unit = await tx.productUnit.findUnique({
    where: { id: unitId },
    select: { tracksQuantity: true },
  });
  if (!unit) return;
  if (unit.tracksQuantity) {
    await lockCountedUnit(tx, unitId);
    await settleCountedUnit(tx, unitId);
    return;
  }
  if (await unitStillHeld(tx, unitId)) return;
  // A release must still reach a piece whose product has since been
  // soft-deleted: the hold is going either way.
  await moveUnitAvailability(tx, unitId, ["reserved"], "in_stock", { requireLiveEntry: false });
}

/**
 * Puts a sold-out unit back on the shelf after goods came back to it, in the
 * caller's transaction (#8: F-095). The movement that brought them back is the
 * caller's; this is the availability that has to follow it, or a returned
 * piece sits in stock that nobody can buy. A unit that is not `sold` is left
 * as it is.
 */
export async function returnUnitToShelf(
  tx: Prisma.TransactionClient,
  unitId: string,
): Promise<boolean> {
  const unit = await tx.productUnit.findUnique({
    where: { id: unitId },
    select: { tracksQuantity: true },
  });
  if (unit?.tracksQuantity) {
    // A counted unit's availability follows its count (#8: F-092).
    await lockCountedUnit(tx, unitId);
    await settleCountedUnit(tx, unitId);
    return true;
  }
  return moveUnitAvailability(tx, unitId, ["sold"], "in_stock", { requireLiveEntry: false });
}

/**
 * What is held, sold or put back: a product, and the unit of it when the caller
 * knows which (M79 T79.5).
 *
 * A product without variants has one unit, and a bare product id means it, as
 * it always did. A product sold by variant has several, and "the product" is
 * then not something that can be held: holding size M must not hold size L. So
 * every caller that has a line or a hold in its hand passes that row's unit,
 * and only a caller with nothing but a product id leaves it out.
 */
export interface Piece {
  productEntryId: string;
  productUnitId?: string | null;
  /**
   * How many of it (#8: F-092): the line's quantity. A counted unit is held
   * and sold by it; a one-of-one piece is always one. Absent means one.
   */
  quantity?: number;
}
export type PieceRef = string | Piece;

const pieceOf = (ref: PieceRef): Piece => (typeof ref === "string" ? { productEntryId: ref } : ref);

/** How many of a piece a call holds, sells or gives back: at least one. */
const countOf = (piece: Piece): number => Math.max(1, Math.trunc(piece.quantity ?? 1));

/** One key per thing that can be held: the unit where one is named, else the product. */
const pieceKey = (piece: Piece): string =>
  piece.productUnitId ? `${piece.productEntryId}:${piece.productUnitId}` : piece.productEntryId;

/** Narrows a reservation query to the piece: its unit where one is named. */
const holdsOf = (piece: Piece) => ({
  productEntryId: piece.productEntryId,
  ...(piece.productUnitId ? { productUnitId: piece.productUnitId } : {}),
});

/**
 * The unit a call acts on: the one it names, or the product's own.
 *
 * A named unit is checked against the product it is named with. The two arrive
 * together from a row that was written together, so a mismatch is a caller
 * bug, and acting on another product's stock is not the way to find it out.
 */
async function unitOf(
  tx: Prisma.TransactionClient,
  ref: PieceRef,
): Promise<{ id: string; exclusive: boolean }> {
  const piece = pieceOf(ref);
  if (!piece.productUnitId) {
    const unit = await ensureImplicitUnit(piece.productEntryId, tx);
    const row = await tx.productUnit.findUniqueOrThrow({
      where: { id: unit.id },
      select: { tracksQuantity: true },
    });
    return { id: unit.id, exclusive: !row.tracksQuantity };
  }
  const [unit, entry] = await Promise.all([
    tx.productUnit.findUnique({
      where: { id: piece.productUnitId },
      select: { id: true, tracksQuantity: true, translationGroupId: true },
    }),
    tx.entry.findUnique({
      where: { id: piece.productEntryId },
      select: { translationGroupId: true },
    }),
  ]);
  if (!unit || !entry || unit.translationGroupId !== entry.translationGroupId) {
    throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  }
  return { id: unit.id, exclusive: !unit.tracksQuantity };
}

/**
 * Places a 48h-style hold: flips `in_stock → reserved` (guarded) and creates an
 * ACTIVE reservation, in one transaction. Returns the reservation, or `null`
 * when the piece wasn't `in_stock` (already reserved/sold or missing).
 */
export function reserveProduct(
  ref: PieceRef,
  cartId: string | null,
  expiresAt: Date,
): Promise<{ id: string; expiresAt: Date } | null> {
  const { productEntryId } = pieceOf(ref);
  return prisma.$transaction(async (tx) => {
    const unit = await unitOf(tx, ref);
    if (!unit.exclusive) {
      return holdCounted(tx, unit.id, countOf(pieceOf(ref)), { productEntryId, cartId, expiresAt });
    }
    if (!(await moveUnitAvailability(tx, unit.id, ["in_stock"], "reserved"))) return null;
    return tx.reservation.create({
      data: {
        productEntryId,
        productUnitId: unit.id,
        exclusive: unit.exclusive,
        cartId,
        expiresAt,
      },
      select: { id: true, expiresAt: true },
    });
  });
}

/**
 * Releases the active hold(s) on a product: flips `reserved → in_stock`
 * (guarded) and marks the reservation RELEASED. Idempotent — releasing an
 * already-released/in-stock piece is a no-op. Returns true if a hold was
 * released.
 */
export function releaseProduct(ref: PieceRef, client?: Prisma.TransactionClient): Promise<boolean> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    const unit = await unitOf(tx, piece);
    await lockIfCounted(tx, [unit.id]);
    const { count } = await tx.reservation.updateMany({
      where: { ...holdsOf(piece), status: "ACTIVE" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    // A release must still reach a piece whose product has since been
    // soft-deleted: the hold is going either way, and leaving the unit
    // `reserved` for ever would be the worse of the two wrongs.
    await afterHoldsEnded(tx, unit.id);
    // A released hold is what the unmet-demand report counts, and it writes no
    // stock movement — so the invalidation the ledger does for every other
    // stock change does not reach this path (M43 T43.1c AC4).
    if (count > 0) await reportsChangedForUnit(tx, unit.id);
    return count > 0;
  });
}

/**
 * Ends the holds ONE cart has on a piece (F-128), and leaves everybody else's:
 * a hold that already moved to an order is no longer the cart's. Without a
 * unit, every variant the cart holds of the product. Returns how many ended.
 */
export function releaseCartHolds(
  cartId: string,
  productEntryId: string,
  productUnitId?: string | null,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return inTransaction(client, async (tx) => {
    const where = {
      cartId,
      productEntryId,
      status: "ACTIVE" as const,
      ...(productUnitId ? { productUnitId } : {}),
    };
    const holds = await tx.reservation.findMany({
      where,
      select: { productUnitId: true },
      orderBy: { productUnitId: "asc" },
    });
    const unitIds = [...new Set(holds.map((hold) => hold.productUnitId))];
    if (unitIds.length === 0) return 0;
    await lockIfCounted(tx, unitIds);
    const { count } = await tx.reservation.updateMany({
      where,
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    for (const unitId of unitIds) {
      await afterHoldsEnded(tx, unitId);
      if (count > 0) await reportsChangedForUnit(tx, unitId);
    }
    return count;
  });
}

/**
 * Terminal sale transition: flips `in_stock|reserved → sold` (guarded) and marks
 * the active hold CONSUMED. Returns false if the piece was already sold/gone.
 */
export function markProductSold(
  ref: PieceRef,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    const unit = await unitOf(tx, piece);
    if (!(await moveUnitAvailability(tx, unit.id, ["in_stock", "reserved"], "sold"))) return false;

    // If the unit is serial-tracked, a SPECIFIC piece is what was sold — the
    // one already held if there is one, else the oldest available (M38 T38.2b).
    // Oldest-first is deliberate: a shop that acquired two of something sells
    // the one it has been carrying longest.
    const held = await tx.reservation.findFirst({
      where: { productUnitId: unit.id, status: "ACTIVE", inventoryItemId: { not: null } },
      select: { inventoryItemId: true },
    });
    const item =
      held?.inventoryItemId ??
      (
        await tx.inventoryItem.findFirst({
          where: { productUnitId: unit.id, state: "AVAILABLE" },
          orderBy: [{ acquiredAt: "asc" }, { createdAt: "asc" }],
          select: { id: true },
        })
      )?.id ??
      null;
    if (item) {
      await tx.inventoryItem.update({ where: { id: item }, data: { state: "SOLD" } });
    }

    // The goods have left. One movement, in the same transaction as the state
    // change, so "the sale happened" and "the ledger says so" cannot come apart.
    await recordMovement(tx, {
      productUnitId: unit.id,
      inventoryItemId: item,
      quantity: -1,
      kind: "sold_out",
      reasonKey: "sale",
      documentType: "reservation",
    });
    await tx.reservation.updateMany({
      where: { ...holdsOf(piece), status: "ACTIVE" },
      data: { status: "CONSUMED", releasedAt: new Date() },
    });
    return true;
  });
}

/**
 * Returns a *sold* piece to stock — used when a paid, pre-dispatch order is
 * cancelled. Flips `sold → in_stock` (guarded so a shipped/gone piece is never
 * silently resurrected) and marks any consumed hold RELEASED. Returns false if
 * the piece wasn't `sold` (already restocked, shipped, or removed).
 */
export function restockSoldProduct(
  ref: PieceRef,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    const unit = await unitOf(tx, piece);
    if (!unit.exclusive) {
      // A counted unit's sale from before sales were recorded: the line's
      // count comes back, and its availability follows (#8: F-092). Such a
      // sale left the unit `sold`, as it always did; one that is not was
      // never sold or is already back, and is left alone, as before.
      const locked = await lockCountedUnit(tx, unit.id);
      if (locked.availability !== "sold") return false;
      await recordMovement(tx, {
        productUnitId: unit.id,
        // One: what such a sale took, whatever the line said.
        quantity: 1,
        kind: "returned_in",
        reasonKey: "sale_cancelled",
        documentType: "reservation",
      });
      await settleCountedUnit(tx, unit.id);
      return true;
    }
    if (!(await moveUnitAvailability(tx, unit.id, ["sold"], "in_stock"))) return false;

    // The piece that went is the piece that comes back (M38 T38.2b AC5): the
    // most recently sold one, which is the sale being undone.
    const sold = await tx.inventoryItem.findFirst({
      where: { productUnitId: unit.id, state: "SOLD" },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    if (sold) {
      await tx.inventoryItem.update({ where: { id: sold.id }, data: { state: "AVAILABLE" } });
    }

    // The goods came back. A compensating entry, not an edit of the sale.
    await recordMovement(tx, {
      productUnitId: unit.id,
      inventoryItemId: sold?.id ?? null,
      quantity: 1,
      kind: "returned_in",
      reasonKey: "sale_cancelled",
      documentType: "reservation",
    });
    await tx.reservation.updateMany({
      where: { ...holdsOf(piece), status: "CONSUMED" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    return true;
  });
}

/**
 * Releases every hold whose `expiresAt` has passed (the worker's job). Each is
 * released in its own transaction so one failure doesn't block the rest.
 * Idempotent: a second run finds nothing ACTIVE. Returns how many were released.
 */
export async function releaseExpiredReservations(now: Date = new Date()): Promise<number> {
  const expired = await prisma.reservation.findMany({
    // A hold under an order ends with the order, never on its own clock
    // (F-091): a draft's expiry and an unpaid order's cancellation release it,
    // and until then the order is still somebody's and so is the piece.
    where: { status: "ACTIVE", expiresAt: { lte: now }, orderId: null },
    select: { id: true },
  });
  let released = 0;
  // By the hold's own id (F-090): releasing by piece freed whichever hold the
  // piece carried, which by then could be somebody else's.
  for (const r of expired) {
    if (await releaseHoldById(r.id)) released++;
  }
  return released;
}

/** Internal rollback signal: a piece wasn't available mid-transaction. */
class UnavailablePiece extends Error {
  constructor(public readonly productId: string) {
    super("piece unavailable");
  }
}

/**
 * Reserves every product in one transaction — **all or nothing**. If any piece
 * isn't `in_stock` the whole transaction rolls back and its id is returned;
 * `null` means every piece is held by this cart.
 *
 * A piece this cart ALREADY holds is kept as it is, not refused and not
 * extended (#1137). It used to be refused: the unit was `reserved`, so the move
 * from `in_stock` failed, and a buyer who pressed Reserve twice — or whose
 * first request was retried — was told their own pieces were "no longer
 * available to reserve". Kept rather than extended, because extending a hold is
 * an operator's action (`POST /admin/reservations/{id}/extend`), and a Reserve
 * button pressed every two days would otherwise hold a one-of-one piece for
 * ever. `holdCartForCheckout` below has kept an own hold since it was written;
 * this is the same rule at the other door.
 *
 * "Holds" is the same test there too: an `ACTIVE` row. A hold past its end
 * that the release job has not reached yet still holds the unit, and the job,
 * not a second press, is what ends it.
 *
 * The pieces are taken in a deterministic (sorted) order, so two carts holding
 * overlapping pieces queue behind one another rather than each holding what the
 * other needs next. It costs nothing here and is the same rule T38.5b needs for
 * composite components.
 */
export async function reserveManyAtomic(
  refs: readonly PieceRef[],
  cartId: string,
  expiresAt: Date,
): Promise<string | null> {
  const pieces = refs.map(pieceOf);
  // What this cart already holds, in ONE read rather than one per piece: the
  // repeat is the common case (a retry, a double click), and one read per line
  // put five round trips in front of every repeat of a five-piece basket. A
  // basket that holds everything needs no transaction at all.
  const own = await prisma.reservation.findMany({
    where: {
      productEntryId: { in: pieces.map((piece) => piece.productEntryId) },
      status: "ACTIVE",
      cartId,
    },
    select: { productEntryId: true, productUnitId: true },
  });
  // A hold is on a unit. A piece that names one is held when that unit is; one
  // that names none is held when the product is, as it was before variants.
  const held = new Set(own.flatMap((r) => [r.productEntryId, pieceKey(r)]));
  const toHold = pieces
    .filter((piece) => !held.has(pieceKey(piece)))
    .sort((a, b) => pieceKey(a).localeCompare(pieceKey(b)));
  if (toHold.length === 0) return null;
  try {
    await prisma.$transaction(async (tx) => {
      const ownHold = (piece: Piece) =>
        tx.reservation.findFirst({
          where: { ...holdsOf(piece), status: "ACTIVE", cartId },
          select: { id: true },
        });
      for (const piece of toHold) {
        const id = piece.productEntryId;
        const unit = await unitOf(tx, piece);
        if (!unit.exclusive) {
          const hold = { productEntryId: id, cartId, expiresAt };
          if (!(await holdCounted(tx, unit.id, countOf(piece), hold)))
            throw new UnavailablePiece(id);
          continue;
        }
        if (!(await moveUnitAvailability(tx, unit.id, ["in_stock"], "reserved"))) {
          // Lost to a concurrent request. If that request was this cart's own
          // (a double click), the hold it committed is ours: a fresh statement
          // sees it, and the piece is held rather than refused.
          if (await ownHold(piece)) continue;
          throw new UnavailablePiece(id);
        }
        await tx.reservation.create({
          data: {
            productEntryId: id,
            productUnitId: unit.id,
            exclusive: unit.exclusive,
            cartId,
            expiresAt,
          },
        });
      }
    });
    return null;
  } catch (error) {
    if (error instanceof UnavailablePiece) return error.productId;
    throw error;
  }
}

/**
 * Ensures every cart piece is held for checkout, **all or nothing**. A piece
 * already ACTIVE-held by this cart is kept; an `in_stock` piece is reserved when
 * `autoReserve` is on; a piece held by another cart, sold, or (with autoReserve
 * off) not yet held makes the whole transaction roll back with that piece's id.
 * `null` means every piece is held.
 */
export async function holdCartForCheckout(
  refs: readonly PieceRef[],
  cartId: string,
  expiresAt: Date,
  autoReserve: boolean,
): Promise<string | null> {
  const pieces = refs.map(pieceOf).sort((a, b) => pieceKey(a).localeCompare(pieceKey(b)));
  try {
    await prisma.$transaction(async (tx) => {
      for (const piece of pieces) {
        const id = piece.productEntryId;
        // Any cart's hold on the piece, which is the question: is it someone
        // else's. Addressed by the product, and by its unit where one is named.
        const unit = await unitOf(tx, piece);
        // A counted unit is held by several carts at once (#8: F-092): another
        // cart's hold is not a refusal, only too few left free is.
        const active = await tx.reservation.findFirst({
          where: {
            productEntryId: id,
            ...(piece.productUnitId ? { productUnitId: piece.productUnitId } : {}),
            status: "ACTIVE",
            ...(unit.exclusive ? {} : { cartId }),
          },
        });
        if (active) {
          if (active.cartId !== cartId) throw new UnavailablePiece(id); // held by someone else
          continue; // already ours
        }
        if (!autoReserve) throw new UnavailablePiece(id); // must be pre-reserved

        if (!unit.exclusive) {
          const hold = { productEntryId: id, cartId, expiresAt };
          if (!(await holdCounted(tx, unit.id, countOf(piece), hold)))
            throw new UnavailablePiece(id);
          continue;
        }
        if (!(await moveUnitAvailability(tx, unit.id, ["in_stock"], "reserved"))) {
          throw new UnavailablePiece(id); // not in_stock
        }
        await tx.reservation.create({
          data: {
            productEntryId: id,
            productUnitId: unit.id,
            exclusive: unit.exclusive,
            cartId,
            expiresAt,
          },
        });
      }
    });
    return null;
  } catch (error) {
    if (error instanceof UnavailablePiece) return error.productId;
    throw error;
  }
}

/**
 * Holds every piece for a DRAFT ORDER, all or nothing (M39 T39.1b).
 *
 * The cart twin above, with the hold bound to the order instead of to a cart —
 * same guarded update, same deterministic ordering, same rollback. A separate
 * function rather than a nullable `cartId` parameter on `reserveManyAtomic`
 * because the two callers mean different things by "who is holding this", and a
 * hold that belongs to nobody in particular is the bug T39.4c exists to avoid.
 */
export async function reserveManyForOrder(
  refs: readonly PieceRef[],
  orderId: string,
  expiresAt: Date,
  client?: Prisma.TransactionClient,
): Promise<string | null> {
  const pieces = refs.map(pieceOf).sort((a, b) => pieceKey(a).localeCompare(pieceKey(b)));
  try {
    await inTransaction(client, async (tx) => {
      for (const piece of pieces) {
        const id = piece.productEntryId;
        const unit = await unitOf(tx, piece);
        if (!unit.exclusive) {
          const hold = { productEntryId: id, orderId, expiresAt };
          if (!(await holdCounted(tx, unit.id, countOf(piece), hold)))
            throw new UnavailablePiece(id);
          continue;
        }
        if (!(await moveUnitAvailability(tx, unit.id, ["in_stock"], "reserved"))) {
          throw new UnavailablePiece(id);
        }
        await tx.reservation.create({
          data: {
            productEntryId: id,
            productUnitId: unit.id,
            exclusive: unit.exclusive,
            orderId,
            expiresAt,
          },
        });
      }
    });
    return null;
  } catch (error) {
    if (error instanceof UnavailablePiece) return error.productId;
    throw error;
  }
}

/**
 * Makes sure an order holds every piece named, in the caller's transaction
 * (#337): what it already holds is kept, what it lost is taken again where it
 * is free. Returns the first piece somebody else has, or `null` when the order
 * holds them all; on a refusal the caller rolls back.
 *
 * The holds are read under a lock, so a release that comes at the same moment
 * is either seen here (and the piece taken again, or refused) or waits.
 */
export async function ensureOrderHolds(
  refs: readonly PieceRef[],
  orderId: string,
  expiresAt: Date,
  tx: Prisma.TransactionClient,
): Promise<Piece | null> {
  const needs = new Map<string, { piece: Piece; exclusive: boolean; quantity: number }>();
  for (const piece of refs.map(pieceOf)) {
    const unit = await unitOf(tx, piece);
    const known = needs.get(unit.id);
    if (known) known.quantity += countOf(piece);
    else needs.set(unit.id, { piece, exclusive: unit.exclusive, quantity: countOf(piece) });
  }
  for (const [unitId, need] of [...needs].sort(([a], [b]) => a.localeCompare(b))) {
    // Every path that ends a counted unit's hold takes the unit's lock first.
    if (!need.exclusive) await lockCountedUnit(tx, unitId);
    const held = await tx.$queryRaw<{ quantity: number }[]>`
      SELECT "quantity" FROM "reservations"
       WHERE "order_id" = ${orderId} AND "product_unit_id" = ${unitId} AND "status" = 'ACTIVE'
       ORDER BY "id" FOR UPDATE`;
    const missing = need.exclusive
      ? held.length > 0
        ? 0
        : 1
      : need.quantity - held.reduce((sum, hold) => sum + hold.quantity, 0);
    if (missing <= 0) continue;
    const lost = { ...need.piece, productUnitId: unitId, quantity: missing };
    if ((await reserveManyForOrder([lost], orderId, expiresAt, tx)) !== null) return need.piece;
  }
  return null;
}

/**
 * Releases every hold a draft order is keeping, and puts its pieces back on the
 * shelf. Idempotent — a second call finds nothing ACTIVE — which is what lets
 * the expiry job run twice and change nothing further (AC4).
 */
export async function releaseOrderReservations(
  orderId: string,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return inTransaction(client, async (tx) => {
    const held = await tx.reservation.findMany({
      where: { orderId, status: "ACTIVE" },
      select: { productEntryId: true, productUnitId: true },
    });
    if (held.length === 0) return 0;
    await lockIfCounted(
      tx,
      held.flatMap((hold) => (hold.productUnitId ? [hold.productUnitId] : [])),
    );
    await tx.reservation.updateMany({
      where: { orderId, status: "ACTIVE" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    for (const hold of held) {
      const unit = await unitOf(tx, hold);
      // Back on the shelf even for a soft-deleted product, for the same reason
      // `releaseProduct` does it: the hold is going either way.
      await afterHoldsEnded(tx, unit.id);
    }
    return held.length;
  });
}

/**
 * Releases the ONE hold a draft is keeping on a given piece, and puts that
 * piece back on the shelf — in the caller's transaction, so removing a line and
 * freeing what it held commit together (M39 T39.1c AC3).
 *
 * Deliberately scoped to `(orderId, productEntryId)` rather than to the product
 * alone: releasing by product would free a hold another cart or another draft
 * legitimately owns.
 */
export function releaseOrderReservationForProduct(
  orderId: string,
  ref: PieceRef,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    // A counted unit lets go of the line's quantity only, so another line of
    // the same unit on the draft keeps its own (#8: F-092).
    const counted = await unitOf(tx, piece);
    if (!counted.exclusive) {
      return (await returnCounted(tx, orderId, piece, counted.id)) !== "nothing";
    }
    const { count } = await tx.reservation.updateMany({
      where: { orderId, ...holdsOf(piece), status: "ACTIVE" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    if (count === 0) return false;
    const unit = await unitOf(tx, piece);
    await afterHoldsEnded(tx, unit.id);
    return true;
  });
}

/**
 * MOVES a hold from a cart to a draft order, in the caller's transaction
 * (M39 T39.4c).
 *
 * An UPDATE, and that is the entire point. The obvious implementation —
 * release, then reserve for the order — passes a naive test and is wrong: it
 * puts the unit back to `in_stock` for the length of a transaction, and the
 * partial unique index that guarantees one active hold per unit is satisfied by
 * a row that has been deleted. A concurrent buyer racing that window gets the
 * piece the operator was holding for somebody on the phone, which is precisely
 * what the operator was preventing.
 *
 * Updating in place never touches `product_units.availability`, so the piece is
 * `reserved` before, during and after. The guard is a conditional update on the
 * hold's own id AND status, so two operators converting the same hold cannot
 * both win.
 *
 * `heldSince` is deliberately NOT reset: the piece has been off the shelf since
 * the customer first asked, and the total-lifetime bound has to measure that
 * rather than restarting every time the hold changes hands.
 */
export async function transferHoldToOrder(
  holdId: string,
  orderId: string,
  client?: Prisma.TransactionClient,
  fromCartId?: string,
): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const { count } = await tx.reservation.updateMany({
      // `fromCartId` narrows the claim to a hold this CART is still holding
      // (#863). Without it the guard is only "is this hold still ACTIVE", which
      // two concurrent checkouts of one cart both satisfy — the hold stays
      // ACTIVE across the transfer, so the second would win it away from the
      // first order. With it, the second finds `cartId` already null and gets
      // nothing, which is what makes the storefront checkout a claim.
      //
      // 🔒 And never a hold an ORDER keeps (#337): it stays ACTIVE under its
      // draft or its unpaid order, so without this one draft took another's
      // piece, and two drafts converting one hold both won.
      where: {
        id: holdId,
        status: "ACTIVE",
        orderId: null,
        ...(fromCartId ? { cartId: fromCartId } : {}),
      },
      data: { orderId, cartId: null },
    });
    return count === 1;
  });
}

/**
 * Every ACTIVE hold a cart is keeping, with the piece each one holds.
 *
 * The `productEntryId` is not decoration (#1083). A checkout claims these holds,
 * and an EMPTY list claims nothing — so the caller has to be able to ask whether
 * every piece it needs is still here, which a list of bare ids cannot answer.
 */
export function listCartHolds(
  cartId: string,
): Promise<{ id: string; productEntryId: string; productUnitId: string }[]> {
  return prisma.reservation.findMany({
    where: { cartId, status: "ACTIVE" },
    select: { id: true, productEntryId: true, productUnitId: true },
  });
}

/** Every ACTIVE hold a draft order is keeping, for its read payload. */
export function listOrderReservations(orderId: string) {
  return prisma.reservation.findMany({
    where: { orderId, status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
  });
}

export function findActiveReservationForProduct(productEntryId: string) {
  return prisma.reservation.findFirst({
    where: { productEntryId, status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  });
}

/** Reassigns a cart's active holds to another cart (used on guest→user merge). */
export async function reassignActiveReservations(
  fromCartId: string,
  toCartId: string,
): Promise<number> {
  const { count } = await prisma.reservation.updateMany({
    where: { cartId: fromCartId, status: "ACTIVE" },
    data: { cartId: toCartId },
  });
  return count;
}

/* -------------------------------------------------------------------------- */
/*  An order's own holds (#8: F-090)                                           */
/* -------------------------------------------------------------------------- */

/**
 * Whether any ACTIVE hold is left on a unit. A counted unit may be held by
 * several carts at once, so letting one of them go must not put the unit back
 * on the shelf while the others still hold it.
 */
async function unitStillHeld(tx: Prisma.TransactionClient, unitId: string): Promise<boolean> {
  const left = await tx.reservation.count({ where: { productUnitId: unitId, status: "ACTIVE" } });
  return left > 0;
}

/**
 * Lets ONE hold go, by its id: the hold the caller has in its hand, never
 * whichever hold the piece happens to carry.
 *
 * Releasing by piece is what freed another buyer's hold when an expired one
 * was swept or an operator let one go (F-090). The guard is the hold's own id
 * and status, so a hold that was sold or released in between is left alone.
 */
export function releaseHoldById(
  holdId: string,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  return inTransaction(client, async (tx) => {
    const hold = await tx.reservation.findUnique({
      where: { id: holdId },
      select: { productUnitId: true },
    });
    if (!hold) return false;
    await lockIfCounted(tx, [hold.productUnitId]);
    const { count } = await tx.reservation.updateMany({
      where: { id: holdId, status: "ACTIVE" },
      data: { status: "RELEASED", releasedAt: new Date() },
    });
    if (count === 0) return false;
    await afterHoldsEnded(tx, hold.productUnitId);
    await reportsChangedForUnit(tx, hold.productUnitId);
    return true;
  });
}

/**
 * Sells one line's piece to ONE order (F-090).
 *
 * The order's own ACTIVE hold is consumed when it has one. Without one, only a
 * piece on the shelf may be sold: a one-of-one piece somebody else holds is
 * theirs, and taking it was how a late payment bought a piece that was gone.
 * A counted unit sells the line's quantity from its count ({@link sellCounted}).
 *
 * Every sale leaves a CONSUMED hold naming the order, also when it consumed
 * none, so the order can later give back what IT sold and nothing else.
 *
 * Returns false, writing nothing, when the piece cannot be sold to this order.
 */
export function sellPieceToOrder(
  orderId: string,
  ref: PieceRef,
  client?: Prisma.TransactionClient,
): Promise<boolean> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    const unit = await unitOf(tx, piece);
    if (!unit.exclusive) return sellCounted(tx, orderId, piece, unit.id);
    const own = await tx.reservation.findFirst({
      where: { orderId, productUnitId: unit.id, status: "ACTIVE" },
      select: { id: true, inventoryItemId: true },
      orderBy: { createdAt: "asc" },
    });
    if (own) {
      const { count } = await tx.reservation.updateMany({
        where: { id: own.id, status: "ACTIVE" },
        data: { status: "CONSUMED", releasedAt: new Date() },
      });
      if (count === 0) return false;
    }
    const from = own || !unit.exclusive ? ["in_stock", "reserved"] : ["in_stock"];
    if (!(await moveUnitAvailability(tx, unit.id, from, "sold"))) {
      // The hold consumed above is rolled back with the caller's transaction;
      // without one of our own, undo it here.
      if (own) {
        await tx.reservation.update({
          where: { id: own.id },
          data: { status: "ACTIVE", releasedAt: null },
        });
      }
      return false;
    }

    // The specific piece, for a serial-tracked unit: the one this order held,
    // else the oldest on the shelf (M38 T38.2b).
    const item =
      own?.inventoryItemId ??
      (
        await tx.inventoryItem.findFirst({
          where: { productUnitId: unit.id, state: "AVAILABLE" },
          orderBy: [{ acquiredAt: "asc" }, { createdAt: "asc" }],
          select: { id: true },
        })
      )?.id ??
      null;
    if (item) {
      await tx.inventoryItem.update({ where: { id: item }, data: { state: "SOLD" } });
      // And the order's line names the piece it sold (#8: F-214): a warranty
      // is registered against the line, a claim restocks the line's piece,
      // and nothing wrote it, so neither could ever find one. The first line
      // of this unit on the order that names no piece yet.
      const line = await tx.orderLine.findFirst({
        where: {
          orderId,
          inventoryItemId: null,
          OR: [
            { productUnitId: unit.id },
            { productUnitId: null, productEntryId: piece.productEntryId },
          ],
        },
        orderBy: { id: "asc" },
        select: { id: true },
      });
      if (line) {
        await tx.orderLine.update({ where: { id: line.id }, data: { inventoryItemId: item } });
      }
    }
    await recordMovement(tx, {
      productUnitId: unit.id,
      inventoryItemId: item,
      quantity: -1,
      kind: "sold_out",
      reasonKey: "sale",
      documentType: "reservation",
    });
    if (own) {
      if (item && !own.inventoryItemId) {
        await tx.reservation.update({ where: { id: own.id }, data: { inventoryItemId: item } });
      }
    } else {
      await tx.reservation.create({
        data: {
          productEntryId: piece.productEntryId,
          productUnitId: unit.id,
          exclusive: unit.exclusive,
          orderId,
          inventoryItemId: item,
          status: "CONSUMED",
          expiresAt: new Date(),
          releasedAt: new Date(),
        },
      });
    }
    return true;
  });
}

/**
 * Gives back what ONE order holds or sold of a piece (F-090): a sale it made is
 * restocked, a hold it keeps is released. Nothing another order holds or sold
 * is touched.
 *
 * An order sold before sales were recorded against it has no row to go by;
 * for that order only, the piece's own sold state is restocked as before.
 */
export function returnOrderPiece(
  orderId: string,
  ref: PieceRef,
  client?: Prisma.TransactionClient,
): Promise<"restocked" | "released" | "nothing"> {
  const piece = pieceOf(ref);
  return inTransaction(client, async (tx) => {
    const unit = await unitOf(tx, piece);
    if (!unit.exclusive) return returnCounted(tx, orderId, piece, unit.id);
    const rows = await tx.reservation.findMany({
      where: { orderId, productUnitId: unit.id, status: { in: ["ACTIVE", "CONSUMED"] } },
      select: { id: true, status: true, inventoryItemId: true },
      orderBy: { createdAt: "desc" },
    });
    const sold = rows.find((row) => row.status === "CONSUMED");
    if (sold) {
      const { count } = await tx.reservation.updateMany({
        where: { id: sold.id, status: "CONSUMED" },
        data: { status: "RELEASED", releasedAt: new Date() },
      });
      if (count === 0) return "nothing";
      await restockUnit(tx, unit.id, sold.inventoryItemId);
      return "restocked";
    }
    const held = rows.find((row) => row.status === "ACTIVE");
    if (held) return (await releaseHoldById(held.id, tx)) ? "released" : "nothing";

    // A sale from before the sale was recorded against the order.
    const anyRow = await tx.reservation.count({ where: { orderId, productUnitId: unit.id } });
    if (anyRow === 0) {
      return (await restockSoldProduct(piece, tx)) ? "restocked" : "nothing";
    }
    return "nothing";
  });
}

/** Puts a sold unit back on the shelf, with the piece that was sold where it is known. */
async function restockUnit(
  tx: Prisma.TransactionClient,
  unitId: string,
  knownItemId: string | null,
): Promise<void> {
  if (!(await moveUnitAvailability(tx, unitId, ["sold"], "in_stock"))) return;
  const itemId =
    knownItemId ??
    (
      await tx.inventoryItem.findFirst({
        where: { productUnitId: unitId, state: "SOLD" },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      })
    )?.id ??
    null;
  if (itemId) {
    await tx.inventoryItem.updateMany({
      where: { id: itemId, state: "SOLD" },
      data: { state: "AVAILABLE" },
    });
  }
  await recordMovement(tx, {
    productUnitId: unitId,
    inventoryItemId: itemId,
    quantity: 1,
    kind: "returned_in",
    reasonKey: "sale_cancelled",
    documentType: "reservation",
  });
}

/**
 * Records that `quantity` of what an order bought of a unit came back by
 * another road, a claim, in the caller's transaction (#8: F-092). The claim
 * books the goods back itself; this takes them off the order's sale rows,
 * newest first, so a later cancellation, return or line removal does not give
 * them back a second time.
 */
export async function settleOrderSaleReturned(
  tx: Prisma.TransactionClient,
  orderId: string,
  unitId: string,
  quantity: number,
): Promise<void> {
  const rows = await tx.reservation.findMany({
    where: { orderId, productUnitId: unitId, status: "CONSUMED" },
    select: { id: true, quantity: true },
    orderBy: { createdAt: "desc" },
  });
  let left = quantity;
  for (const row of rows) {
    if (left <= 0) break;
    const back = Math.min(row.quantity, left);
    await tx.reservation.update({
      where: { id: row.id },
      data:
        back < row.quantity
          ? { quantity: { decrement: back } }
          : { status: "RELEASED", releasedAt: new Date() },
    });
    left -= back;
  }
}

/* -------------------------------------------------------------------------- */
/*  Selling and giving back a counted unit (#8: F-092)                         */
/* -------------------------------------------------------------------------- */

/**
 * Sells a line's quantity of a counted unit to one order.
 *
 * The order's own ACTIVE holds on the unit are consumed first, as far as the
 * line needs them; a hold bigger than what is left to sell is split, and the
 * rest of it stays held. What the holds do not cover is taken from what is
 * free, counted under the unit's lock, or the sale is refused whole.
 *
 * Every row consumed is a record of what this order bought, and every movement
 * it writes names that row (`documentId`), so giving the sale back restores
 * the same count and, for a serial-tracked unit, the same pieces.
 */
async function sellCounted(
  tx: Prisma.TransactionClient,
  orderId: string,
  piece: Piece,
  unitId: string,
): Promise<boolean> {
  const unit = await lockCountedUnit(tx, unitId);
  const wanted = countOf(piece);
  const own = await tx.reservation.findMany({
    where: { orderId, productUnitId: unitId, status: "ACTIVE" },
    select: { id: true, quantity: true },
    orderBy: { createdAt: "asc" },
  });

  // Which of the order's holds this sale uses, and how much of each.
  const used: { id: string; quantity: number; split: boolean }[] = [];
  let covered = 0;
  for (const hold of own) {
    if (covered >= wanted) break;
    const take = Math.min(hold.quantity, wanted - covered);
    used.push({ id: hold.id, quantity: take, split: take < hold.quantity });
    covered += take;
  }
  const need = wanted - covered;
  // Never below nothing on the shelf: a count corrected down after the holds
  // were taken can leave them promising more than is there.
  if (unit.quantity - wanted < 0) return false;
  if (need > 0) {
    const heldByOthers = await heldOf(
      tx,
      unitId,
      used.map((hold) => hold.id),
    );
    // What the order's own holds keep is already its own; only the rest has to
    // be free, and what is left after the whole sale must still cover the
    // other holds and the stop-sell threshold.
    if (!(await countedAllows(tx, unit, wanted, heldByOthers))) {
      return false;
    }
  }

  const now = new Date();
  const rows: { id: string; quantity: number }[] = [];
  for (const hold of used) {
    if (hold.split) {
      // The part sold becomes a row of its own; the rest stays held.
      await tx.reservation.update({
        where: { id: hold.id },
        data: { quantity: { decrement: hold.quantity } },
      });
      rows.push(await consumedRow(tx, orderId, piece, unitId, hold.quantity, now));
      continue;
    }
    const { count } = await tx.reservation.updateMany({
      where: { id: hold.id, status: "ACTIVE" },
      data: { status: "CONSUMED", releasedAt: now },
    });
    // Every path that ends a counted unit's hold takes the unit's lock first,
    // and this sale holds it: a hold read above cannot have ended since. Were
    // it to, a refusal now would leave what was already consumed committed.
    if (count === 0) throw new Error(`hold ${hold.id} ended under the unit's lock`);
    rows.push({ id: hold.id, quantity: hold.quantity });
  }
  if (need > 0) rows.push(await consumedRow(tx, orderId, piece, unitId, need, now));

  for (const row of rows) await takeOut(tx, orderId, piece, unitId, row);
  await settleCountedUnit(tx, unitId);
  return true;
}

function consumedRow(
  tx: Prisma.TransactionClient,
  orderId: string,
  piece: Piece,
  unitId: string,
  quantity: number,
  at: Date,
): Promise<{ id: string; quantity: number }> {
  return tx.reservation.create({
    data: {
      productEntryId: piece.productEntryId,
      productUnitId: unitId,
      exclusive: false,
      quantity,
      orderId,
      status: "CONSUMED",
      expiresAt: at,
      releasedAt: at,
    },
    select: { id: true, quantity: true },
  });
}

/**
 * The goods of one sale row leave: the oldest pieces on the shelf, one movement
 * each, for a serial-tracked unit; one movement for the rest.
 */
async function takeOut(
  tx: Prisma.TransactionClient,
  orderId: string,
  piece: Piece,
  unitId: string,
  row: { id: string; quantity: number },
): Promise<void> {
  const items = await tx.inventoryItem.findMany({
    where: { productUnitId: unitId, state: "AVAILABLE" },
    orderBy: [{ acquiredAt: "asc" }, { createdAt: "asc" }],
    take: row.quantity,
    select: { id: true },
  });
  for (const item of items) {
    await tx.inventoryItem.update({ where: { id: item.id }, data: { state: "SOLD" } });
    await recordMovement(tx, {
      productUnitId: unitId,
      inventoryItemId: item.id,
      quantity: -1,
      kind: "sold_out",
      reasonKey: "sale",
      documentType: "reservation",
      documentId: row.id,
    });
  }
  const rest = row.quantity - items.length;
  if (rest > 0) {
    await recordMovement(tx, {
      productUnitId: unitId,
      quantity: -rest,
      kind: "sold_out",
      reasonKey: "sale",
      documentType: "reservation",
      documentId: row.id,
    });
  }
  const first = items[0];
  if (first) {
    await tx.reservation.update({ where: { id: row.id }, data: { inventoryItemId: first.id } });
    // The line names a piece it sold (F-214). A line of several serials names
    // the first; the rest are on the sale's movements.
    const line = await tx.orderLine.findFirst({
      where: {
        orderId,
        inventoryItemId: null,
        OR: [
          { productUnitId: unitId },
          { productUnitId: null, productEntryId: piece.productEntryId },
        ],
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    if (line) {
      await tx.orderLine.update({ where: { id: line.id }, data: { inventoryItemId: first.id } });
    }
  }
}

/**
 * Gives back a line's quantity of a counted unit from one order: what it
 * bought is restocked, newest sale first, then what it still holds is let go.
 * A sale row bigger than what is left to give back is split, and the rest of
 * it stays sold.
 */
async function returnCounted(
  tx: Prisma.TransactionClient,
  orderId: string,
  piece: Piece,
  unitId: string,
): Promise<"restocked" | "released" | "nothing"> {
  await lockCountedUnit(tx, unitId);
  const wanted = countOf(piece);
  const rows = await tx.reservation.findMany({
    where: { orderId, productUnitId: unitId, status: { in: ["ACTIVE", "CONSUMED"] } },
    select: { id: true, status: true, quantity: true },
    orderBy: { createdAt: "desc" },
  });
  if (rows.length === 0) {
    // A sale from before the sale was recorded against the order.
    const anyRow = await tx.reservation.count({ where: { orderId, productUnitId: unitId } });
    if (anyRow > 0) return "nothing";
    return (await restockSoldProduct(piece, tx)) ? "restocked" : "nothing";
  }

  let left = wanted;
  let restocked = false;
  let released = false;
  const now = new Date();
  for (const row of rows.filter((r) => r.status === "CONSUMED")) {
    if (left <= 0) break;
    const back = Math.min(row.quantity, left);
    if (back < row.quantity) {
      await tx.reservation.update({
        where: { id: row.id },
        data: { quantity: { decrement: back } },
      });
    } else {
      const { count } = await tx.reservation.updateMany({
        where: { id: row.id, status: "CONSUMED" },
        data: { status: "RELEASED", releasedAt: now },
      });
      if (count === 0) continue;
    }
    await putBack(tx, unitId, row.id, back);
    left -= back;
    restocked = true;
  }
  for (const row of rows.filter((r) => r.status === "ACTIVE")) {
    if (left <= 0) break;
    const back = Math.min(row.quantity, left);
    if (back < row.quantity) {
      await tx.reservation.update({
        where: { id: row.id },
        data: { quantity: { decrement: back } },
      });
    } else {
      await tx.reservation.updateMany({
        where: { id: row.id, status: "ACTIVE" },
        data: { status: "RELEASED", releasedAt: now },
      });
    }
    left -= back;
    released = true;
  }
  await settleCountedUnit(tx, unitId);
  if (released) await reportsChangedForUnit(tx, unitId);
  return restocked ? "restocked" : released ? "released" : "nothing";
}

/** The goods of a sale row come back: the same pieces where the sale named them. */
async function putBack(
  tx: Prisma.TransactionClient,
  unitId: string,
  rowId: string,
  quantity: number,
): Promise<void> {
  const soldPieces = await tx.stockMovement.findMany({
    where: {
      productUnitId: unitId,
      documentType: "reservation",
      documentId: rowId,
      kind: "sold_out",
      inventoryItemId: { not: null },
      inventoryItem: { state: "SOLD" },
    },
    orderBy: { createdAt: "desc" },
    take: quantity,
    select: { inventoryItemId: true },
  });
  for (const { inventoryItemId } of soldPieces) {
    await tx.inventoryItem.updateMany({
      where: { id: inventoryItemId!, state: "SOLD" },
      data: { state: "AVAILABLE" },
    });
    await recordMovement(tx, {
      productUnitId: unitId,
      inventoryItemId,
      quantity: 1,
      kind: "returned_in",
      reasonKey: "sale_cancelled",
      documentType: "reservation",
      documentId: rowId,
    });
  }
  const rest = quantity - soldPieces.length;
  if (rest > 0) {
    await recordMovement(tx, {
      productUnitId: unitId,
      quantity: rest,
      kind: "returned_in",
      reasonKey: "sale_cancelled",
      documentType: "reservation",
      documentId: rowId,
    });
  }
}
