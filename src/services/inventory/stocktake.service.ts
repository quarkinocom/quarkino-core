import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import { resolveAdminActors } from "../actor/actor.js";
import { whereForOrg } from "../authz/scope.js";
import { recordMovement } from "./ledger.js";
import { settleAvailability } from "./stock-adjust.service.js";

/**
 * Counting the shelf, and letting the ledger record why it disagreed
 * (M67 T67.4, D67.3 + D67.3a, #249).
 *
 * ## The defect stocktake features actually ship with
 *
 * A counter starts at 09:00 and finishes at 11:00, and orders ship in between.
 * Compute the adjustment against the 09:00 figure and you **write in a
 * discrepancy that never existed** — the stock did not vanish, it was sold, and
 * the ledger already says so. Every implementation is correct when nothing
 * moves during the count, which is every test and no real warehouse.
 *
 * The arithmetic that fixes it is one line:
 *
 * ```
 * adjustment = counted − (snapshot expected + movements since the snapshot)
 * ```
 *
 * and the ledger was built for it. `occurredAt` is deliberately distinct from
 * `createdAt` — *"when it HAPPENED, which is not always when it was recorded"* —
 * so every movement during the count is already recorded, timestamped and
 * subtractable. The data the reconciliation needs exists before the feature is
 * written.
 *
 * ## Freezing is refused as a design (D67.3a)
 *
 * It is simpler, and **the business pays for it rather than the code**: two
 * hours of counting is two hours of not selling, and for a shop trading around
 * the clock that means never counting at all. So stock keeps moving and the
 * count reconciles.
 *
 * ## What is stored, and why it is not derived later
 *
 * Counted, expected, moved-since and the adjustment are all kept on the line
 * (AC 9). *"Why did stock drop by 40 in March"* is asked in September, by which
 * time recomputing would answer with today's arithmetic over a history that has
 * moved on.
 */

export interface OpenStocktakeInput {
  organizationId: string;
  /** The place counted; the organisation's default location when left out. */
  stockLocationId?: string | null;
  actorId?: string | null;
  note?: string | null;
  /**
   * Narrow the snapshot. Absent counts every unit at the default location, and at
   * another the units it holds: one it is not known to hold is counted by naming it.
   */
  productUnitIds?: readonly string[];
}

export interface StocktakeLineCount {
  productUnitId: string;
  inventoryItemId?: string | null;
  countedQuantity: number;
  note?: string | null;
  /**
   * When it was counted, if not now: a tablet that was offline says so (F-477).
   * Not in the future, and not before the stocktake opened.
   */
  countedAt?: Date | string | null;
}

/** What one count may hold: a larger warehouse is counted in parts, each closed in a transaction of its own. */
const MAX_LINES = 5000;

/** A count of a few thousand lines is hours of counting, and more than a transaction's default five seconds of closing. */
const CLOSE_LIMITS = { maxWait: 10_000, timeout: 120_000 } as const;

/**
 * Open a count and snapshot what the system believes, line by line.
 *
 * The snapshot instant is stored per line rather than per document, because a
 * partial count can be extended: a line added an hour later must reconcile
 * against the hour it was actually snapshotted in, not against the document's
 * opening.
 */
