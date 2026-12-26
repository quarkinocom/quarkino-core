import { findContentTypeById } from "../../../repositories/content/content-type.repository.js";
import { findAssetKinds } from "../../../repositories/media/asset.repository.js";
import { findEntryTypeKeys } from "../../../repositories/content/entry.repository.js";
import {
  createTemplate,
  findTemplateById,
  listTemplates,
  softDeleteTemplate,
  templateKeyTaken,
  updateTemplateScalars,
  type TemplateFilters,
  type TemplateRowInput,
  type TemplateWithStructure,
} from "../../../repositories/content/layout-template.repository.js";
import {
  listLayoutByEntry,
  writeTemplateRows,
  type RowCopySpec,
} from "../../../repositories/content/entry-layout.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { ROOT_ORGANIZATION_ID } from "../../organization/constants.js";
import { validateContentData } from "../field-validation.js";
import { resolveFields } from "../entry-mappers.js";
import { bustContentPagesForEntry } from "../content-page.service.js";
import { syncEntryReferences } from "../reference.service.js";
import { syncEntryAttachments } from "../attachment-mirror.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { layoutEnabledFor } from "./layout-view.js";
import { assertRowsFit, requireLayoutEnabledEntry } from "./layout-admin.service.js";
import type { AdminAccess } from "../../authz/admin-access.js";
import { isRowShape, widthsOf } from "./row-shapes.js";
import { listDateContext } from "../../settings/report-settings.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../../authz/org-reach.js";

/**
 * A layout template has no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`.
 */
export const LAYOUT_TEMPLATES_ARE_THE_INSTANCES = "layout.templates_are_the_instances";

/**
 * Layout templates (M46 T46.2a, T46.2b).
 *
 * ## Applying is a ONE-TIME COPY, and that is the whole contract
 *
 * A live-linked template is the superficially better design — edit it once and
 * every page updates — and it means an edit to a template silently restructures
 * published pages, including ones nobody has looked at in a year. `applyToEntry`
 * therefore reads the template and WRITES new rows; nothing links the result
 * back. AC2's assertion (edit the template, the page is unchanged) is the one a
 * live-linked implementation would fail, which is why it is worth stating twice.
 *
 * ## Applying over an existing composition is refused unless the caller says which
 *
 * D46.2. Both append and replace are defensible, which is exactly why neither
 * may be the silent one. Without `mode`, a page that already has blocks is
 * refused with a keyed error naming how many are in the way — the same shape
 * M36 settled for deleting an attached asset, because it is the same question.
 */

/** How many rows a template may hold, matching the composition's own cap. */
const MAX_TEMPLATE_ROWS = 50;

export interface AppliedTemplate {
  rowsCreated: number;
  blocksCreated: number;
  /** What actually happened to what was already there — stated, never inferred. */
  mode: "empty" | "append" | "replace";
  replacedRows: number;
  replacedBlocks: number;
}

export async function getTemplate(id: string): Promise<TemplateWithStructure> {
  const template = await findTemplateById(id);
  if (!template) throw new NotFoundError({ messageKey: "layout.template_not_found" });
  return template;
}

export async function listLayoutTemplates(query: ListQueryInput & TemplateFilters) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  return listTemplates(query, query, dateContext);
}

export interface TemplateRowSpec {
  shape: string;
  columns?: { blocks?: { blockTypeId: string; data?: Record<string, unknown> }[] }[];
}

