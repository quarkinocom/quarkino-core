import { prisma } from "../../../database/prisma.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { findEntryById } from "../../../repositories/content/entry.repository.js";
import { findContentTypeById } from "../../../repositories/content/content-type.repository.js";
import { readContentTypeConfig } from "../../../models/content/content-relations.config.js";
import {
  copyRowIntoLevel,
  findRowById,
  LayoutVersionConflict,
  type RowCopySpec,
  type RowWithColumns,
} from "../../../repositories/content/entry-layout.repository.js";
import { requireBlockType, validateBlockData } from "../entry-block-admin.service.js";
import { syncEntryReferences } from "../reference.service.js";
import { syncEntryAttachments } from "../attachment-mirror.js";
import { bustContentPagesForEntry } from "../content-page.service.js";
import { MAX_NESTING_DEPTH } from "./layout-guards.js";
import { requireLayoutEnabledEntry } from "./layout-admin.service.js";
import type { Viewer } from "../../authz/visibility.js";
import type { OrgScope } from "../../authz/scope.js";
import { whereForOrg } from "../../authz/scope.js";
import { mayViewRecord, SYSTEM_VIEWER } from "../../authz/visibility.js";

/**
 * Copy a row from one page to another (M52 T52.9, #482).
 *
 * Narrower than a template and what editors ask for once templates exist: "put
 * that comparison table on this page too".
 *
 * ## A DEEP copy, and the shared-instance question is somebody else's
 *
 * The copy is independent from the moment it is written — new row, new columns,
 * new blocks, new ids, and block data carried by VALUE. Editing either side
 * leaves the other byte-identical, which is M46's deliberate one-time-copy
 * semantics (T46.2a). A live link between two pages is a real feature and a
 * different one; **#474 exists to consider it separately**, and introducing it
 * here as a side effect of a copy button would be deciding that issue by
 * accident.
 *
 * `RowCopySpec` is what makes that structural rather than careful: it has no
 * field that could hold a source id, so there is nothing for the writer to
 * forget to strip.
 *
 * ## Everything is checked before anything is written
 *
 * Both entries, the nesting depth, and every block's type AND data — the data
 * against the DESTINATION's organisation, which is the check that cannot be
 * skipped by assuming two pages are alike. A refusal therefore leaves the
 * target exactly as it was, rather than partway through a paste.
 *
 * ## The refusal never distinguishes "not yours" from "not there"
 *
 * A source the caller may not read and a source id that never existed get the
 * same 404. Otherwise the endpoint answers "does a row with this id exist on
 * some page you cannot see", which is a question a copy button has no business
 * answering.
 */

export interface RowCopyActor {
  organizationId: string;
  orgScope: OrgScope;
  viewer: Viewer;
  id: string | null;
}

export interface RowCopyResult {
  rowId: string;
  rowsCreated: number;
  blocksCreated: number;
}

/**
 * An entry this actor may reach, or `null`.
 *
 * Organisation narrowing and per-entry visibility, both — they are different
 * rules and a caller can fail either one. `null` rather than a throw, so the
 * two call sites below can each turn it into the refusal that suits them
 * without the answer depending on which side of the copy it came from.
 */
async function reachable(entryId: string, actor: RowCopyActor) {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  if (!entry) return null;
  const narrowing = whereForOrg(actor.orgScope, actor.organizationId);
  const scoped = await prisma.entry.findFirst({
    where: { id: entryId, ...narrowing },
    select: { id: true },
  });
  if (!scoped) return null;
  if (!mayViewRecord(actor.viewer, entry.visibleToRoleIds)) return null;
  return entry;
}