export async function openStocktake(input: OpenStocktakeInput): Promise<{ id: string }> {
  const place = await placeToCount(input);
  const snapshotAt = new Date();
  const named = input.productUnitIds?.length ? [...new Set(input.productUnitIds)] : null;
  const heldHere =
    named === null && place && !place.isDefault
      ? (
          await ledgerSums(prisma, whereForOrg("own_org", input.organizationId), {
            stockLocationId: place.id,
          })
        )
          .filter((row) => row.quantity !== 0)
          .map((row) => row.productUnitId)
      : null;
  if (heldHere !== null && heldHere.length > MAX_LINES) {
    throw new ValidationError({ productUnitIds: "inventory.stocktake_too_many" });
  }
  const only = named ?? heldHere;
  const units = await prisma.productUnit.findMany({
    where: {
      organizationId: input.organizationId,
      ...(only ? { id: { in: only } } : {}),
      // A unit nobody counts is a unit nobody tracks. Counting it would produce
      // a line whose expected figure is meaningless.
      tracksQuantity: true,
      // A retired one is on no shelf.
      retiredAt: null,
    },
    select: { id: true, quantity: true },
    take: MAX_LINES + 1,
  });
  // Ids that cannot be counted are named, not dropped (F-476): unknown here, another
  // organisation's, not tracked by quantity, or retired.
  if (named) {
    const found = new Set(units.map((unit) => unit.id));
    const left = named.filter((id) => !found.has(id));
    if (left.length > 0) {
      throw new AppError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "Some of these units cannot be counted.",
        {
          fields: { productUnitIds: "inventory.stocktake_units_not_countable" },
          productUnitIds: left,
        },
        "inventory.stocktake_units_not_countable",
      );
    }
  }
  if (units.length === 0) {
    throw new ValidationError({ productUnitIds: "inventory.stocktake_nothing_to_count" });
  }
  if (units.length > MAX_LINES) {
    throw new ValidationError({ productUnitIds: "inventory.stocktake_too_many" });
  }

  if (!place) throw new ConflictError({ messageKey: "inventory.no_default_location" });
  const expected = await balancesAt(prisma, place, units);

  // One open count per unit and place (#8: F-094). Two open counts of one shelf both
  // correct the same difference when the second was taken before the first
  // closed, so a unit already on an open count of the
  // same place, or of the whole organisation (one opened before counts had a
  // place), is refused here. The lock makes
  // the check and the write one step for the organisation: two counts opened
  // at once would otherwise both find the other not there yet.
  const opened = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stocktake:${input.organizationId}`}))`;
    if (input.stockLocationId) {
      // Held while the count is written, so the place is not retired under it (#341).
      const [open] = await tx.$queryRaw<{ retired: boolean }[]>`
        SELECT retired_at IS NOT NULL AS retired FROM stock_locations
        WHERE id = ${place.id} FOR SHARE`;
      if (!open || open.retired) {
        throw new ConflictError({ messageKey: "inventory.location_retired" });
      }
    }
    const overlap = await tx.stocktakeLine.findFirst({
      where: {
        productUnitId: { in: units.map((unit) => unit.id) },
        stocktake: {
          state: "OPEN",
          organizationId: input.organizationId,
          OR: [{ stockLocationId: place.id }, { stockLocationId: null }],
        },
      },
      select: {
        stocktake: {
          select: {
            id: true,
            note: true,
            openedById: true,
            stockLocation: { select: { id: true, key: true, name: true } },
          },
        },
      },
    });
    if (overlap) return { inTheWay: overlap.stocktake };
    return tx.stocktake.create({
      data: {
        organizationId: input.organizationId,
        stockLocationId: place.id,
        openedById: input.actorId ?? null,
        note: input.note ?? null,
        lines: {
          create: units.map((unit) => ({
            productUnitId: unit.id,
            expectedAtSnapshot: expected.get(unit.id) ?? 0,
            snapshotAt,
          })),
        },
      },
      select: { id: true },
    });
  });
  if (!("inTheWay" in opened)) return opened;
  throw new ConflictError({
    messageKey: "inventory.stocktake_unit_already_counted",
    details: { stocktake: await namedCount(opened.inTheWay) },
  });
}

/** The count that stands in the way, as the person who has to finish or abandon it knows it. */
async function namedCount(count: {
  id: string;
  note: string | null;
  openedById: string | null;
  stockLocation: { id: string; key: string; name: string } | null;
}) {
  const { id, note, openedById, stockLocation } = count;
  const by = openedById ? (await resolveAdminActors([openedById])).get(openedById) : undefined;
  return {
    id,
    note,
    openedBy: by ? { id: by.id, name: by.displayName } : null,
    location: stockLocation,
  };
}

/** A place that is counted. Null, on a count opened before counts had one, is the whole organisation. */
type Place = { id: string; isDefault: boolean } | null;

