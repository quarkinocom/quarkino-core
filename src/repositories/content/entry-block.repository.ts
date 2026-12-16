import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { FULL_WIDTH_SHAPE, GRID_COLUMNS } from "../../services/content/layout/row-shapes.js";

/**
 * EntryBlock — the ordered, typed sections of a landing/page composition. Only
 * this layer touches Prisma for blocks.
 */

export function listBlocksByEntry(parentEntryId: string) {
  return prisma.entryBlock.findMany({
    where: { parentEntryId },
    orderBy: { sortOrder: "asc" },
  });
}

export function findBlockById(id: string) {
  return prisma.entryBlock.findUnique({ where: { id } });
}

/**
 * Appends a block after the current last one (contiguous ordering).
 *
 * `columnId` is where the block goes (M46 T46.1a). When it is absent the block
 * gets a full-width row of its own, which is exactly what the composition was
 * before rows existed and exactly what the migration made of every block that
 * predates them — so a caller that has never heard of layout keeps producing
 * the same page it always did.
 */
/**
 * Who may see a block, and from when (M63 T63.3, #475).
 *
 * `undefined` leaves a column alone; `null` clears it. The distinction is the
 * whole reason these are written key by key: a PATCH that omitted a bound must
 * not silently unschedule a block somebody scheduled.
 */
export interface BlockVisibilityInput {
  requiresEntitlement?: string | null;
  visibleFrom?: Date | null;
  visibleUntil?: Date | null;
}

export async function addBlock(
  parentEntryId: string,
  block: {
    blockTypeId: string;
    data: Prisma.InputJsonValue;
    columnId?: string;
  } & BlockVisibilityInput,
) {
  // 🔴 This used to read its own `findFirst … orderBy desc` — the right
  // arithmetic, hand-rolled, and outside any transaction, so two blocks added at
  // once both read the same maximum and both wrote it (#936 census). It is the
  // shared `nextSortOrder` now, which takes the lock on the scope as well.
  return prisma.$transaction(async (tx) => {
    const sortOrder = await nextSortOrder(tx, tx.entryBlock, { parentEntryId });
    const columnId = block.columnId ?? (await createFullWidthRow(tx, parentEntryId, sortOrder));
    return tx.entryBlock.create({
      data: {
        parentEntryId,
        blockTypeId: block.blockTypeId,
        data: block.data,
        sortOrder,
        columnId,
        // M63 T63.3 — written key by key rather than spread, so the visibility
        // columns are a whitelist rather than whatever the caller's object had.
        ...(block.requiresEntitlement === undefined
          ? {}
          : { requiresEntitlement: block.requiresEntitlement }),
        ...(block.visibleFrom === undefined ? {} : { visibleFrom: block.visibleFrom }),
        ...(block.visibleUntil === undefined ? {} : { visibleUntil: block.visibleUntil }),
      },
    });
  });
}

/**
 * A full-width row holding one column, appended to the entry — the implicit
 * home of a block placed without one. Returns the column's id.
 *
 * It takes the block's own `sortOrder` rather than computing one: a block placed
 * without a column gets a row of its own, and the two are the same position in
 * two scopes. It also takes the transaction client, so the row and the block it
 * exists for are created together or not at all.
 */
async function createFullWidthRow(
  tx: Prisma.TransactionClient,
  parentEntryId: string,
  sortOrder: number,
): Promise<string> {
  const row = await tx.entryRow.create({
    data: {
      parentEntryId,
      shape: FULL_WIDTH_SHAPE,
      sortOrder,
      columns: { create: [{ width: GRID_COLUMNS, sortOrder: 0 }] },
    },
    include: { columns: true },
  });
  return row.columns[0]!.id;
}

export function updateBlockData(
  id: string,
  data: Prisma.InputJsonValue,
  visibility: BlockVisibilityInput = {},
) {
  return prisma.entryBlock.update({
    where: { id },
    data: {
      data,
      ...(visibility.requiresEntitlement === undefined
        ? {}
        : { requiresEntitlement: visibility.requiresEntitlement }),
      ...(visibility.visibleFrom === undefined ? {} : { visibleFrom: visibility.visibleFrom }),
      ...(visibility.visibleUntil === undefined ? {} : { visibleUntil: visibility.visibleUntil }),
    },
  });
}

export function removeBlock(id: string) {
  return prisma.entryBlock.delete({ where: { id } });
}

/**
 * Reorders an entry's blocks to match `orderedBlockIds` exactly, in one
 * transaction. Verifies every id belongs to the entry first, so a bad id fails
 * the whole reorder rather than partially renumbering.
 */
export async function reorderBlocks(
  parentEntryId: string,
  orderedBlockIds: string[],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.entryBlock.findMany({
      where: { parentEntryId },
      select: { id: true },
    });
    // 🔴 This was a second, WEAKER copy of the layout guard: two conditions, so
    // `[a,a,b,c]` over three blocks passed it — the duplicate collapses in the
    // Set and the sizes still agree. Three issues (#881 #903 #936) named this
    // function as the model to copy, which would have spread the hole. It is a
    // caller now (#975), and the read moved inside the transaction with it: it
    // was one statement ahead of the write, which is the check-then-act the
    // totality guarantee cannot afford.
    assertPermutation(
      existing.map((b) => b.id),
      orderedBlockIds,
      "block.id_set_mismatch",
    );
    for (const [index, id] of orderedBlockIds.entries()) {
      await tx.entryBlock.update({ where: { id }, data: { sortOrder: index } });
    }
  });
}

/**
 * The earliest moment one of this entry's blocks changes visibility, or null
 * (M63 T63.3 AC 9, #475).
 *
 * A page is cached for an hour. A block due to appear in ten minutes would
 * otherwise not appear for an hour — the schedule silently rounded up to the
 * TTL, and everything works in a test with no cache, which is why the AC calls
 * this the one most likely to be missed.
 *
 * Both bounds are candidates: a block appearing and a block disappearing are
 * equally a change to the page. Only FUTURE ones — a bound already passed is
 * baked into the body being written and constrains nothing.
 */
export async function nextBlockBoundary(entryId: string, at: Date): Promise<Date | null> {
  const rows = await prisma.entryBlock.findMany({
    where: {
      parentEntryId: entryId,
      OR: [{ visibleFrom: { gt: at } }, { visibleUntil: { gt: at } }],
    },
    select: { visibleFrom: true, visibleUntil: true },
  });
  let soonest: Date | null = null;
  for (const row of rows) {
    for (const bound of [row.visibleFrom, row.visibleUntil]) {
      if (bound === null || bound <= at) continue;
      if (soonest === null || bound < soonest) soonest = bound;
    }
  }
  return soonest;
}