export async function createLayoutTemplate(
  body: {
    key: string;
    name: string;
    description?: string | null;
    contentTypeId?: string | null;
    rows?: TemplateRowSpec[];
  },
  opts: { isSeeded?: boolean } = {},
  reach: OrgReach,
): Promise<TemplateWithStructure> {
  assertSpeaksForTheInstance(reach, LAYOUT_TEMPLATES_ARE_THE_INSTANCES);
  await requireApplicableType(body.contentTypeId ?? null);
  // Taken means taken, soft-deleted rows included: the key is unique in the
  // DATABASE, so reusing a deleted preset's key would fail on the insert with a
  // constraint error rather than a message anybody can act on.
  // 🔴 A `ConflictError`, not a `BadRequestError` (#977). The sibling
  // `createContentTypeDef` answers 409 for the same failure, and 409 is what a
  // client retries differently: "that key is taken, suggest another" rather
  // than "the request is malformed, show the field errors". The pre-check and
  // its message stay — they are the better half of this, for the reason above.
  if (await templateKeyTaken(body.key)) {
    throw new ConflictError({
      messageKey: "layout.template_key_taken",
      params: { key: body.key },
    });
  }
  const rows = await resolveRows(body.rows ?? []);
  try {
    return await createTemplate(
      {
        key: body.key,
        name: body.name,
        description: body.description ?? null,
        contentTypeId: body.contentTypeId ?? null,
      },
      rows,
      opts,
    );
  } catch (error) {
    // F-355: the check above is a read, and two creates can both pass it. The
    // unique index decides, and the loser is told the key is taken.
    if (isUniqueViolation(error)) {
      throw new ConflictError({
        messageKey: "layout.template_key_taken",
        params: { key: body.key },
      });
    }
    throw error;
  }
}

export async function updateLayoutTemplate(
  id: string,
  body: { name?: string; description?: string | null; contentTypeId?: string | null },
  reach: OrgReach,
): Promise<TemplateWithStructure> {
  assertSpeaksForTheInstance(reach, LAYOUT_TEMPLATES_ARE_THE_INSTANCES);
  await getTemplate(id);
  if (body.contentTypeId !== undefined) await requireApplicableType(body.contentTypeId);
  return updateTemplateScalars(id, body);
}

/** Answers the template that was deleted, for the audit to name. */
export async function deleteLayoutTemplate(
  id: string,
  reach: OrgReach,
): Promise<TemplateWithStructure> {
  assertSpeaksForTheInstance(reach, LAYOUT_TEMPLATES_ARE_THE_INSTANCES);
  const template = await getTemplate(id);
  await softDeleteTemplate(id);
  return template;
}

/**
 * Capture a page's structure as a template (T46.2b).
 *
 * Structure only unless the caller asks otherwise. An editor builds the shape
 * first and recognises it as reusable second, and at that moment the page is
 * full of real copy — carrying it by default would put somebody's words into a
 * reusable artefact, where the next person to apply the template finds them.
 */
export async function captureTemplateFromEntry(
  body: {
    entryId: string;
    key: string;
    name: string;
    description?: string | null;
  },
  access: AdminAccess,
  reach: OrgReach,
): Promise<TemplateWithStructure> {
  assertSpeaksForTheInstance(reach, LAYOUT_TEMPLATES_ARE_THE_INSTANCES);
  const entry = await requireLayoutEnabledEntry(body.entryId, access);
  const rows = await listLayoutByEntry(body.entryId);

  const specs: TemplateRowSpec[] = rows
    .filter((row) => row.depth === 0)
    .map((row) => ({
      shape: row.shape,
      columns: row.columns.map((column) => ({
        blocks: column.blocks.map((block) => ({
          blockTypeId: block.blockTypeId,
        })),
      })),
    }));

  return createLayoutTemplate(
    {
      key: body.key,
      name: body.name,
      description: body.description ?? null,
      contentTypeId: entry.contentTypeId,
      rows: specs,
    },
    {},
    reach,
  );
}

/**
 * Apply a template to an entry, as a one-time copy.
 *
 * The `mode` decision (D46.2) happens before anything is written, so a refusal
 * leaves the page exactly as it was rather than partway through a replace.
 */
