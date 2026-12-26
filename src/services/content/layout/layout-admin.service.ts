import { findContentTypeById } from "../../../repositories/content/content-type.repository.js";
import { findBlockById } from "../../../repositories/content/entry-block.repository.js";
import { findEntryInOrganization } from "../../../repositories/content/entry.repository.js";
import {
  LayoutArrangementMismatch,
  LayoutVersionConflict,
  addRow,
  arrangeBlocks,
  countBlocksInColumns,
  findColumnById,
  findRowById,
  listLayoutByEntry,
  removeRow,
  reorderRows,
  reshapeRow,
  type RowWithColumns,
} from "../../../repositories/content/entry-layout.repository.js";
import { readContentTypeConfig } from "../../../models/content/content-relations.config.js";
import type { AdminAccess } from "../../authz/admin-access.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../../utils/app-error.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { bustContentPagesForEntry } from "../content-page.service.js";
import { syncEntryReferences } from "../reference.service.js";
import { syncEntryAttachments } from "../attachment-mirror.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { assertRowResolves, assertWithinNestingCap } from "./layout-guards.js";
import { isRowShape, widthsOf, type RowShapeKey } from "./row-shapes.js";

/**
 * The row/column editing surface (M46 T46.1a).
 *
 * Rows are created from a SHAPE, never from a list of widths. That is the
 * single decision this file exists to enforce: because the columns are derived
 * from the shape, there is no code path that writes a `6-6` row with three
 * columns, so an unresolvable row is impossible to create rather than merely
 * refused. `assertRowResolves` is still called on every read-modify-write, and
 * that is deliberate belt-and-braces — a row that became unresolvable by any
 * route at all should be named, not rendered.
 *
 * ## Layout is opt-in per content type
 *
 * Default OFF (D46.1). A type nobody has turned layout on for cannot reach any
 * of this, and its entries keep the payload they always had. That is what makes
 * "existing types are unchanged" provable rather than hoped for — the surface
 * that could change them is closed.
 */

/** Guardrail against a pathologically large composition, matching the block cap. */
const MAX_ROWS_PER_ENTRY = 50;

/** Refuse a composition of this many rows, however they got there. */
export function assertRowsFit(rows: number): void {
  if (rows > MAX_ROWS_PER_ENTRY) {
    throw new BadRequestError({
      messageKey: "layout.too_many_rows",
      params: { max: MAX_ROWS_PER_ENTRY },
    });
  }
}

export interface LayoutColumnDTO {
  id: string;
  width: number;
  sortOrder: number;
  blockIds: string[];
}

export interface LayoutRowDTO {
  id: string;
  shape: RowShapeKey;
  sortOrder: number;
  /** 0 for a top-level row, 1 for a row inside a container block. */
  depth: number;
  /** The container block this row sits inside, or null at the top level. */
  parentBlockId: string | null;
  columns: LayoutColumnDTO[];
}

export function toRowDTO(row: RowWithColumns): LayoutRowDTO {
  return {
    id: row.id,
    shape: row.shape as RowShapeKey,
    sortOrder: row.sortOrder,
    depth: row.depth,
    parentBlockId: row.parentBlockId,
    columns: row.columns.map((column) => ({
      id: column.id,
      width: column.width,
      sortOrder: column.sortOrder,
      blockIds: column.blocks.map((block) => block.id),
    })),
  };
}

/**
 * The entry, narrowed by the caller's organisation AND their record visibility.
 *
 * `access` is not optional and has no default (#966). It used to be
 * `findEntryById(entryId)` with neither axis, which let an editor in one
 * organisation read, reshape, reorder and DELETE another organisation's page by
 * entry id — six routes, while the seventh in the same router passed both axes.
 * A default here would put that back the moment somebody adds an eighth.
 *
 * A row out of reach answers 404 rather than 403, on the T33.3b rule that a
 * caller must not learn the row exists.
 */
async function requireEntry(entryId: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  return entry;
}

/**
 * The entry, having first established that its type may be laid out.
 *
 * The refusal is a 400 rather than a 404: the entry exists and the caller may
 * see it, and telling them "this type does not do layout" is the answer that
 * lets them turn it on. A 404 here would read as a missing entry and send
 * somebody looking for the wrong bug.
 */