/** The place a new count is of: the one named, which must be ours and in use, or the default; null without one. */
async function placeToCount(input: OpenStocktakeInput): Promise<Place> {
  const place = await prisma.stockLocation.findFirst({
    where: {
      ...whereForOrg("own_org", input.organizationId),
      ...(input.stockLocationId ? { id: input.stockLocationId } : { isDefault: true }),
    },
    select: { id: true, isDefault: true, retiredAt: true },
  });
  if (place && place.retiredAt === null) return place;
  if (!input.stockLocationId) return null;
  if (!place) throw new NotFoundError({ messageKey: "inventory.location_not_found" });
  throw new ConflictError({ messageKey: "inventory.location_retired" });
}

/** What the movements of these units that match add up to, unit by unit. */
async function ledgerSums(
  db: Prisma.TransactionClient,
  productUnit: Prisma.ProductUnitWhereInput,
  where: Prisma.StockMovementWhereInput,
): Promise<{ productUnitId: string; quantity: number }[]> {
  const rows = await db.stockMovement.groupBy({
    by: ["productUnitId"],
    where: { ...where, productUnit },
    _sum: { quantity: true },
  });
  return rows.map((row) => ({
    productUnitId: row.productUnitId,
    quantity: row._sum.quantity ?? 0,
  }));
}

/**
 * What the place holds of each unit. A place's balance is its movements; the
 * default's is the unit's own balance less every other place's, so the places
 * always add up to the unit.
 */
async function balancesAt(
  db: Prisma.TransactionClient,
  place: Place,
  units: readonly { id: string; quantity: number }[],
): Promise<Map<string, number>> {
  if (place === null) return new Map(units.map((unit) => [unit.id, unit.quantity]));
  const sums = new Map(
    (
      await ledgerSums(
        db,
        { id: { in: units.map((unit) => unit.id) } },
        { stockLocationId: place.isDefault ? { not: place.id } : place.id },
      )
    ).map((row) => [row.productUnitId, row.quantity]),
  );
  return new Map(
    units.map((unit) => {
      const sum = sums.get(unit.id) ?? 0;
      return [unit.id, place.isDefault ? unit.quantity - sum : sum];
    }),
  );
}

/** Record what a counter found. Idempotent per line; a recount replaces it. */
export async function recordCount(
  stocktakeId: string,
  counts: readonly StocktakeLineCount[],
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    // Every count or none, and none after the close: this write holds the
    // document's row until it commits, and a close asks for the same row first.
    const open = await tx.stocktake.updateMany({
      where: { id: stocktakeId, state: "OPEN" },
      data: { updatedAt: new Date() },
    });
    if (open.count === 0) {
      const found = await tx.stocktake.count({ where: { id: stocktakeId } });
      if (found === 0) throw new NotFoundError({ messageKey: "inventory.stocktake_not_found" });
      throw new ConflictError({ messageKey: "inventory.stocktake_not_open" });
    }

    const now = new Date();
    const { openedAt } = await tx.stocktake.findUniqueOrThrow({
      where: { id: stocktakeId },
      select: { openedAt: true },
    });
    const lines = await countedLines(tx, stocktakeId, counts);
    let written = 0;
    for (const count of counts) {
      const countedAt = countMoment(count.countedAt, openedAt, now);
      if (!Number.isSafeInteger(count.countedQuantity) || count.countedQuantity < 0) {
        throw new ValidationError({ countedQuantity: "inventory.stocktake_count_invalid" });
      }
      await tx.stocktakeLine.update({
        where: { id: lines.get(lineKey(count))! },
        data: {
          countedQuantity: count.countedQuantity,
          countedAt,
          note: count.note ?? null,
        },
      });
      written += 1;
    }
    return written;
  }, CLOSE_LIMITS);
}

const lineKey = (line: { productUnitId: string; inventoryItemId?: string | null }) =>
  `${line.productUnitId} ${line.inventoryItemId ?? ""}`;