export async function applyTemplateToEntry(
  entryId: string,
  templateId: string,
  mode: "append" | "replace" | undefined,
  access: AdminAccess,
): Promise<AppliedTemplate> {
  const entry = await requireLayoutEnabledEntry(entryId, access);
  const template = await getTemplate(templateId);

  if (template.contentTypeId && template.contentTypeId !== entry.contentTypeId) {
    throw new BadRequestError({
      messageKey: "layout.template_not_applicable",
      params: { template: template.key },
    });
  }

  // F-352: a block type that was fine when the template was saved may be
  // retired, or no longer a block, since. Judged before anything is written, as
  // placing the block by hand would. The defaults were validated at save and are
  // not re-judged here: a template that stopped applying because a field of its
  // block type gained a rule would be a refusal nobody can act on from here.
  for (const row of template.rows) {
    for (const column of row.columns) {
      for (const block of column.blocks) {
        await assertBlockTypeUsable(block.blockTypeId);
      }
    }
  }

  const existing = await listLayoutByEntry(entryId);
  const existingBlocks = existing.reduce(
    (total, row) => total + row.columns.reduce((n, column) => n + column.blocks.length, 0),
    0,
  );

  // Nothing to destroy and nothing to disambiguate (AC10).
  const effective: AppliedTemplate["mode"] =
    existing.length === 0 ? "empty" : requireMode(mode, existingBlocks, existing.length);

  // The limit a row added by hand meets (#349): over it, the page refused every
  // further change that adds one. Nested rows count, as they do there.
  assertRowsFit((effective === "append" ? existing.length : 0) + template.rows.length);

  const replacedRows = effective === "replace" ? existing.length : 0;
  const replacedBlocks = effective === "replace" ? existingBlocks : 0;

  // One transaction for the delete and the whole copy, at every depth (F-182).
  const { rowsCreated, blocksCreated } = await writeTemplateRows(
    entryId,
    specsOfTemplate(template),
    effective === "replace",
  );

  if (effective === "replace") {
    // Audited in the same shape as `media.force_deleted`, because it destroys
    // authored work and "somebody applied a template" does not say that. After
    // the write, so a replace that failed is not recorded as one that happened.
    await recordAudit({
      action: AuditAction.LayoutReplaced,
      targetType: AuditTargetType.Entry,
      targetId: entryId,
      metadata: {
        templateKey: template.key,
        discardedRows: replacedRows,
        discardedBlocks: replacedBlocks,
      },
    });
  }

  // What the discarded blocks pointed at, and what the copied ones point at now.
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await bustContentPagesForEntry(entryId);
  return { rowsCreated, blocksCreated, mode: effective, replacedRows, replacedBlocks };
}

// ---------------------------------------------------------------------

/**
 * A template's structure as the copy the page is written from: the top-level rows,
 * and under each block the rows whose `parentBlockId` names it, to any depth.
 *
 * The template stores its rows flat, as the page does, so the tree is rebuilt
 * from `parentBlockId`. The default data is COPIED (never referenced), and a
 * block starts with no entitlement and no schedule.
 */
function specsOfTemplate(template: TemplateWithStructure): RowCopySpec[] {
  const nestedUnder = new Map<string, TemplateWithStructure["rows"]>();
  for (const row of template.rows) {
    if (row.parentBlockId === null) continue;
    nestedUnder.set(row.parentBlockId, [...(nestedUnder.get(row.parentBlockId) ?? []), row]);
  }
  const specOf = (row: TemplateWithStructure["rows"][number]): RowCopySpec => ({
    shape: row.shape,
    columns: row.columns.map((column) => ({
      width: column.width,
      blocks: column.blocks.map((block) => ({
        blockTypeId: block.blockTypeId,
        data: block.data ?? {},
        requiresEntitlement: null,
        visibleFrom: null,
        visibleUntil: null,
        nested: (nestedUnder.get(block.id) ?? []).map(specOf),
      })),
    })),
  });
  return template.rows.filter((row) => row.parentBlockId === null).map(specOf);
}

/** Absent `mode` over an existing composition is a refusal, not a default (D46.2). */
function requireMode(
  mode: "append" | "replace" | undefined,
  blocks: number,
  rows: number,
): "append" | "replace" {
  if (!mode) {
    throw new BadRequestError({
      messageKey: "layout.template_mode_required",
      params: { blocks, rows },
    });
  }
  return mode;
}