export async function requireLayoutEnabledEntry(entryId: string, access: AdminAccess) {
  const entry = await requireEntry(entryId, access);
  const type = await findContentTypeById(entry.contentTypeId);
  if (!readContentTypeConfig(type?.config).layout?.enabled) {
    throw new BadRequestError({ messageKey: "layout.not_enabled" });
  }
  return entry;
}

/**
 * The composition, plus the version a rearrangement has to present back.
 *
 * The version is the entry's `updatedAt`. Handing it out with the rows is what
 * makes optimistic concurrency usable rather than theoretical: an editor reads
 * the page, drags a block, and sends back the version they were looking at.
 */
export interface EntryLayoutDTO {
  rows: LayoutRowDTO[];
  version: string;
}

export async function listEntryRows(entryId: string, access: AdminAccess): Promise<EntryLayoutDTO> {
  const entry = await requireLayoutEnabledEntry(entryId, access);
  const rows = await listLayoutByEntry(entryId);
  return { rows: rows.map(toRowDTO), version: entry.updatedAt.toISOString() };
}

/**
 * Reorder the rows of one level — the entry's, or one container block's.
 *
 * One request, one transaction. Per-row requests are the obvious
 * implementation and produce exactly the half-applied page this refuses to
 * allow: a reorder that dies after the third of eight leaves a composition
 * nobody arranged, and the editor's next read shows it as if it were intended.
 */
export async function reorderEntryRows(
  entryId: string,
  rowIds: string[],
  expectedVersion: string,
  access: AdminAccess,
  parentBlockId: string | null = null,
): Promise<EntryLayoutDTO> {
  await requireLayoutEnabledEntry(entryId, access);
  // Parsed BEFORE the wrapper rather than inside its callback (#968), where its
  // refusal landed in the same `catch` as everything else and came back as
  // "your row list is wrong" — to an editor whose row list was perfect.
  //
  // 🔴 Worth being exact about which half of this repair is load-bearing: it is
  // the TYPED catch below, which re-throws what it does not recognise, and
  // sabotaging only this line leaves the test green. Moving the parse out is
  // the weaker guarantee — it puts the version check before the transaction is
  // entered at all, so the ordering is a property of the code rather than of a
  // `catch` several frames away continuing to behave.
  const version = parseVersion(expectedVersion);
  await runRearrangement(entryId, () => reorderRows(entryId, parentBlockId, rowIds, version));
  return listEntryRows(entryId, access);
}

/**
 * Place blocks into columns, in order — reordering within a column and moving
 * between columns are the same write (T46.1d).
 *
 * Every affected row is re-checked against the grid afterwards. A move cannot
 * change a width — widths come from the shape — so this is belt-and-braces
 * rather than the primary guard, and it is the thing that turns "a row that
 * became unresolvable by some route we did not think of" from a page that
 * renders badly into a refusal that names the row.
 */
export async function arrangeEntryBlocks(
  entryId: string,
  columns: { columnId: string; blockIds: string[] }[],
  expectedVersion: string,
  access: AdminAccess,
): Promise<EntryLayoutDTO> {
  await requireLayoutEnabledEntry(entryId, access);
  await assertAffectedRowsResolve(
    entryId,
    columns.map((c) => c.columnId),
  );
  const version = parseVersion(expectedVersion);
  await runRearrangement(entryId, () => arrangeBlocks(entryId, columns, version));
  return listEntryRows(entryId, access);
}

/**
 * Run a rearrangement, translating the two things the repository can refuse.
 *
 * A lost race is a 409 rather than a 400: the request was well-formed and would
 * have been correct a moment earlier, and telling an editor "conflict" is what
 * lets a client re-read and retry instead of asking them to fix their input.
 *
 * 🔴 It translated by POSITION before #968 — `LayoutVersionConflict` by type and
 * **everything else** onto `layout.arrangement_mismatch`. Two things were wrong
 * with that, and neither is visible from here:
 *
 *  - the specific `layout.version_invalid`, written one function below, was
 *    raised inside this callback and rewritten, so no request could reach it;
 *  - a constraint violation, a dropped connection, a Prisma fault inside the
 *    transaction all reached the editor as **their** mistake, and never as a
 *    5xx anything could alert on.
 *
 * Both sentinels are typed now and anything else is re-thrown, which is what
 * makes a server fault a server fault again.
 */
