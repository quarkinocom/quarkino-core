import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { InventoryItemState } from "../../generated/prisma/enums.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { recordMovement, type RecordMovementInput } from "./ledger.js";
import type { MovementKind } from "./movement-kinds.js";
import { resolveCostTriple } from "./cost-entry.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * The physical thing, as distinct from the count (M38 T38.2a).
 *
 * ## State moves only through a movement
 *
 * There is no `setItemState()`. A piece becoming sold, reserved or withdrawn is
 * a stock event, and every stock event is a movement — so {@link moveItem} is
 * the only way the state changes, and it writes the ledger row in the same
 * transaction. That is what keeps an item from drifting away from the balance
 * that is supposed to include it (AC2).
 *
 * The one exception is RESERVED, which is not a stock event: a held piece is
 * still on the shelf, exactly as a held unit is (T38.3b). Holding therefore
 * moves the state and writes no movement, and the function says so in its name.
 */

export interface CreateItemInput {
  productUnitId: string;
  serial: string;
  condition?: string | null;
  acquiredAt?: Date | null;
  /**
   * What this piece cost, as incurred, and in which currency (M67 T67.1). The
   * currency is optional and absent means the base one — the single-currency
   * shop is asked nothing (D67.2, AC 3a).
   */
  acquisitionCostMinor?: number | null;
  acquisitionCurrencyCode?: string | null;
  /** An operator's own rate for this piece alone; never written back (AC 3b). */
  acquisitionRateOverride?: string | null;
  note?: string | null;
  actorId?: string | null;
  /**
   * The receipt movement as a file recorded it (#1128): its id, its time, its
   * reason, where it arrived and what document it belongs to. Absent for an
   * operator receiving a piece, whose receipt is a `delivery` into the default
   * location, now.
   */
  receipt?: MovementDetail;
}

/**
 * What a movement carries beyond the piece and its direction (#1128).
 *
 * The stock-movement importer replays a ledger, and a replayed movement has to
 * be the SAME movement — the same id, so a second import skips it; the same
 * time, place and document, so the balance reads the same as it did.
 */
export type MovementDetail = Pick<
  RecordMovementInput,
  "id" | "occurredAt" | "stockLocationId" | "documentType" | "documentId"
> & { reasonKey?: string; note?: string | null };

/**
 * What each movement kind does to the piece it names (#1128).
 *
 * `receive` is a piece arriving for the first time, through {@link receiveItem}.
 * A state is where {@link moveItem} takes an existing piece. `null` is a kind
 * that moves the count and never the piece: an `adjustment` corrects a figure,
 * and a stocktake or a cost correction writes one against a piece while leaving
 * its state where it was.
 *
 * Keyed by every kind, so a seventh kind is a compile error here until somebody
 * decides what it does to a piece.
 */
export const PIECE_TRANSITION: Readonly<
  Record<
    MovementKind,
    "receive" | Extract<InventoryItemState, "SOLD" | "WITHDRAWN" | "AVAILABLE"> | null
  >
> = {
  stock_in: "receive",
  sold_out: "SOLD",
  returned_in: "AVAILABLE",
  returned_to_supplier: "WITHDRAWN",
  written_off: "WITHDRAWN",
  adjustment: null,
};

const SELECT = {
  id: true,
  productUnitId: true,
  organizationId: true,
  serial: true,
  state: true,
  condition: true,
  acquiredAt: true,
  acquisitionCostMinor: true,
  acquisitionCurrencyCode: true,
  acquisitionCostBaseMinor: true,
} as const;

export type InventoryItemView = Prisma.InventoryItemGetPayload<{ select: typeof SELECT }>;

/** A piece as a movement left it, with the movement that explains it (#1128). */
export type MovedItem = InventoryItemView & { movementId: string };

/**
 * Takes one physical piece into stock, with the movement that says it arrived.
 *
 * The organisation is copied from the unit rather than taken from the caller:
 * the denormalised column exists only so the serial's uniqueness can be an
 * index, and a caller who could supply it could put the two out of step.
 */
