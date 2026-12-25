import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import type { BlockVisibilityInput } from "../../repositories/content/entry-block.repository.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import {
  addBlock,
  findBlockById,
  removeBlock,
  reorderBlocks,
  updateBlockData,
} from "../../repositories/content/entry-block.repository.js";
import {
  contentValidationContext,
  validateContentData,
  type ContentWriteAccess,
} from "./field-validation.js";
import { unwritableFieldsForActor, withheldFieldsForActor } from "./entry-field-access.js";
import { resolveFields } from "./entry-mappers.js";
import { getEntryForAdmin } from "./entry-admin.service.js";
import { syncEntryReferences } from "./reference.service.js";
import { syncEntryAttachments } from "./attachment-mirror.js";
import {
  countRowsUnderBlocks,
  findColumnById,
} from "../../repositories/content/entry-layout.repository.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { EntryDTO } from "../../models/content/content-entry.types.js";

/** Guardrail against a pathologically large composition. */
const MAX_BLOCKS_PER_ENTRY = 50;

/**
 * The validation context, bound to the acting organisation (M33 T33.5b).
 *
 * A function rather than a constant because `resolveAssetKinds` now narrows: an
 * admin in one organisation attaching another's asset id is REFUSED at write
 * time rather than validated and rendered later. `resolveReferenceTypes` stays
 * unnarrowed — it maps an id to a type key and exposes no content, which is the
 * exemption T33.3c already recorded for it.
 */

/**
 * The entry, narrowed by the caller (#1062).
 *
 * The block surface is four more by-id writes on an entry, and none of them
 * narrowed — found by the compiler when `getEntryForAdmin` stopped accepting a
 * call without a access, rather than by anybody looking.
 */
async function requireEntry(entryId: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  return entry;
}

/**
 * The block type, having established it is a real, active BLOCK type.
 *
 * Exported for the row copy (M52 T52.9), which has to ask the same question of
 * every block it is about to write at a destination. A second copy of the rule
 * would be a second place "what counts as a usable block type" is decided, and
 * the two would agree until one of them was changed.
 */
export async function requireBlockType(blockTypeId: string): Promise<ContentTypeWithFields> {
  const type = await findContentTypeById(blockTypeId);
  if (!type || type.kind !== "BLOCK" || !type.isActive) {
    throw new BadRequestError({ messageKey: "block.type_invalid" });
  }
  return type;
}

/**
 * A block's data, validated against its type IN A GIVEN ORGANISATION.
 *
 * Exported for the same reason as {@link requireBlockType}. The organisation
 * matters and is the reason the row copy cannot simply trust the source's
 * stored values: an asset id that is valid on the source's page is refused at a
 * destination in another tenant, and the copy must find that out before it
 * writes anything.
 */
export async function validateBlockData(
  blockType: ContentTypeWithFields,
  data: Record<string, unknown>,
  organizationId: string,
  /** 🔒 Who is writing, and what the block holds now — as for an entry (M58 T58.3). */
  access: ContentWriteAccess = {},
): Promise<Prisma.InputJsonValue> {
  const { values, errors } = await validateContentData(
    resolveFields(blockType),
    data,
    contentValidationContext(organizationId),
    access,
  );
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
  return values as Prisma.InputJsonValue;
}

/**
 * The visibility columns a write is actually setting (M63 T63.3, #475).
 *
 * `undefined` is not the same as `null` here and the difference is the point: a
 * PATCH that omits `visibleUntil` must leave the schedule alone, and one that
 * sends `null` must clear it. Picking the keys out rather than spreading the
 * body is also what keeps `data` from carrying a fourth column by accident.
 *
 * The window is checked here rather than at the schema, because "until before
 * from" is a relationship between two fields and #530's per-part validation is
 * about each field on its own. A backwards window is a block nobody will ever
 * see, which is somebody's mistake rather than somebody's intent.
 */
function visibilityOf(
  body: BlockVisibilityInput,
  /** What the block holds now, for an update: the period is judged on the merged dates (F-373). */
  stored?: { visibleFrom: Date | null; visibleUntil: Date | null },
): BlockVisibilityInput {
  const out: BlockVisibilityInput = {};
  if (body.requiresEntitlement !== undefined) out.requiresEntitlement = body.requiresEntitlement;
  if (body.visibleFrom !== undefined) out.visibleFrom = body.visibleFrom;
  if (body.visibleUntil !== undefined) out.visibleUntil = body.visibleUntil;
  const from = (out.visibleFrom !== undefined ? out.visibleFrom : stored?.visibleFrom) ?? null;
  const until = (out.visibleUntil !== undefined ? out.visibleUntil : stored?.visibleUntil) ?? null;
  if (from !== null && until !== null && until <= from) {
    throw new BadRequestError({ messageKey: "block.window_backwards" });
  }
  return out;
}

/**
 * One audit row for a write on a page's blocks (F-374), with the entry id and the
 * data before and after. Blocks stay outside the entry's version snapshot (a
 * stated scope of versioning), so this row is what answers "who changed that
 * block"; it is not a rollback.
 */
async function auditBlock(
  actorId: string | null,
  entryId: string,
  blockId: string | null,
  operation: "create" | "update" | "delete" | "reorder",
  before: unknown,
  after: unknown,
): Promise<void> {
  await recordAudit({
    actorId,
    action: AuditAction.EntryBlockWrite,
    targetType: AuditTargetType.Entry,
    targetId: entryId,
    metadata: JSON.parse(
      JSON.stringify({ operation, blockId, before, after }),
    ) as Prisma.InputJsonObject,
  });
}

