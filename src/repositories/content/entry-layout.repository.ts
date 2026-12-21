import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * EntryRow / EntryColumn — the structure a composed page has (M46 T46.1a).
 * Only this layer touches Prisma for rows and columns.
 *
 * ## One query for the whole composition, at every depth
 *
 * `listLayoutByEntry` reads rows by the OWNING ENTRY rather than by walking
 * from the entry to its rows to their columns to their blocks. Every row
 * carries `parentEntryId` regardless of how deeply it is nested, so one
 * indexed read returns the whole tree and the assembler shapes it in memory.
 * The alternative — a query per level — is how a page payload becomes slow
 * invisibly, because it is fast on the two-row page a developer tests with.
 */

const columnsInclude = {
  columns: {
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    include: { blocks: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] } },
  },
} satisfies Prisma.EntryRowInclude;

export type RowWithColumns = Prisma.EntryRowGetPayload<{ include: typeof columnsInclude }>;

/**
 * Every row of an entry's composition, ordered deterministically.
 *
 * The secondary sort on `id` is not decoration. `sort_order` is not unique —
 * deliberately, because a unique index turns every reorder into a dance around
 * intermediate collisions — so two rows sharing an ordinal would otherwise come
 * back in whatever order the planner chose, and a page payload that reshuffles
 * between two identical requests is a cache that can never be trusted.
 */