export async function receiveItem(
  input: CreateItemInput,
  /** The caller's transaction, when the receipt is one row of a larger write (#1128). */
  client?: Prisma.TransactionClient,
): Promise<MovedItem> {
  const body = async (tx: Prisma.TransactionClient): Promise<MovedItem> => {
    const unit = await tx.productUnit.findUnique({
      where: { id: input.productUnitId },
      select: { id: true, organizationId: true },
    });
    if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

    /**
     * The piece's cost, resolved ONCE and written to both places (T67.2 AC 3).
     *
     * The item carries its own acquisition cost and the receipt movement
     * carries the movement's — and two costs for one physical piece is a
     * reconciliation nobody wins. Deriving both from one triple is what makes
     * them agree by construction rather than by discipline; `recordMovement`
     * still refuses the pair if any other path ever makes them disagree.
     */
    const acquisition =
      input.acquisitionCostMinor != null
        ? await resolveCostTriple({
            amountMinor: input.acquisitionCostMinor,
            currencyCode: input.acquisitionCurrencyCode ?? null,
            rateOverride: input.acquisitionRateOverride ?? null,
            at: input.acquiredAt ?? input.receipt?.occurredAt ?? new Date(),
          })
        : null;

    const clash = await tx.inventoryItem.findFirst({
      where: { organizationId: unit.organizationId, serial: input.serial },
      select: { id: true },
    });
    if (clash) throw new ConflictError({ messageKey: "inventory.serial_taken" });

    let item: InventoryItemView;
    try {
      item = await tx.inventoryItem.create({
        data: {
          productUnitId: unit.id,
          organizationId: unit.organizationId,
          serial: input.serial,
          condition: input.condition ?? null,
          acquiredAt: input.acquiredAt ?? null,
          acquisitionCostMinor: acquisition?.unitCostMinor ?? null,
          acquisitionCurrencyCode: acquisition?.costCurrencyCode ?? null,
          acquisitionCostBaseMinor: acquisition?.unitCostBaseMinor ?? null,
          acquisitionRateId: acquisition?.costRateId ?? null,
          acquisitionRateApplied: acquisition?.costRateApplied ?? null,
          note: input.note ?? null,
        },
        select: SELECT,
      });
    } catch (error) {
      // The index is the real guarantee; the pre-check above only turns the
      // common case into a tidy 409 instead of a Prisma error.
      if (isUniqueViolation(error)) {
        throw new ConflictError({ messageKey: "inventory.serial_taken" });
      }
      throw error;
    }

    const receipt = input.receipt;
    const movement = await recordMovement(tx, {
      ...(receipt?.id ? { id: receipt.id } : {}),
      ...(receipt?.occurredAt ? { occurredAt: receipt.occurredAt } : {}),
      ...(receipt?.stockLocationId ? { stockLocationId: receipt.stockLocationId } : {}),
      documentType: receipt?.documentType ?? null,
      documentId: receipt?.documentId ?? null,
      productUnitId: unit.id,
      inventoryItemId: item.id,
      quantity: 1,
      kind: "stock_in",
      reasonKey: receipt?.reasonKey ?? "delivery",
      actorId: input.actorId ?? null,
      // The receipt carries the same cost the piece does, in the same currency —
      // and `recordMovement` refuses the pair if they ever disagree (T67.2 AC 3).
      ...(acquisition
        ? {
            cost: {
              amountMinor: acquisition.unitCostMinor,
              currencyCode: acquisition.costCurrencyCode,
              rateOverride: acquisition.costRateApplied,
            },
          }
        : {}),
      note: receipt?.note ?? `Received serial ${input.serial}.`,
    });
    return { ...item, movementId: movement.id };
  };
  return client ? body(client) : prisma.$transaction(body);
}

/**
 * Moves a piece OUT of stock — sold, written off, returned to a supplier — with
 * the movement that explains it.
 *
 * The state and the ledger row are one transaction, so "the piece is gone" and
 * "the ledger says why" cannot come apart.
 */