async function runRearrangement(entryId: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (error instanceof LayoutVersionConflict) {
      throw new ConflictError({ messageKey: "layout.rearrangement_conflict" });
    }
    if (error instanceof LayoutArrangementMismatch) {
      throw new BadRequestError({ messageKey: "layout.arrangement_mismatch" });
    }
    throw error;
  }
  await bustContentPagesForEntry(entryId);
}

/** Every row touched by an arrangement still resolves on the grid, or the move is refused. */
async function assertAffectedRowsResolve(entryId: string, columnIds: string[]): Promise<void> {
  const rows = await listLayoutByEntry(entryId);
  const affected = rows.filter((row) => row.columns.some((c) => columnIds.includes(c.id)));
  for (const row of affected) {
    assertRowResolves(
      row.id,
      row.shape,
      row.columns.map((column) => column.width),
    );
  }
}

/** The version an editor read, or a refusal — an unparseable one is not a conflict. */
function parseVersion(value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestError({ messageKey: "layout.version_invalid", params: { value } });
  }
  return parsed;
}

/**
 * Append a row — to the entry, or inside a container block when `parentBlockId`
 * is given (T46.1b).
 *
 * The depth check happens HERE, at the write, and not at assembly: by assembly
 * time the row exists, and refusing to render it would leave an editor with a
 * page they can neither see nor fix. The refusal names the depth and the cap
 * rather than failing on recursion, because a stack overflow tells somebody
 * that this broke and a named depth tells them what the rule is.
 */
export async function createEntryRow(
  entryId: string,
  shape: string,
  access: AdminAccess,
  parentBlockId?: string,
): Promise<LayoutRowDTO> {
  await requireLayoutEnabledEntry(entryId, access);
  const widths = requireShape(shape);
  const parent = parentBlockId ? await requireContainerBlock(entryId, parentBlockId) : null;

  const existing = await listLayoutByEntry(entryId);
  assertRowsFit(existing.length + 1);

  const row = await addRow(entryId, shape, widths, parent);
  assertRowResolves(
    row.id,
    row.shape,
    row.columns.map((column) => column.width),
  );
  await bustContentPagesForEntry(entryId);
  return toRowDTO(row);
}

/**
 * Change a row's shape.
 *
 * A narrowing reshape — `6-6` to `12` — would drop a column, and dropping a
 * column that still holds a block destroys authored work. That is refused,
 * naming HOW MANY blocks are in the way, on exactly the precedent M36 set for
 * deleting an attached asset and D46.2 set for applying a template over an
 * existing composition: refuse, name the usages, and let the caller decide.
 * Answering the same question a second way is how a codebase acquires two ways
 * of doing one thing.
 */
export async function reshapeEntryRow(
  entryId: string,
  rowId: string,
  shape: string,
  access: AdminAccess,
): Promise<LayoutRowDTO> {
  await requireLayoutEnabledEntry(entryId, access);
  const row = await requireRowOfEntry(entryId, rowId);
  const widths = requireShape(shape);

  const vacated = row.columns.slice(widths.length);
  const occupied = await countBlocksInColumns(vacated.map((column) => column.id));
  if (occupied > 0) {
    throw new BadRequestError({
      messageKey: "layout.reshape_would_discard_blocks",
      params: { rowId, blocks: occupied },
    });
  }

  const updated = await reshapeRow(
    rowId,
    shape,
    widths,
    row.columns.map((column) => column.id),
  );
  assertRowResolves(
    updated.id,
    updated.shape,
    updated.columns.map((column) => column.width),
  );
  await bustContentPagesForEntry(entryId);
  return toRowDTO(updated);
}

/**
 * Remove a row.
 *
 * The database cascades a row's columns and their blocks, so an orphan block is
 * impossible whatever this function does. What it decides is whether the
 * cascade is allowed to RUN: a row still holding blocks is refused unless the
 * caller says `force`, because the cascade is silent and the blocks are
 * somebody's work.
 */