export function listLayoutByEntry(parentEntryId: string): Promise<RowWithColumns[]> {
  return prisma.entryRow.findMany({
    where: { parentEntryId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    include: columnsInclude,
  });
}

export function findRowById(id: string): Promise<RowWithColumns | null> {
  return prisma.entryRow.findUnique({ where: { id }, include: columnsInclude });
}

export function findColumnById(id: string) {
  return prisma.entryColumn.findUnique({ where: { id }, include: { row: true } });
}

/**
 * Append a row with the columns its shape declares, in one transaction.
 *
 * The columns are derived from the shape rather than supplied by the caller,
 * which is what makes an unresolvable row impossible to create rather than
 * merely refused: there is no code path that writes a `6-6` row with three
 * columns, because nothing accepts the two facts separately.
 */
export async function addRow(
  parentEntryId: string,
  shape: string,
  widths: readonly number[],
  parent: { blockId: string; depth: number } | null = null,
): Promise<RowWithColumns> {
  // Ordered within its OWN parent — the entry for a top-level row, the
  // container block for a nested one. Numbering a nested row against the
  // entry's rows would interleave two different sequences, which is why the
  // scope is the PAIR and not just the entry.
  //
  // 🔴 This used to hand-roll `findFirst … orderBy desc` outside any
  // transaction: the right arithmetic, and a read-then-write that two parallel
  // adds both won (#936 census). The shared helper takes the lock as well.
  const parentBlockId = parent?.blockId ?? null;
  return prisma.$transaction(async (tx) => {
    const sortOrder = await nextSortOrder(tx, tx.entryRow, { parentEntryId, parentBlockId });
    return tx.entryRow.create({
      data: {
        parentEntryId,
        parentBlockId,
        depth: parent?.depth ?? 0,
        shape,
        sortOrder,
        // The COLUMNS are numbered from the shape, not appended: they are
        // created as a complete set, so their order is total by construction.
        columns: { create: widths.map((width, index) => ({ width, sortOrder: index })) },
      },
      include: columnsInclude,
    });
  });
}

/**
 * Change a row's shape, adjusting its columns to match, in one transaction.
 *
 * Columns are matched by position: the first surviving column keeps its blocks
 * and takes the new width. Columns beyond the new shape's length are removed,
 * and the service refuses the whole operation before reaching here if any of
 * them still holds a block — so this never destroys authored work, it only ever
 * removes empty columns.
 */
export function reshapeRow(
  rowId: string,
  shape: string,
  widths: readonly number[],
  existingColumnIds: readonly string[],
): Promise<RowWithColumns> {
  const keep = existingColumnIds.slice(0, widths.length);
  const drop = existingColumnIds.slice(widths.length);
  return prisma.$transaction(async (tx) => {
    if (drop.length > 0) {
      await tx.entryColumn.deleteMany({ where: { id: { in: [...drop] } } });
    }
    for (let index = 0; index < keep.length; index += 1) {
      await tx.entryColumn.update({
        where: { id: keep[index]! },
        data: { width: widths[index]!, sortOrder: index },
      });
    }
    for (let index = keep.length; index < widths.length; index += 1) {
      await tx.entryColumn.create({
        data: { rowId, width: widths[index]!, sortOrder: index },
      });
    }
    return tx.entryRow.update({
      where: { id: rowId },
      data: { shape },
      include: columnsInclude,
    });
  });
}

export function removeRow(id: string) {
  return prisma.entryRow.delete({ where: { id } });
}

/** How many rows the given blocks contain — the count a refusal names. */
export function countRowsUnderBlocks(blockIds: readonly string[]): Promise<number> {
  if (blockIds.length === 0) return Promise.resolve(0);
  return prisma.entryRow.count({ where: { parentBlockId: { in: [...blockIds] } } });
}

/** How many blocks sit in the given columns — the count a refusal names. */
export function countBlocksInColumns(columnIds: readonly string[]): Promise<number> {
  if (columnIds.length === 0) return Promise.resolve(0);
  return prisma.entryBlock.count({ where: { columnId: { in: [...columnIds] } } });
}

/**
 * A rearrangement that lost the race (M46 T46.1d AC4).
 *
 * A sentinel rather than an `AppError` thrown from the repository, on the
 * precedent `reorderBlocks` set next door: this layer says what happened and
 * the service says what the API answers. It is thrown from INSIDE the
 * transaction on purpose, so losing the race rolls the whole rearrangement back
 * rather than leaving half of it applied.
 */
export class LayoutVersionConflict extends Error {
  constructor() {
    super("the composition changed since it was read");
    this.name = "LayoutVersionConflict";
  }
}

/**
 * A rearrangement whose id set does not match the level it names (#968).
 *
 * 🔴 It used to be a plain `Error`, and `runRearrangement` translated it by
 * POSITION rather than by type — anything that was not a version conflict
 * became `layout.arrangement_mismatch`. That absorbed two things it should not
 * have: the specific `layout.version_invalid` written one function above it,
 * which no request could reach as a result, and every server fault on the path,
 * which reached the editor as their own mistake and never appeared in a 5xx
 * rate.
 *
 * A sentinel for the same reason `LayoutVersionConflict` is one: this layer
 * says what happened and the service says what the API answers.
 */
export class LayoutArrangementMismatch extends Error {
  constructor(where: string) {
    super(`${where}: the id set must match exactly`);
    this.name = "LayoutArrangementMismatch";
  }
}

/**
 * Claim the entry's version, or lose the race.
 *
 * The entry's `updated_at` IS the composition's version — a conditional update
 * on it is one statement, needs no new column, and is atomic against a
 * concurrent writer because Postgres serialises the row lock. Two editors
 * dragging blocks at the same time is the ordinary case rather than a rare
 * one, and interleaving their rearrangements produces a page neither of them
 * arranged and neither can explain.
 */
async function claimVersion(
  tx: Prisma.TransactionClient,
  entryId: string,
  expectedVersion: Date,
): Promise<void> {
  const claimed = await tx.$executeRaw`
    UPDATE "entries" SET "updated_at" = NOW()
    WHERE "id" = ${entryId} AND "updated_at" = ${expectedVersion}`;
  if (claimed !== 1) throw new LayoutVersionConflict();
}

/**
 * Renumber a level's rows to match `orderedRowIds` exactly, in one transaction.
 *
 * The id set must match the level's rows exactly — a missing or invented id
 * fails the whole reorder rather than partially renumbering, which is the same
 * rule `reorderBlocks` has always had and for the same reason: a partially
 * renumbered page is a corrupted one, and it is corrupted silently.
 */
export async function reorderRows(
  parentEntryId: string,
  parentBlockId: string | null,
  orderedRowIds: readonly string[],
  expectedVersion: Date,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await claimVersion(tx, parentEntryId, expectedVersion);
    const existing = await tx.entryRow.findMany({
      where: { parentEntryId, parentBlockId },
      select: { id: true },
    });
    assertSameSet(
      existing.map((r) => r.id),
      orderedRowIds,
      "reorderRows",
    );
    for (const [index, id] of orderedRowIds.entries()) {
      await tx.entryRow.update({ where: { id }, data: { sortOrder: index } });
    }
  });
}