/** The type a template applies to must exist and must actually have layout on. */
async function requireApplicableType(contentTypeId: string | null): Promise<void> {
  if (!contentTypeId) return;
  const type = await findContentTypeById(contentTypeId);
  // A type the caller NAMED in the body, so a 422 with the field rather than
  // the 400 this used to answer (#932, `docs/api-contract-standards.md` §1).
  // `content.type_not_found` is thrown eleven other times in this tree and
  // every one of them is a `NotFoundError` on a type the PATH addressed; this
  // was the only site on the other side of the split, answering a third way.
  if (!type) {
    throw new ValidationError(
      { contentTypeId: "content.type_not_found" },
      { messageKey: "content.type_not_found" },
    );
  }
  // F-602: the comment above always said "layout on", and the code checked only
  // that the type exists, so a template could be pinned to a type no entry of
  // which can be laid out, and could then never be applied.
  if (!layoutEnabledFor(type.config)) {
    throw new ValidationError(
      { contentTypeId: "layout.not_enabled" },
      { messageKey: "layout.not_enabled" },
    );
  }
}

/**
 * Turn the written rows into what the repository stores, validating as it goes.
 *
 * Default data is validated against its block type HERE, at save. Validating on
 * apply instead would mean a template that looks fine until the day somebody
 * uses it, and the person who finds out is not the person who made the mistake.
 */
async function resolveRows(rows: readonly TemplateRowSpec[]): Promise<TemplateRowInput[]> {
  if (rows.length > MAX_TEMPLATE_ROWS) {
    throw new BadRequestError({
      messageKey: "layout.too_many_rows",
      params: { max: MAX_TEMPLATE_ROWS },
    });
  }

  const out: TemplateRowInput[] = [];
  for (const row of rows) {
    if (!isRowShape(row.shape)) {
      throw new BadRequestError({
        messageKey: "layout.shape_unknown",
        params: { shape: row.shape },
      });
    }
    const widths = widthsOf(row.shape)!;
    if ((row.columns?.length ?? 0) > widths.length) {
      throw new BadRequestError({
        messageKey: "layout.row_column_count",
        params: {
          rowId: row.shape,
          shape: row.shape,
          expected: widths.length,
          actual: row.columns!.length,
        },
      });
    }

    const columns: TemplateRowInput["columns"] = [];
    for (const column of row.columns ?? []) {
      const blocks: TemplateRowInput["columns"][number]["blocks"] = [];
      for (const block of column.blocks ?? []) {
        blocks.push({
          blockTypeId: block.blockTypeId,
          // F-352: the block type is checked for EVERY block, with or without
          // default data. The check used to sit inside the default-data branch,
          // so a block that named no data skipped it, and applying the template
          // wrote it past the check that guards placing one by hand.
          data: await validateDefaults(block.blockTypeId, block.data),
        });
      }
      columns.push({ blocks });
    }
    out.push({ shape: row.shape, widths, columns });
  }
  return out;
}

/** Default data, validated against the block type it will be written as. */
async function assertBlockTypeUsable(blockTypeId: string) {
  const type = await findContentTypeById(blockTypeId);
  if (!type || type.kind !== "BLOCK" || !type.isActive) {
    throw new BadRequestError({ messageKey: "block.type_invalid" });
  }
  return type;
}

async function validateDefaults(
  blockTypeId: string,
  data: Record<string, unknown> | undefined | null,
): Promise<Prisma.InputJsonValue | null> {
  const type = await assertBlockTypeUsable(blockTypeId);
  if (data === undefined || data === null) return null;
  const { values, errors } = await validateContentData(resolveFields(type), data, {
    resolveReferenceTypes: findEntryTypeKeys,
    resolveAssetKinds: (ids: string[]) => findAssetKinds(ids, ROOT_ORGANIZATION_ID),
  });
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
  return values as Prisma.InputJsonValue;
}
