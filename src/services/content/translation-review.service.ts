import { prisma } from "../../database/prisma.js";
import { findSisterInLocale } from "../../repositories/content/entry.repository.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { collectTranslatable, toCollectSpecs } from "./translatable-entry.js";
import { clearMachineFields, machineFieldsOf, sourceDigest } from "./machine-origin.service.js";
import { memoryContextFor, storeApprovedUnit } from "./translation-memory.service.js";
import { recordAnswerVerdict } from "../automation/suggestion-quality.service.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { whereForOrg } from "../authz/scope.js";
import { whereFor, type Viewer } from "../authz/visibility.js";
import { logger } from "../../lib/logger.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";

/**
 * Human review of machine translations (M61 T61.7, #453).
 *
 * ## The review state is the one the workflow already has (AC 1)
 *
 * A machine translation is a DRAFT carrying MACHINE origin rows — that IS the
 * "needs review" state, derived, never stored. No new `EntryStatus` value, no
 * `reviewStatus` column: the queue below is a query over what D45.3 already
 * records, and approving DELETES the rows, which is exactly what a human edit
 * has always done — review is the whole-entry form of the same act.
 *
 * ## Approving is a verdict, a lesson, and a release — in that order (AC 2/AC 3)
 *
 * One approval: derives the T61.4 verdict on the ledger row that paid for the
 * sister (accepted when every bought answer still stands untouched, edited
 * when a reviewer's correction replaced some — the reviewer does nothing
 * extra); teaches the memory every surviving field whose SOURCE still
 * digest-matches (approvedVia `review` — T61.1 AC 5 becomes true here, and
 * nested paths join the memory for the first time); then clears the rows,
 * which is what lets the entry publish. Reject records `discarded` and clears
 * nothing — the draft stays a draft, and stays unpublishable.
 *
 * ## What is stored is the measure (AC 5/AC 6)
 *
 * The reviewer's screen shows source, machine output and their own edit; the
 * ledger row keeps a verdict word — texts pass through transiently, and the
 * memory keeps only what an approval explicitly taught it.
 */

export interface ReviewAccess {
  organizationId: string;
  /** Who is reviewing: an entry restricted to other roles is not theirs to read (F-046). */
  viewer: Viewer;
}

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 100;