/**
 * Place blocks into columns, in the given order, in one transaction.
 *
 * This is BOTH operations — reordering within a column and moving between them
 * — because they are the same write, and giving each its own endpoint would
 * mean a drag from one column to another is two requests with a visible page in
 * between. The declared arrangement is total over the columns it names: every
 * block currently in one of them must appear exactly once, so a move cannot
 * silently drop a block by omitting it.
 */
export async function arrangeBlocks(
  parentEntryId: string,
  columns: readonly { columnId: string; blockIds: readonly string[] }[],
  expectedVersion: Date,
): Promise<void> {
  const columnIds = columns.map((c) => c.columnId);
  const declared = columns.flatMap((c) => c.blockIds);

  await prisma.$transaction(async (tx) => {
    await claimVersion(tx, parentEntryId, expectedVersion);

    // Every named column must belong to THIS entry, or an arrangement could
    // move a block onto somebody else's page.
    const owned = await tx.entryColumn.findMany({
      where: { id: { in: columnIds }, row: { parentEntryId } },
      select: { id: true },
    });
    assertSameSet(
      owned.map((c) => c.id),
      columnIds,
      "arrangeBlocks: columns",
    );

    const present = await tx.entryBlock.findMany({
      where: { columnId: { in: columnIds } },
      select: { id: true },
    });
    assertSameSet(
      present.map((b) => b.id),
      declared,
      "arrangeBlocks: blocks",
    );

    for (const column of columns) {
      for (const [index, blockId] of column.blockIds.entries()) {
        await tx.entryBlock.update({
          where: { id: blockId },
          data: { columnId: column.columnId, sortOrder: index },
        });
      }
    }
  });
}

/**
 * Both sets must match exactly — see `reorderRows` for why partial is worse.
 *
 * The three conditions moved to `utils/ordering.ts` in #975, where five other
 * reorder surfaces now share them. This wrapper keeps the `where` prefix the
 * layout messages carry and raises the TYPED refusal `runRearrangement`
 * translates — a plain `Error` here is what made that translation a catch-all
 * (#968).
 */
function assertSameSet(actual: string[], requested: readonly string[], where: string): void {
  try {
    assertPermutation(actual, requested, "block.id_set_mismatch");
  } catch {
    throw new LayoutArrangementMismatch(where);
  }
}

// ---------------------------------------------------------------------------
// Copying a row between pages (M52 T52.9)
// ---------------------------------------------------------------------------

/**
 * A row, reduced to what a copy needs — shape, widths, and the blocks in each
 * column with any rows they contain.
 *
 * Built by the service from the source AFTER every block's data has been
 * revalidated at the destination, so this carries values that are already known
 * to be writable there. Ids are deliberately absent: there is nothing in this
 * structure that could point back at the source, which is what makes AC 2's
 * "no live link" a property of the shape rather than of the code that fills it.
 */
export interface RowCopySpec {
  shape: string;
  columns: {
    width: number;
    blocks: {
      blockTypeId: string;
      data: Prisma.InputJsonValue;
      /**
       * Who may see the block, and from when (#475). Carried, not dropped: a
       * copy without them is a members-only or scheduled block made public on
       * the destination page the moment it is pasted (F-052).
       */
      requiresEntitlement: string | null;
      visibleFrom: Date | null;
      visibleUntil: Date | null;
      nested: RowCopySpec[];
    }[];
  }[];
}