/**
 * The line of each count, or a refusal that names every count that has none
 * (F-475, #267): a batch of two hundred is corrected in one pass.
 *
 * A count for something this stocktake never snapshotted is refused rather than
 * created: a line with no snapshot has no expected figure, so its "discrepancy"
 * would be the whole quantity, every time.
 */
async function countedLines(
  tx: Prisma.TransactionClient,
  stocktakeId: string,
  counts: readonly StocktakeLineCount[],
): Promise<Map<string, string>> {
  const found = await tx.stocktakeLine.findMany({
    where: { stocktakeId, productUnitId: { in: counts.map((count) => count.productUnitId) } },
    select: { id: true, productUnitId: true, inventoryItemId: true },
  });
  const lines = new Map(found.map((line) => [lineKey(line), line.id]));
  const unknown = new Map(
    counts
      .filter((count) => !lines.has(lineKey(count)))
      .map((count) => [
        lineKey(count),
        { productUnitId: count.productUnitId, inventoryItemId: count.inventoryItemId ?? null },
      ]),
  );
  if (unknown.size > 0) {
    throw new AppError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "Some of these units are not in this count.",
      {
        fields: { productUnitId: "inventory.stocktake_line_not_in_count" },
        lines: [...unknown.values()],
      },
      "inventory.stocktake_line_not_in_count",
    );
  }
  return lines;
}

/**
 * The moment a line was counted: the client's when it says one, else now. A moment
 * in the future, or before the stocktake opened, is refused (F-477): the first
 * would reconcile against movements that have not happened, and the second
 * against ones before the snapshot.
 */
function countMoment(given: Date | string | null | undefined, openedAt: Date, now: Date): Date {
  if (given === undefined || given === null) return now;
  const at = given instanceof Date ? given : new Date(given);
  if (
    Number.isNaN(at.getTime()) ||
    at.getTime() > now.getTime() ||
    at.getTime() < openedAt.getTime()
  ) {
    throw new ValidationError({ countedAt: "inventory.stocktake_counted_at_out_of_range" });
  }
  return at;
}

export interface CompletedStocktake {
  id: string;
  linesCounted: number;
  linesAdjusted: number;
  movementsWritten: number;
}

/**
 * Reconcile and close.
 *
 * 🔴 **An uncounted line adjusts nothing.** A partial stocktake touches only
 * what it counted (AC 7): treating "nobody counted this shelf" as "this shelf
 * is empty" would write off the whole warehouse on the strength of one aisle.
 *
 * 🔴 **A line that agrees writes no movement** (AC 2). A ledger full of
 * zero-quantity rows is a ledger nobody reads, and the count is still recorded
 * — on the line, where it belongs.
 */