export async function copyRowToEntry(
  targetEntryId: string,
  body: { sourceRowId: string; version: string; position?: number; targetBlockId?: string },
  actor: RowCopyActor,
): Promise<RowCopyResult> {
  // The DESTINATION first. A caller who may not write here learns nothing about
  // the source at all — not even that it was looked for.
  const target = await reachable(targetEntryId, actor);
  if (!target) throw new NotFoundError({ messageKey: "entry.not_found" });
  await requireLayoutEnabledEntry(targetEntryId, actor);

  const version = new Date(body.version);
  if (Number.isNaN(version.getTime())) {
    // Defence in depth, and it carries its `{value}` (#968). The body schema
    // declares `format: "date-time"`, so AJV refuses a malformed version first
    // and this is unreachable today — but a guard whose message renders as
    // "“{value}” is not a version…" the day the schema relaxes is a guard that
    // was never finished, and the cost of finishing it is one parameter.
    throw new BadRequestError({
      messageKey: "layout.version_invalid",
      params: { value: body.version },
    });
  }

  const source = await findRowById(body.sourceRowId);
  // The same answer for "no such row" and "a row on a page you may not read".
  const sourceEntry = source ? await reachable(source.parentEntryId, actor) : null;
  if (!source || !sourceEntry) {
    throw new NotFoundError({ messageKey: "layout.row_not_found" });
  }

  // Where in the destination, and how deep that is.
  let parentBlockId: string | null = null;
  let depth = 0;
  if (body.targetBlockId) {
    // Addressed through `parentEntryId`, not fetched by id and compared
    // afterwards: an `EntryBlock` inherits its organisation from its entry, so
    // the parent IS the narrowing, and putting it in the WHERE means the query
    // can never return a row the check would then have to reject.
    const block = await prisma.entryBlock.findFirst({
      where: { id: body.targetBlockId, parentEntryId: targetEntryId },
      select: {
        id: true,
        blockTypeId: true,
        column: { select: { row: { select: { depth: true } } } },
      },
    });
    // A block id from another page is the same answer as a made-up one.
    if (!block) throw new NotFoundError({ messageKey: "block.not_found" });
    const blockType = await findContentTypeById(block.blockTypeId);
    if (!readContentTypeConfig(blockType?.config).layout?.container) {
      throw new BadRequestError({
        messageKey: "layout.block_type_not_a_container",
        params: { blockType: blockType?.name ?? blockType?.key ?? block.blockTypeId },
      });
    }
    parentBlockId = block.id;
    depth = block.column.row.depth + 1;
  }

  // AC 9 — the source's own nesting is added to the destination's, because the
  // row lands WITH its contents. Checking only where the row goes would let a
  // container row be pasted inside a container and produce a page M46 refuses
  // to let anybody build directly.
  const wouldBe = depth + (await carriedDepth(source));
  if (wouldBe > MAX_NESTING_DEPTH) {
    throw new BadRequestError({
      messageKey: "layout.nesting_too_deep",
      // `depth` as well as `max`: the sentence says "…and this would be
      // {depth}", and an operator who is told the cap without being told what
      // they asked for cannot tell a one-level mistake from a five-level one.
      params: { max: MAX_NESTING_DEPTH, depth: wouldBe },
    });
  }

  const spec = await specFor(source, target.organizationId);

  // The version claim, translated the way every other rearrangement translates
  // it (AC 8). Narrower than `runRearrangement` next door on purpose: that one
  // turns EVERY remaining error into `layout.arrangement_mismatch`, which is
  // right for a reorder — where the only other way to fail is an id set that
  // does not match the level — and wrong here, where the same transaction also
  // writes rows and blocks and a genuine database failure would be reported to
  // the editor as their own bad input.
  let written;
  try {
    written = await copyRowIntoLevel(
      targetEntryId,
      parentBlockId,
      spec,
      body.position ?? null,
      version,
    );
  } catch (error) {
    if (error instanceof LayoutVersionConflict) {
      throw new ConflictError({ messageKey: "layout.rearrangement_conflict" });
    }
    throw error;
  }

  // The derived mirrors, on the DESTINATION only. The source is untouched by
  // construction — nothing above writes to it — and re-syncing it would be a
  // write on a page the caller may only be able to read.
  await syncEntryReferences(targetEntryId);
  await syncEntryAttachments(targetEntryId);
  await bustContentPagesForEntry(targetEntryId);

  // 🗄️ Where this row came from (AC 7).
  //
  // The audit log rather than M37's `ChangeRecord`, and the reason is what M37
  // tracks: `ChangeRecord` records COLUMN changes on a tracked model, and a row
  // copy changes no tracked column on `Entry` — the composition lives in its
  // own tables. So a `captureChange` here would write nothing, and the question
  // "where did this row come from" would have no answer at all. The audit row
  // carries the source entry AND the source row, which is what makes it
  // answerable six months later; it is the same instrument
  // `entry-duplicate.service.ts` uses for a duplicate's provenance.
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.LayoutRowCopied,
    targetType: AuditTargetType.Entry,
    targetId: targetEntryId,
    metadata: {
      sourceEntryId: sourceEntry.id,
      sourceRowId: source.id,
      rowId: written.rowId,
      rowsCreated: written.rowsCreated,
      blocksCreated: written.blocksCreated,
      ...(parentBlockId ? { targetBlockId: parentBlockId } : {}),
    },
    organizationId: actor.organizationId,
  });

  return written;
}