export async function deleteEntryRow(
  entryId: string,
  rowId: string,
  access: AdminAccess,
  opts: { force?: boolean } = {},
  actorId: string | null = null,
): Promise<void> {
  await requireLayoutEnabledEntry(entryId, access);
  const row = await requireRowOfEntry(entryId, rowId);

  const occupied = await countBlocksInColumns(row.columns.map((column) => column.id));
  if (occupied > 0 && !opts.force) {
    throw new BadRequestError({
      messageKey: "layout.row_not_empty",
      params: { rowId, blocks: occupied },
    });
  }

  // Read before the cascade takes them: the entry's versions do not hold blocks,
  // so the audit row is the only place they can be read, or rebuilt, from (#263).
  const destroyed = blocksUnder(rowId, await listLayoutByEntry(entryId));
  await removeRow(rowId);
  // The blocks that went with the row held references and attachments (F-398).
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await bustContentPagesForEntry(entryId);
  await recordAudit({
    actorId,
    action: AuditAction.EntryRowWrite,
    targetType: AuditTargetType.Entry,
    targetId: entryId,
    metadata: {
      operation: "delete",
      rowId,
      blocks: occupied,
      forced: opts.force === true,
      shape: row.shape,
      sortOrder: row.sortOrder,
      destroyed,
    },
  });
}

/**
 * The blocks a row's removal takes, those of the rows nested in them included,
 * as `entry_block.write` records one: what an editor wrote on a page of the
 * instance, which no erasure reaches in the block either (`EntryBlock` holds no
 * personal data, and a picture in it is its asset's id and the alt text typed for
 * it, never the file's name).
 */
function blocksUnder(rowId: string, rows: readonly RowWithColumns[]): Prisma.InputJsonObject[] {
  const found: Prisma.InputJsonObject[] = [];
  const row = rows.find((candidate) => candidate.id === rowId);
  for (const [column, { blocks }] of (row?.columns ?? []).entries()) {
    for (const block of blocks) {
      found.push({
        blockId: block.id,
        blockTypeId: block.blockTypeId,
        rowId,
        column,
        sortOrder: block.sortOrder,
        requiresEntitlement: block.requiresEntitlement,
        visibleFrom: block.visibleFrom?.toISOString() ?? null,
        visibleUntil: block.visibleUntil?.toISOString() ?? null,
        data: block.data,
      });
      for (const nested of rows.filter((candidate) => candidate.parentBlockId === block.id)) {
        found.push(...blocksUnder(nested.id, rows));
      }
    }
  }
  return found;
}

/**
 * The block a nested row will hang from, having established it may hold one.
 *
 * Three things have to be true, and each is a different mistake: the block is
 * on this entry, its TYPE is declared a container (D46.1 — "any block may
 * contain any block" makes every block type in the instance a container an
 * editor can nest into by accident), and it does not already sit too deep.
 *
 * The depth arithmetic is the whole cycle argument: a new row's depth is one
 * more than the row its parent block sits in, and it is refused above the cap.
 * Because depth strictly increases, no chain of parents can reach back to where
 * it started — a cycle is not guarded against, it is unrepresentable.
 */
async function requireContainerBlock(
  entryId: string,
  blockId: string,
): Promise<{ blockId: string; depth: number }> {
  const block = await findBlockById(blockId);
  if (!block || block.parentEntryId !== entryId) {
    throw new NotFoundError({ messageKey: "block.not_found" });
  }

  const type = await findContentTypeById(block.blockTypeId);
  if (!readContentTypeConfig(type?.config).layout?.container) {
    throw new BadRequestError({
      messageKey: "layout.block_type_not_a_container",
      params: { blockType: type?.key ?? block.blockTypeId },
    });
  }

  const column = await findColumnById(block.columnId);
  if (!column) throw new NotFoundError({ messageKey: "layout.column_not_found" });
  const depth = column.row.depth + 1;
  assertWithinNestingCap(depth);
  return { blockId, depth };
}

async function requireRowOfEntry(entryId: string, rowId: string): Promise<RowWithColumns> {
  const row = await findRowById(rowId);
  if (!row || row.parentEntryId !== entryId) {
    throw new NotFoundError({ messageKey: "layout.row_not_found" });
  }
  return row;
}

/** The shape's widths, or a refusal naming the shape the caller asked for. */
function requireShape(shape: string): readonly number[] {
  if (!isRowShape(shape)) {
    throw new BadRequestError({ messageKey: "layout.shape_unknown", params: { shape } });
  }
  return widthsOf(shape)!;
}