export async function completeStocktake(input: {
  stocktakeId: string;
  actorId?: string | null;
  reasonKey?: string;
}): Promise<CompletedStocktake> {
  return prisma.$transaction(async (tx) => {
    const stocktake = await tx.stocktake.findUnique({
      where: { id: input.stocktakeId },
      select: { id: true, stockLocation: { select: { id: true, isDefault: true } } },
    });
    if (!stocktake) throw new NotFoundError({ messageKey: "inventory.stocktake_not_found" });

    // 🔴 The close carries the state it decides from (#1082): of two closes at
    // once the second finds no open stocktake, and a stocktake is never posted
    // twice. It is FIRST, because it takes the document's row: a count that
    // lands after the lines below were read would be on the line and never
    // adjusted for. Anything that throws below takes the claim back with it.
    const closed = await tx.stocktake.updateMany({
      where: { id: stocktake.id, state: "OPEN" },
      data: {
        state: "COMPLETED",
        completedAt: new Date(),
        closedById: input.actorId ?? null,
      },
    });
    if (closed.count === 0) {
      throw new ConflictError({ messageKey: "inventory.stocktake_not_open" });
    }
    const place = stocktake.stockLocation;
    const lines = await tx.stocktakeLine.findMany({
      where: { stocktakeId: stocktake.id },
      select: {
        id: true,
        productUnitId: true,
        inventoryItemId: true,
        expectedAtSnapshot: true,
        snapshotAt: true,
        countedQuantity: true,
        countedAt: true,
      },
      // One order for every close, so that two of them never wait for each other.
      orderBy: [{ productUnitId: "asc" }, { id: "asc" }],
    });

    const reasonKey = input.reasonKey ?? "stocktake";
    let linesCounted = 0;
    let linesAdjusted = 0;
    let movementsWritten = 0;
    const belowZero: { lineId: string; productUnitId: string; quantity: number }[] = [];

    for (const line of lines) {
      if (line.countedQuantity === null) continue;
      linesCounted += 1;

      const { movedSince, balance } = await movedUntilTheCount(tx, line, place);
      // The one line the whole task turns on. Without `movedSince`, an order
      // shipped at 10:00 becomes a shortfall the counter never saw.
      const adjustment = line.countedQuantity - (line.expectedAtSnapshot + movedSince);

      let movementId: string | null = null;
      if (adjustment !== 0) {
        const movement = await recordMovement(tx, {
          productUnitId: line.productUnitId,
          inventoryItemId: line.inventoryItemId,
          ...(place ? { stockLocationId: place.id } : {}),
          quantity: adjustment,
          kind: "adjustment",
          reasonKey,
          actorId: input.actorId ?? null,
          // The document, so the set is recognisable as one event without a
          // foreign key that could delete the evidence (D67.3).
          documentType: "stocktake",
          documentId: stocktake.id,
          note: `Stocktake: counted ${line.countedQuantity}, expected ${
            line.expectedAtSnapshot + movedSince
          }.`,
        });
        movementId = movement.id;
        // The count moved the balance, so it decides what is offered as a
        // recorded delivery does: a shelf found empty is off sale, and stock
        // found on an empty one is back.
        const unit = await tx.productUnit.findUniqueOrThrow({
          where: { id: line.productUnitId },
          select: {
            id: true,
            translationGroupId: true,
            quantity: true,
            availability: true,
            retiredAt: true,
          },
        });
        // Another place's shelf goes below nought on its own, whatever the unit holds elsewhere.
        const left =
          place && !place.isDefault ? Math.min(unit.quantity, balance + adjustment) : unit.quantity;
        if (left < 0) {
          // Every line that would go below nought is named, so a close of thousands
          // can be corrected in one pass (F-475). The close is refused after the loop.
          belowZero.push({
            lineId: line.id,
            productUnitId: line.productUnitId,
            quantity: left,
          });
          continue;
        }
        await settleAvailability(tx, unit);
        movementsWritten += 1;
        linesAdjusted += 1;
      }

      await tx.stocktakeLine.update({
        where: { id: line.id },
        data: { movedSinceSnapshot: movedSince, adjustment, movementId },
      });
    }

    if (belowZero.length > 0) {
      // Thrown inside the transaction: the close and every movement above are taken back.
      throw new AppError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "The count would take stock below nought.",
        { fields: { countedQuantity: "inventory.stock_below_zero" }, lines: belowZero },
        "inventory.stock_below_zero",
      );
    }
    return { id: stocktake.id, linesCounted, linesAdjusted, movementsWritten };
    // A whole warehouse closes in one transaction, or none of it does.
  }, CLOSE_LIMITS);
}

interface CountedLine {
  productUnitId: string;
  inventoryItemId: string | null;
  expectedAtSnapshot: number;
  snapshotAt: Date;
  countedAt: Date | null;
}

/**
 * What moved between the snapshot and the COUNT, and nothing after it: a piece
 * sold between the count and the close is already off the balance, and the
 * counter saw it on the shelf. Taken into this figure it would be put back.
 *
 * `occurredAt`, not `createdAt`: a movement entered late but timed earlier
 * belongs to the period it happened in, and the whole point of the ledger
 * keeping the two apart is that this question can be asked.
 *
 * It is read back from the balance, which is every movement there is, less what
 * happened after the count. So a movement that committed around the snapshot is
 * counted once whichever side of it was read. The unit's row is locked first:
 * a movement is in both figures or in neither.
 *
 * All of it at the place counted: a sale from another shelf is not this one's.
 *
 * A serial's line is about one piece, and a unit's balance is not.
 */