export async function addBlockToEntry(
  entryId: string,
  body: {
    blockTypeId: string;
    data: Record<string, unknown>;
    columnId?: string;
  } & BlockVisibilityInput,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<EntryDTO> {
  const entry = await requireEntry(entryId, access);

  // Blocks compose a page/landing, not another block.
  const parentType = await findContentTypeById(entry.contentTypeId);
  if (parentType?.kind === "BLOCK") {
    throw new BadRequestError({ messageKey: "block.no_nesting" });
  }
  if (entry.blocks.length >= MAX_BLOCKS_PER_ENTRY) {
    throw new BadRequestError({
      messageKey: "block.too_many",
      params: { max: MAX_BLOCKS_PER_ENTRY },
    });
  }

  const blockType = await requireBlockType(body.blockTypeId);
  const values = await validateBlockData(blockType, body.data, entry.organizationId);
  const columnId = body.columnId ? await requireColumnOfEntry(entryId, body.columnId) : undefined;
  const created = await addBlock(entryId, {
    blockTypeId: body.blockTypeId,
    data: values,
    columnId,
    ...visibilityOf(body),
  });
  await auditBlock(actorId, entryId, created.id, "create", null, values);
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await bustContentPagesForEntry(entryId);
  return getEntryForAdmin(entryId, access);
}

/**
 * The column, having established it belongs to THIS entry's composition.
 *
 * A column id names a place on a page, and a caller who supplies one from
 * another entry is either confused or probing. Either way the answer is the
 * same as for a block that is not on the entry: it does not exist here.
 */
async function requireColumnOfEntry(entryId: string, columnId: string): Promise<string> {
  const column = await findColumnById(columnId);
  if (!column || column.row.parentEntryId !== entryId) {
    throw new NotFoundError({ messageKey: "layout.column_not_found" });
  }
  return column.id;
}

async function requireBlockOfEntry(entryId: string, blockId: string, access: AdminAccess) {
  // The ENTRY first: a block is addressed through its parent, and the parent is
  // what carries the organisation. Checking `parentEntryId` alone proved only
  // that the block belongs to the id in the URL, never that the URL's entry was
  // one this caller may touch.
  const entry = await requireEntry(entryId, access);
  const block = await findBlockById(blockId);
  if (!block || block.parentEntryId !== entryId) {
    throw new NotFoundError({ messageKey: "block.not_found" });
  }
  return { block, entry };
}

export async function updateEntryBlock(
  entryId: string,
  blockId: string,
  body: { data: Record<string, unknown> } & BlockVisibilityInput,
  access: AdminAccess,
  /** Who is saving. A null actor is a system path and holds every field. */
  actorId: string | null,
): Promise<EntryDTO> {
  const { block, entry } = await requireBlockOfEntry(entryId, blockId, access);
  const blockType = await requireBlockType(block.blockTypeId);
  // 🔴 F-181. The editor was handed the block with the fields they may not read
  // removed (by name, from the entry type's own list, and from the block type's
  // permissions), and sends back what they were given — so what they did not
  // see must be carried forward from the stored block, not replaced by its
  // absence. Both sets are held, because the read withholds by the first and
  // the block type declares the second.
  const unwritable = new Set([
    ...(await unwritableFieldsForActor(blockType.id, actorId, access.organizationId)),
    ...(await withheldFieldsForActor(entry.contentTypeId, actorId, access.organizationId)),
  ]);
  // The entry's own organisation (F-051): a block's file is checked as the
  // entry's other fields are, not against the root's library.
  const values = await validateBlockData(blockType, body.data, entry.organizationId, {
    unwritable,
    stored: (block.data ?? {}) as Prisma.InputJsonObject,
  });
  await updateBlockData(
    blockId,
    values,
    visibilityOf(body, { visibleFrom: block.visibleFrom, visibleUntil: block.visibleUntil }),
  );
  await auditBlock(actorId, entryId, blockId, "update", block.data, values);
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await bustContentPagesForEntry(entryId);
  return getEntryForAdmin(entryId, access);
}

/**
 * Remove a block.
 *
 * A container block's nested rows cascade with it at the database level, so an
 * orphan row is impossible whatever this does (T46.1b AC3). What it decides is
 * whether the cascade may RUN: a block that still contains rows is refused
 * unless the caller confirms, because the cascade is silent and those rows hold
 * somebody's work. Same shape as removing a row that still holds blocks, and as
 * M36's asset delete before both of them.
 */
export async function removeEntryBlock(
  entryId: string,
  blockId: string,
  access: AdminAccess,
  opts: { force?: boolean } = {},
  actorId: string | null = null,
): Promise<EntryDTO> {
  const { block } = await requireBlockOfEntry(entryId, blockId, access);

  const nested = await countRowsUnderBlocks([blockId]);
  if (nested > 0 && !opts.force) {
    throw new BadRequestError({
      messageKey: "layout.block_contains_rows",
      params: { blockId, rows: nested },
    });
  }

  await removeBlock(blockId);
  await auditBlock(actorId, entryId, blockId, "delete", block.data, null);
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await bustContentPagesForEntry(entryId);
  return getEntryForAdmin(entryId, access);
}

export async function reorderEntryBlocks(
  entryId: string,
  blockIds: string[],
  access: AdminAccess,
  actorId: string | null = null,
): Promise<EntryDTO> {
  await requireEntry(entryId, access);
  // 🔴 This used to be `try { … } catch { throw BadRequestError }` — a catch-all
  // that reported a genuine database failure to the editor as their own bad
  // input. The repository throws a typed refusal now (#975), so there is
  // nothing left here to convert.
  await reorderBlocks(entryId, blockIds);
  await auditBlock(actorId, entryId, null, "reorder", null, { blockIds });
  await bustContentPagesForEntry(entryId);
  return getEntryForAdmin(entryId, access);
}