/** The drafts a machine wrote into, awaiting a person (AC 1) — derived. */
export async function reviewQueue(query: {
  organizationId: string;
  viewer: Viewer;
  page?: number;
  pageSize?: number;
}): Promise<{
  entries: {
    id: string;
    title: string;
    locale: string;
    machineFields: number;
    providerKeys: string[];
    updatedAt: string;
  }[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, query.pageSize ?? PAGE_SIZE_DEFAULT));
  const where = {
    status: "DRAFT" as const,
    deletedAt: null,
    ...whereForOrg("own_org", query.organizationId),
    AND: [whereFor(query.viewer)],
    fieldOrigins: { some: { origin: "MACHINE" } },
  };
  const [rows, total] = await Promise.all([
    prisma.entry.findMany({
      where,
      select: {
        id: true,
        title: true,
        locale: true,
        updatedAt: true,
        fieldOrigins: {
          where: { origin: "MACHINE" },
          select: { providerKey: true },
        },
      },
      orderBy: { updatedAt: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.entry.count({ where }),
  ]);
  return {
    entries: rows.map((row) => ({
      id: row.id,
      title: row.title,
      locale: row.locale,
      machineFields: row.fieldOrigins.length,
      providerKeys: [...new Set(row.fieldOrigins.map((o) => o.providerKey))].sort(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    total,
    page,
    pageSize,
  };
}

/** The entry, proven to be in this organisation, or 404. */
async function reviewableEntry(entryId: string, access: ReviewAccess) {
  const entry = await prisma.entry.findFirst({
    where: {
      id: entryId,
      deletedAt: null,
      ...whereForOrg("own_org", access.organizationId),
      AND: [whereFor(access.viewer)],
    },
  });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  return entry;
}

/** The source sister's translatable texts, indexed by path — the job's own collection. */
async function sourceTextsFor(
  entry: { translationGroupId: string; contentTypeId: string },
  sourceLocale: string,
): Promise<{ contentTypeKey: string | null; texts: Map<string, string> }> {
  const [type, source] = await Promise.all([
    findContentTypeById(entry.contentTypeId),
    findSisterInLocale(entry.translationGroupId, sourceLocale),
  ]);
  if (!type || !source) return { contentTypeKey: type?.key ?? null, texts: new Map() };
  const collected = collectTranslatable(
    toCollectSpecs(resolveFields(type)),
    (source.data ?? {}) as Record<string, unknown>,
  );
  return { contentTypeKey: type.key, texts: new Map(collected.map((f) => [f.path, f.text])) };
}

/**
 * One entry's review sheet (AC 5): per machine field — the source it was made
 * from, the machine's output as it currently stands, and who produced it. The
 * reviewer's own edit happens through the ordinary entry update, which clears
 * the touched field's row; this read never stores anything.
 */
export async function reviewDetail(
  entryId: string,
  access: ReviewAccess,
): Promise<{
  entryId: string;
  locale: string;
  title: string;
  status: string;
  fields: {
    fieldPath: string;
    sourceLocale: string;
    sourceText: string | null;
    machineText: string | null;
    providerKey: string;
    /** True when the source moved since this field was made — see T45.2e. */
    sourceChanged: boolean;
  }[];
}> {
  const entry = await reviewableEntry(entryId, access);
  const rows = await machineFieldsOf(entryId);
  if (rows.length === 0) {
    return { entryId, locale: entry.locale, title: entry.title, status: entry.status, fields: [] };
  }
  const { texts: sourceTexts } = await sourceTextsFor(entry, rows[0]!.sourceLocale);
  const type = await findContentTypeById(entry.contentTypeId);
  const current = type
    ? new Map(
        collectTranslatable(
          toCollectSpecs(resolveFields(type)),
          (entry.data ?? {}) as Record<string, unknown>,
        ).map((f) => [f.path, f.text]),
      )
    : new Map<string, string>();

  return {
    entryId,
    locale: entry.locale,
    title: entry.title,
    status: entry.status,
    fields: rows.map((row) => {
      const sourceText = sourceTexts.get(row.fieldPath) ?? null;
      return {
        fieldPath: row.fieldPath,
        sourceLocale: row.sourceLocale,
        sourceText,
        machineText: current.get(row.fieldPath) ?? null,
        providerKey: row.providerKey,
        sourceChanged: sourceText !== null && sourceDigest(sourceText) !== row.sourceHash,
      };
    }),
  };
}

/**
 * Approve: verdict, lesson, release (AC 2/AC 3). Idempotent in the only way
 * that matters — an entry with no machine rows has nothing to approve and says
 * so rather than silently re-approving.
 */
export async function approveTranslation(
  entryId: string,
  reviewerId: string,
  access: ReviewAccess,
): Promise<{ approved: number; learned: number }> {
  const entry = await reviewableEntry(entryId, access);
  const rows = await machineFieldsOf(entryId);
  if (rows.length === 0) {
    throw new BadRequestError({ messageKey: "translation_review.nothing_to_review" });
  }

  const type = await findContentTypeById(entry.contentTypeId);
  const current = type
    ? new Map(
        collectTranslatable(
          toCollectSpecs(resolveFields(type)),
          (entry.data ?? {}) as Record<string, unknown>,
        ).map((f) => [f.path, f.text]),
      )
    : new Map<string, string>();

  // The verdict per paying ledger row (AC 2): the kept texts are the surviving
  // bought fields' CURRENT values — the server read them, nobody claimed them.
  const byUsage = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.usageId) continue;
    const text = current.get(row.fieldPath);
    if (typeof text !== "string") continue;
    byUsage.set(row.usageId, [...(byUsage.get(row.usageId) ?? []), text]);
  }
  for (const [usageId, keptTexts] of byUsage) {
    try {
      await recordAnswerVerdict({
        usageId,
        actorId: reviewerId,
        outcome: { kind: "reviewed", keptTexts },
      });
    } catch (err) {
      // Best-effort, exactly as the assist accept is: the approval is the
      // operator's act and a quality record must never undo it.
      logger.error({ err, usageId }, "review verdict write failed");
    }
  }

  // The lesson (T61.1 AC 5, made true here): every surviving field whose
  // SOURCE still digest-matches becomes a memory unit, approvedVia `review` —
  // including nested paths, which the human-edit capture deliberately skips.
  const { contentTypeKey, texts: sourceTexts } = await sourceTextsFor(entry, rows[0]!.sourceLocale);
  const glossaryRevision = (
    await prisma.organization.findUnique({
      where: { id: entry.organizationId },
      select: { glossaryRevision: true },
    })
  )?.glossaryRevision;
  let learned = 0;
  if (contentTypeKey) {
    for (const row of rows) {
      // An assist mark's "source" is the entry itself (M61 T61.8): same
      // locale, and the "pair" would be a text beside its own copy. Releasing
      // it is review's job; teaching it is not — there is no translation here.
      if (row.sourceLocale === entry.locale) continue;
      const sourceText = sourceTexts.get(row.fieldPath);
      const targetText = current.get(row.fieldPath);
      if (typeof sourceText !== "string" || typeof targetText !== "string") continue;
      if (sourceDigest(sourceText) !== row.sourceHash) continue; // stale pair — not a lesson
      if (targetText.trim().length === 0) continue;
      await storeApprovedUnit({
        organizationId: entry.organizationId,
        sourceLocale: row.sourceLocale,
        targetLocale: entry.locale,
        context: memoryContextFor(contentTypeKey, row.fieldPath),
        sourceText,
        targetText,
        approvedVia: "review",
        ...(glossaryRevision !== undefined ? { glossaryRevision } : {}),
      });
      learned += 1;
    }
  }

  // The release: the rows go, exactly as a human edit takes them — and with
  // them the publish refusal (AC 3's other half).
  await clearMachineFields(
    entryId,
    rows.map((row) => row.fieldPath),
  );

  await recordAudit({
    actorId: reviewerId,
    action: AuditAction.TranslationReviewApproved,
    targetType: "entry",
    targetId: entryId,
    metadata: { fields: rows.length, learned, locale: entry.locale },
  });
  return { approved: rows.length, learned };
}

/**
 * Reject: the machine text was looked at and refused (AC 2's other verdict).
 * Nothing is cleared — the draft stays marked, unpublishable, and a later
 * re-run or human rewrite takes it from there.
 */
export async function rejectTranslation(
  entryId: string,
  reviewerId: string,
  access: ReviewAccess,
): Promise<{ rejected: number }> {
  const entry = await reviewableEntry(entryId, access);
  const rows = await machineFieldsOf(entryId);
  if (rows.length === 0) {
    throw new BadRequestError({ messageKey: "translation_review.nothing_to_review" });
  }
  for (const usageId of new Set(rows.map((row) => row.usageId).filter(Boolean) as string[])) {
    try {
      await recordAnswerVerdict({
        usageId,
        actorId: reviewerId,
        outcome: { kind: "discarded", viaReview: true },
      });
    } catch (err) {
      logger.error({ err, usageId }, "review verdict write failed");
    }
  }
  await recordAudit({
    actorId: reviewerId,
    action: AuditAction.TranslationReviewRejected,
    targetType: "entry",
    targetId: entryId,
    metadata: { fields: rows.length, locale: entry.locale },
  });
  return { rejected: rows.length };
}