async function movedUntilTheCount(
  tx: Prisma.TransactionClient,
  line: CountedLine,
  place: Place,
): Promise<{ movedSince: number; balance: number }> {
  const until = line.countedAt ?? new Date();
  const sum = async (occurredAt: Prisma.DateTimeFilter) =>
    (
      await tx.stockMovement.aggregate({
        where: {
          productUnitId: line.productUnitId,
          occurredAt,
          ...(place ? { stockLocationId: place.id } : {}),
        },
        _sum: { quantity: true },
      })
    )._sum.quantity ?? 0;

  const [unit] = await tx.$queryRaw<{ quantity: number }[]>`
    SELECT quantity FROM product_units WHERE id = ${line.productUnitId} FOR UPDATE`;
  if (!unit) return { movedSince: 0, balance: 0 };
  const balance =
    (await balancesAt(tx, place, [{ id: line.productUnitId, quantity: unit.quantity }])).get(
      line.productUnitId,
    ) ?? 0;
  if (line.inventoryItemId !== null) {
    return { movedSince: await sum({ gt: line.snapshotAt, lte: until }), balance };
  }
  return { movedSince: balance - (await sum({ gt: until })) - line.expectedAtSnapshot, balance };
}

/** Walk away from a count: nothing is adjusted, and the document stays. */
export async function abandonStocktake(stocktakeId: string, actorId: string): Promise<void> {
  const closed = await prisma.stocktake.updateMany({
    where: { id: stocktakeId, state: "OPEN" },
    data: { state: "ABANDONED", closedById: actorId },
  });
  if (closed.count === 0) throw new ConflictError({ messageKey: "inventory.stocktake_not_open" });
}

/**
 * A serial that was found on the shelf, judged against what the system believed.
 *
 * 🔴 Not folded into a quantity delta (AC 6). A piece the system believed SOLD
 * and the counter is holding is not "one more than expected" — the quantity may
 * even be right — it is a **history** that is wrong, and the only part anybody
 * can act on is which serial and which order. A number would lose both.
 */
export async function reconcileSerial(
  tx: Prisma.TransactionClient,
  stocktakeId: string,
  serial: string,
  organizationId: string,
): Promise<"PRESENT_BUT_SOLD" | "UNKNOWN_SERIAL" | "AVAILABLE"> {
  const item = await tx.inventoryItem.findFirst({
    where: { organizationId, serial },
    select: { id: true, productUnitId: true, state: true },
  });
  if (!item) return "UNKNOWN_SERIAL";
  if (item.state === "SOLD") {
    await tx.stocktakeLine.upsert({
      where: {
        stocktakeId_productUnitId_inventoryItemId: {
          stocktakeId,
          productUnitId: item.productUnitId,
          inventoryItemId: item.id,
        },
      },
      update: { discrepancy: "PRESENT_BUT_SOLD", countedQuantity: 1, countedAt: new Date() },
      create: {
        stocktakeId,
        productUnitId: item.productUnitId,
        inventoryItemId: item.id,
        expectedAtSnapshot: 0,
        snapshotAt: new Date(),
        countedQuantity: 1,
        countedAt: new Date(),
        discrepancy: "PRESENT_BUT_SOLD",
      },
    });
    return "PRESENT_BUT_SOLD";
  }
  return "AVAILABLE";
}

/** Counted, expected, moved-since and delta per line — the September question. */
export function reviewStocktake(stocktakeId: string) {
  return prisma.stocktake.findUnique({
    where: { id: stocktakeId },
    select: {
      id: true,
      state: true,
      openedAt: true,
      completedAt: true,
      note: true,
      lines: {
        select: {
          productUnitId: true,
          inventoryItemId: true,
          expectedAtSnapshot: true,
          snapshotAt: true,
          countedQuantity: true,
          countedAt: true,
          movedSinceSnapshot: true,
          adjustment: true,
          movementId: true,
          discrepancy: true,
          note: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
}