/**
 * How many levels of rows this row CARRIES — 0 for a plain row, 1 for one whose
 * blocks contain rows of their own.
 *
 * A query rather than a walk over what is already loaded: `RowWithColumns`
 * includes the blocks but not the rows nested under them, so counting from
 * memory would answer 0 for exactly the row this check exists to refuse.
 */
async function carriedDepth(row: RowWithColumns): Promise<number> {
  const blockIds = row.columns.flatMap((column) => column.blocks.map((block) => block.id));
  if (blockIds.length === 0) return 0;
  const nested = await prisma.entryRow.count({
    // `parentEntryId` as well as the block ids: an `EntryRow` is scoped through
    // its entry, and the entry here is the one `reachable` already authorised.
    where: { parentEntryId: row.parentEntryId, parentBlockId: { in: blockIds } },
  });
  // M46 caps nesting at one level, so a source row carries at most one layer
  // and this is a bounded question rather than a recursive one.
  return nested > 0 ? 1 : 0;
}

/**
 * The source row reduced to a spec, with every block revalidated AT THE
 * DESTINATION.
 *
 * Revalidated rather than trusted: the stored values were validated against the
 * source's organisation, and an asset or reference that is legitimate there can
 * be another tenant's here. A copy that wrote them anyway would put a value on
 * a page that the ordinary block editor would have refused (AC 3).
 */
async function specFor(row: RowWithColumns, organizationId: string): Promise<RowCopySpec> {
  const columns = [];
  for (const column of row.columns) {
    const blocks = [];
    for (const block of column.blocks) {
      // Named in the refusal, per AC 3 — an operator meeting "that block cannot
      // go there" needs to know which of the eight it was.
      const blockType = await requireBlockType(block.blockTypeId);
      const data = await validateBlockData(
        blockType,
        (block.data ?? {}) as Record<string, unknown>,
        organizationId,
      );
      const nested = await prisma.entryRow.findMany({
        where: { parentEntryId: row.parentEntryId, parentBlockId: block.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        include: {
          columns: {
            orderBy: { sortOrder: "asc" },
            include: { blocks: { orderBy: { sortOrder: "asc" } } },
          },
        },
      });
      blocks.push({
        blockTypeId: block.blockTypeId,
        data,
        requiresEntitlement: block.requiresEntitlement,
        visibleFrom: block.visibleFrom,
        visibleUntil: block.visibleUntil,
        nested: await Promise.all(nested.map((r) => specFor(r, organizationId))),
      });
    }
    columns.push({ width: column.width, blocks });
  }
  return { shape: row.shape, columns };
}