async function writeRow(
  tx: Prisma.TransactionClient,
  parentEntryId: string,
  parent: { blockId: string; depth: number } | null,
  spec: RowCopySpec,
  sortOrder: number,
  tally: { rows: number; blocks: number },
): Promise<string> {
  const row = await tx.entryRow.create({
    data: {
      parentEntryId,
      parentBlockId: parent?.blockId ?? null,
      depth: parent?.depth ?? 0,
      shape: spec.shape,
      sortOrder,
      columns: {
        create: spec.columns.map((column, index) => ({ width: column.width, sortOrder: index })),
      },
    },
    include: columnsInclude,
  });
  tally.rows += 1;

  // `sortOrder` on a block is per ENTRY, not per column — the same numbering
  // `addBlock` maintains — so a copy has to continue the destination's sequence
  // rather than start its own at zero.
  let next =
    ((
      await tx.entryBlock.findFirst({
        where: { parentEntryId },
        orderBy: { sortOrder: "desc" },
        select: { sortOrder: true },
      })
    )?.sortOrder ?? -1) + 1;

  for (const [index, column] of spec.columns.entries()) {
    for (const block of column.blocks) {
      const created = await tx.entryBlock.create({
        data: {
          parentEntryId,
          blockTypeId: block.blockTypeId,
          data: block.data,
          requiresEntitlement: block.requiresEntitlement,
          visibleFrom: block.visibleFrom,
          visibleUntil: block.visibleUntil,
          sortOrder: next,
          columnId: row.columns[index]!.id,
        },
      });
      next += 1;
      tally.blocks += 1;
      for (const [nestedIndex, nested] of block.nested.entries()) {
        await writeRow(
          tx,
          parentEntryId,
          { blockId: created.id, depth: (parent?.depth ?? 0) + 1 },
          nested,
          nestedIndex,
          tally,
        );
      }
    }
  }
  return row.id;
}

/**
 * Write a copied row into one level of a page, at a position, in one
 * transaction (M52 T52.9).
 *
 * ## The position is DERIVED, never carried
 *
 * `sortOrder` on the source means "third row of that page" and means nothing
 * here. The row is written at the end and the whole level is then renumbered
 * with it inserted at `position`, so the surrounding rows are correct
 * afterwards whatever they were before — including when the level was empty,
 * which needs no special case because renumbering a one-element list is the
 * same operation.
 *
 * ## Under the destination's version claim
 *
 * The same optimistic claim every other rearrangement makes, on the entry's
 * `updated_at`. Two editors dragging while a third pastes is the ordinary case;
 * without it the paste lands inside somebody else's reorder and the page ends
 * up in an arrangement none of the three made.
 */
export async function copyRowIntoLevel(
  targetEntryId: string,
  parentBlockId: string | null,
  spec: RowCopySpec,
  position: number | null,
  expectedVersion: Date,
): Promise<{ rowId: string; rowsCreated: number; blocksCreated: number }> {
  return prisma.$transaction(async (tx) => {
    await claimVersion(tx, targetEntryId, expectedVersion);

    const siblings = await tx.entryRow.findMany({
      where: { parentEntryId: targetEntryId, parentBlockId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    const tally = { rows: 0, blocks: 0 };
    const rowId = await writeRow(
      tx,
      targetEntryId,
      parentBlockId ? { blockId: parentBlockId, depth: 1 } : null,
      spec,
      siblings.length,
      tally,
    );

    const at =
      position === null ? siblings.length : Math.min(Math.max(position, 0), siblings.length);
    const ordered = siblings.map((r) => r.id);
    ordered.splice(at, 0, rowId);
    for (const [index, id] of ordered.entries()) {
      await tx.entryRow.update({ where: { id }, data: { sortOrder: index } });
    }

    return { rowId, rowsCreated: tally.rows, blocksCreated: tally.blocks };
  });
}

/**
 * Put a template's rows on a page — the whole replace-and-copy as ONE transaction
 * (F-182).
 *
 * 🔴 The apply used to delete the page's rows with one statement and then write
 * the copy row by row, each in its own transaction: a failure part-way left the
 * author's composition gone and half a template in its place, and only the first
 * level of the template was copied at all. Here the delete, every row and every
 * block at every depth either all happen or none does.
 *
 * `replace` removes the page's existing rows first (their columns, blocks and
 * nested rows go with them); otherwise the copy is appended after the last
 * top-level row.
 */
export async function writeTemplateRows(
  entryId: string,
  specs: readonly RowCopySpec[],
  replace: boolean,
): Promise<{ rowsCreated: number; blocksCreated: number }> {
  return prisma.$transaction(async (tx) => {
    if (replace) await tx.entryRow.deleteMany({ where: { parentEntryId: entryId } });
    const first = await nextSortOrder(tx, tx.entryRow, {
      parentEntryId: entryId,
      parentBlockId: null,
    });
    const tally = { rows: 0, blocks: 0 };
    for (const [index, spec] of specs.entries()) {
      await writeRow(tx, entryId, null, spec, first + index, tally);
    }
    return { rowsCreated: tally.rows, blocksCreated: tally.blocks };
  });
}