export async function moveItem(
  itemId: string,
  to: Extract<InventoryItemState, "SOLD" | "WITHDRAWN" | "AVAILABLE">,
  movement: {
    kind: string;
    reasonKey: string;
    actorId?: string | null;
    note?: string | null;
    /** A cost the kind admits — a customer return, say (#1128). The ledger decides. */
    cost?: RecordMovementInput["cost"];
  } & Omit<MovementDetail, "reasonKey" | "note">,
  client?: Prisma.TransactionClient,
): Promise<MovedItem> {
  const body = async (tx: Prisma.TransactionClient): Promise<MovedItem> => {
    const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: SELECT });
    if (!item) throw new NotFoundError({ messageKey: "inventory.item_not_found" });
    if (item.state === to)
      throw new ConflictError({ messageKey: "inventory.item_state_unchanged" });

    // The state it was read in is in the WHERE (#1082). Without it two callers
    // moving one piece — sold and written off at the same moment — both passed
    // and both recorded a movement, so the ledger carried the piece leaving
    // stock twice.
    const moved = await tx.inventoryItem.updateMany({
      where: { id: itemId, state: item.state },
      data: { state: to },
    });
    if (moved.count === 0)
      throw new ConflictError({ messageKey: "inventory.item_state_unchanged" });
    const updated = await tx.inventoryItem.findUniqueOrThrow({
      where: { id: itemId },
      select: SELECT,
    });
    // Leaving stock is negative, coming back is positive. The KIND declares
    // which is allowed, and `recordMovement` refuses a contradiction.
    const leaving = to === "SOLD" || to === "WITHDRAWN";
    const recorded = await recordMovement(tx, {
      ...(movement.id ? { id: movement.id } : {}),
      ...(movement.occurredAt ? { occurredAt: movement.occurredAt } : {}),
      ...(movement.stockLocationId ? { stockLocationId: movement.stockLocationId } : {}),
      documentType: movement.documentType ?? null,
      documentId: movement.documentId ?? null,
      ...(movement.cost ? { cost: movement.cost } : {}),
      productUnitId: item.productUnitId,
      inventoryItemId: item.id,
      quantity: leaving ? -1 : 1,
      kind: movement.kind,
      reasonKey: movement.reasonKey,
      actorId: movement.actorId ?? null,
      note: movement.note ?? `Serial ${item.serial} → ${to}.`,
    });
    return { ...updated, movementId: recorded.id };
  };
  return client ? body(client) : prisma.$transaction(body);
}

/**
 * Holds or releases a piece. NOT a movement: a held piece has not gone
 * anywhere, exactly as a held unit has not (T38.3b).
 */
export async function holdItem(
  itemId: string,
  held: boolean,
  client?: Prisma.TransactionClient,
): Promise<InventoryItemView> {
  const body = async (tx: Prisma.TransactionClient): Promise<InventoryItemView> => {
    const item = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: SELECT });
    if (!item) throw new NotFoundError({ messageKey: "inventory.item_not_found" });
    const from = held ? "AVAILABLE" : "RESERVED";
    // The state it moves FROM is in the WHERE (#1082): two callers both read
    // AVAILABLE and both reserved one piece, so a single serial was held twice.
    const moved = await tx.inventoryItem.updateMany({
      where: { id: itemId, state: from },
      data: { state: held ? "RESERVED" : "AVAILABLE" },
    });
    if (moved.count === 0) throw new ConflictError({ messageKey: "inventory.item_not_holdable" });
    return tx.inventoryItem.findUniqueOrThrow({ where: { id: itemId }, select: SELECT });
  };
  return client ? body(client) : prisma.$transaction(body);
}

/**
 * The pieces of a unit that could still be sold.
 *
 * `WITHDRAWN` is excluded and `SOLD` is excluded, and both rows stay: excluding
 * from availability and deleting are different things, and only the first is
 * what "this is not for sale" means (AC4).
 */
export function listAvailableItems(productUnitId: string): Promise<InventoryItemView[]> {
  return prisma.inventoryItem.findMany({
    where: { productUnitId, state: "AVAILABLE" },
    orderBy: [{ acquiredAt: "asc" }, { createdAt: "asc" }],
    select: SELECT,
  });
}

/** Every piece of a unit, whatever state — the history view. */
export function listItems(productUnitId: string): Promise<InventoryItemView[]> {
  return prisma.inventoryItem.findMany({
    where: { productUnitId },
    orderBy: [{ createdAt: "asc" }],
    select: SELECT,
  });
}
