import { createHash } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ForbiddenError } from "../../utils/app-error.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";
import type { MachineFieldRef } from "../../models/content/content-entry.types.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { collectTranslatable, toCollectSpecs } from "./translatable-entry.js";
import { captureUnitsFromHumanEdit } from "./translation-memory.service.js";
import { translationReviewRequired } from "../i18n/review-settings.js";

/**
 * Which fields a machine wrote, and the rule that machine output never
 * publishes itself (M45 T45.2d, D45.1, D45.3).
 *
 * ## Per field, and the entry-level answer is derived
 *
 * D45.3. Per entry, one human-corrected sentence marks the whole entry as
 * reviewed while every other field is still machine output — which makes the
 * marker mean nothing exactly when somebody starts trusting it. Per field also
 * gives the editor the only view that helps: which fields on this page still
 * need a person. `isMachineWritten` DERIVES the entry-level answer from the
 * rows rather than storing it, so the two can never disagree.
 *
 * ## A human edit deletes the row
 *
 * Rather than flipping it to `HUMAN`. "A person wrote this" is the ordinary
 * state of every field in the system, and storing it for all of them would be a
 * table the size of the content. The absence of a row IS the human answer.
 *
 * ## Publication needs a person, and that is absolute
 *
 * D45.1: machine output lands in a draft and its only exit is a human action
 * attributed to a named user. There is no setting to relax it, because a
 * setting that exists is eventually on. {@link assertHumanPublish} is the guard
 * and it lives in the SERVICE rather than on the route, so a worker sweep, a
 * script and a future endpoint are all covered by the same refusal.
 */

/** What produced a field's current value. */
export type FieldOrigin = "MACHINE" | "HUMAN";

export interface FieldOriginRecord {
  fieldPath: string;
  origin: FieldOrigin;
  sourceLocale: string;
  sourceRevision: number;
  /** A digest of the source VALUE this field was made from. See the schema. */
  sourceHash: string;
  providerKey: string;
  /** The ledger row that paid for this field (T61.7), or null (memory serves). */
  usageId: string | null;
}

/**
 * The digest a source value is remembered by.
 *
 * Short on purpose — this is a change detector, not a security primitive, and
 * sixteen hex characters is far past the point where two different sentences
 * collide in one entry.
 */
export function sourceDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** Mark the fields a translation just wrote. Replaces what was there. */
export async function recordMachineFields(
  entryId: string,
  fields: readonly {
    fieldPath: string;
    sourceLocale: string;
    sourceRevision: number;
    sourceHash: string;
    /** The ledger row that paid for this field (T61.7) — bought fields only. */
    usageId?: string;
  }[],
  providerKey: string,
  client: Pick<Prisma.TransactionClient, "entryFieldOrigin"> = prisma,
): Promise<void> {
  for (const field of fields) {
    const data = {
      origin: "MACHINE",
      sourceLocale: field.sourceLocale,
      sourceRevision: field.sourceRevision,
      sourceHash: field.sourceHash,
      providerKey,
      usageId: field.usageId ?? null,
      // A fresh machine write is not the text a reviewer refused (F-336).
      rejectedAt: null,
      rejectedById: null,
      rejectionReason: null,
    };
    await client.entryFieldOrigin.upsert({
      where: { entryId_fieldPath: { entryId, fieldPath: field.fieldPath } },
      update: data,
      create: { entryId, fieldPath: field.fieldPath, ...data },
    });
  }
}

/**
 * A person wrote these fields, so they are no longer a machine's.
 *
 * AC8: only the fields they touched lose the marker. The rest of the entry
 * stays marked, which is the case the per-entry design gets wrong.
 */
export async function clearMachineFields(
  entryId: string,
  fieldPaths: readonly string[],
): Promise<void> {
  if (fieldPaths.length === 0) return;
  await prisma.entryFieldOrigin.deleteMany({
    where: { entryId, fieldPath: { in: [...fieldPaths] } },
  });
}

/** Every field of an entry a machine wrote and no person has since touched. */
export async function machineFieldsOf(entryId: string): Promise<FieldOriginRecord[]> {
  const rows = await prisma.entryFieldOrigin.findMany({
    where: { entryId, origin: "MACHINE" },
    orderBy: { fieldPath: "asc" },
  });
  return rows.map((row) => ({
    fieldPath: row.fieldPath,
    origin: row.origin as FieldOrigin,
    sourceLocale: row.sourceLocale,
    sourceRevision: row.sourceRevision,
    sourceHash: row.sourceHash,
    providerKey: row.providerKey,
    usageId: row.usageId,
  }));
}

/** Many entries at once, for a listing — one query, never one per row. */
export async function machineFieldsForEntries(
  entryIds: readonly string[],
): Promise<Map<string, FieldOriginRecord[]>> {
  const out = new Map<string, FieldOriginRecord[]>();
  if (entryIds.length === 0) return out;
  const rows = await prisma.entryFieldOrigin.findMany({
    where: { entryId: { in: [...entryIds] }, origin: "MACHINE" },
    orderBy: [{ entryId: "asc" }, { fieldPath: "asc" }],
  });
  for (const row of rows) {
    const list = out.get(row.entryId) ?? [];
    list.push({
      fieldPath: row.fieldPath,
      origin: row.origin as FieldOrigin,
      sourceLocale: row.sourceLocale,
      sourceRevision: row.sourceRevision,
      sourceHash: row.sourceHash,
      providerKey: row.providerKey,
      usageId: row.usageId,
    });
    out.set(row.entryId, list);
  }
  return out;
}

/** The entry-level answer, DERIVED (D45.3 AC7) — never stored beside the fields. */
export async function isMachineWritten(entryId: string): Promise<boolean> {
  return (await prisma.entryFieldOrigin.count({ where: { entryId, origin: "MACHINE" } })) > 0;
}

/**
 * Refuse a publication of machine output that no person is answerable for.
 *
 * D45.1, and enforced HERE rather than on a route: the scheduled-publish sweep,
 * a script and any endpoint added later all go through the publish service, and
 * a route-level guard would cover exactly one of them.
 *
 * A named user publishing IS the human action the decision asks for — reviewing
 * and pressing publish is a person taking responsibility for the text. What is
 * refused is a publication with nobody behind it: a worker, a schedule, a
 * script. That is why the check is on the ACTOR and not on a flag.
 *
 * T61.7 (AC 3) raises the bar when the instance requires review: a named human
 * is then necessary but no longer sufficient — the machine text must have been
 * APPROVED first, and approval clears the origin rows, so any surviving row
 * means unreviewed. D45.1's "no setting to relax it" stands: the
 * `translation_review_required` setting only ever TIGHTENS this guard; off is
 * exactly the old bar, never below it.
 */
export async function assertHumanPublish(
  entryId: string,
  actorId: string | null | undefined,
): Promise<void> {
  if (!(await isMachineWritten(entryId))) return;
  const named = typeof actorId === "string" && actorId !== "" && actorId !== SYSTEM_ACTOR_ID;
  if (!named) throw new ForbiddenError({ messageKey: "entry.machine_output_needs_human" });
  if (await translationReviewRequired()) {
    throw new ForbiddenError({ messageKey: "entry.needs_review" });
  }
}

/**
 * A human save clears the marker on the fields it actually changed.
 *
 * AC3/AC8: only the fields they touched. The rest of the entry stays marked,
 * which is the case the per-entry design gets wrong — one corrected sentence
 * would otherwise declare a whole page reviewed.
 *
 * Compared on the SERIALISED value rather than by identity, so a re-saved
 * object that is deeply equal does not count as an edit; and cleared by PREFIX,
 * because a repeatable group's fields are marked at `items[0].caption` and a
 * change to `items` is a change to all of them.
 *
 * The translation job calls the same validated write path and therefore passes
 * through here too — it re-records its markers immediately afterwards, which is
 * the correct order: the write is what a person would have made, and the
 * marking is what says a person did not.
 *
 * `captureEditsBy` (M61 T61.1 AC 5): a NAMED human's correction of a machine
 * field is an approved translation, and the cleared rows carry exactly what
 * the memory needs to store it — so they are read before the delete and handed
 * over. Opt-in and fail-closed, because two MACHINE writers (the translation
 * job, the assist apply) come through this same path with a named operator as
 * actor: a machine writer that forgets the flag must poison nothing, while a
 * human surface that forgets it only misses an enrichment. Today the one place
 * that declares it is the admin entry-update controller path.
 */
export async function clearMachineFieldsChangedBy(
  entryId: string,
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  captureEditsBy: string | null = null,
): Promise<void> {
  const changed: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changed.push(key);
  }
  if (changed.length === 0) return;
  const where = {
    entryId,
    OR: changed.flatMap((root) => [
      { fieldPath: root },
      { fieldPath: { startsWith: `${root}[` } },
      { fieldPath: { startsWith: `${root}#` } },
    ]),
  };

  // Second gate on the same rule as `assertHumanPublish`: only a named person
  // approves, never the system actor a job or script writes as.
  const named =
    typeof captureEditsBy === "string" &&
    captureEditsBy !== "" &&
    captureEditsBy !== SYSTEM_ACTOR_ID;
  const cleared = named
    ? await prisma.entryFieldOrigin.findMany({
        where: { ...where, origin: "MACHINE" },
        select: { fieldPath: true, sourceLocale: true, sourceHash: true },
      })
    : [];

  await prisma.entryFieldOrigin.deleteMany({ where });

  if (cleared.length > 0) {
    await captureUnitsFromHumanEdit({ entryId, after, clearedOrigins: cleared });
  }
}

/**
 * Whether a machine-written field is STALE — its source has been edited since
 * (M45 T45.2e).
 *
 * The comparison is `EntryVersion.versionNumber`, which increments on every
 * save. That is exactly the clock this needs, and it is why T45.2d records a
 * REVISION rather than only a locale: recording the locale alone makes
 * staleness undetectable, and coverage that counts a stale sister as covered is
 * worse than no coverage at all.
 */
async function revisionsFor(entryIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (entryIds.length === 0) return out;
  const rows = await prisma.entryVersion.groupBy({
    by: ["entryId"],
    where: { entryId: { in: [...entryIds] } },
    _max: { versionNumber: true },
  });
  for (const row of rows) out.set(row.entryId, row._max.versionNumber ?? 0);
  return out;
}

/**
 * The CURRENT source value of every translatable field, digested.
 *
 * The comparison staleness actually makes. Collected through exactly the same
 * allow-list the translation sends — so "has this field changed" is asked of
 * the same string that would be sent, never of the raw column.
 */
async function sourceDigestsFor(
  entryIds: readonly string[],
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (entryIds.length === 0) return out;
  const entries = await prisma.entry.findMany({
    where: { id: { in: [...entryIds] } },
    select: { id: true, contentTypeId: true, data: true },
  });
  const types = new Map<string, Awaited<ReturnType<typeof findContentTypeById>>>();
  for (const entry of entries) {
    if (!types.has(entry.contentTypeId)) {
      types.set(entry.contentTypeId, await findContentTypeById(entry.contentTypeId));
    }
    const type = types.get(entry.contentTypeId);
    if (!type) continue;
    const collected = collectTranslatable(
      toCollectSpecs(resolveFields(type)),
      (entry.data ?? {}) as Record<string, unknown>,
    );
    out.set(entry.id, new Map(collected.map((field) => [field.path, sourceDigest(field.text)])));
  }
  return out;
}

/** The sister that is the SOURCE for a locale, within one translation group. */
async function sourcesFor(groups: ReadonlyMap<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (groups.size === 0) return out;
  const rows = await prisma.entry.findMany({
    where: { translationGroupId: { in: [...new Set(groups.values())] } },
    select: { id: true, locale: true, translationGroupId: true },
  });
  for (const row of rows) out.set(`${row.translationGroupId}:${row.locale}`, row.id);
  return out;
}

/**
 * Has THIS field's source moved on?
 *
 * By digest where there is one, and that is what makes AC3 possible: a revision
 * is entry-wide, so editing one sentence would make every field stale and a
 * "re-translate the stale ones" run would re-send the whole entry.
 *
 * A row written before the digest column existed falls back to the revision,
 * which over-reports rather than under-reports — the conservative direction,
 * because a field wrongly called stale costs one re-translation and a field
 * wrongly called fresh is a page that quietly disagrees with itself.
 *
 * A source that no longer exists cannot have moved on: its translations are
 * orphaned, which is a different fact and one the sisterhood view already shows.
 */
function isStale(
  row: FieldOriginRecord,
  sourceId: string | undefined,
  revisions: ReadonlyMap<string, number>,
  digests: ReadonlyMap<string, Map<string, string>>,
): boolean {
  if (!sourceId) return false;
  if (row.sourceHash !== "") {
    const current = digests.get(sourceId)?.get(row.fieldPath);
    // A field that has since been emptied or removed from the type has no
    // current value to compare, and is not stale — there is nothing to
    // re-translate it from.
    return current !== undefined && current !== row.sourceHash;
  }
  return (revisions.get(sourceId) ?? 0) > row.sourceRevision;
}

/** Machine fields for ONE entry, each with whether its source has moved on. */
export async function machineFieldsWithStaleness(entry: {
  id: string;
  translationGroupId: string;
}): Promise<MachineFieldRef[]> {
  const map = await machineFieldsWithStalenessForEntries([entry]);
  return map.get(entry.id) ?? [];
}

/** The same, batched — one query per concern for a whole page. */
export async function machineFieldsWithStalenessForEntries(
  entries: readonly { id: string; translationGroupId: string }[],
): Promise<Map<string, MachineFieldRef[]>> {
  const out = new Map<string, MachineFieldRef[]>();
  if (entries.length === 0) return out;

  const byEntry = await machineFieldsForEntries(entries.map((entry) => entry.id));
  if (byEntry.size === 0) return out;

  const groups = new Map(entries.map((entry) => [entry.id, entry.translationGroupId]));
  const sources = await sourcesFor(groups);
  const sourceIds = [...new Set(sources.values())];
  const [revisions, digests] = await Promise.all([
    revisionsFor(sourceIds),
    sourceDigestsFor(sourceIds),
  ]);

  for (const entry of entries) {
    const rows = byEntry.get(entry.id);
    if (!rows) continue;
    out.set(
      entry.id,
      rows.map((row) => {
        const sourceId = sources.get(`${entry.translationGroupId}:${row.sourceLocale}`);
        return {
          fieldPath: row.fieldPath,
          sourceLocale: row.sourceLocale,
          sourceRevision: row.sourceRevision,
          providerKey: row.providerKey,
          stale: isStale(row, sourceId, revisions, digests),
        };
      }),
    );
  }
  return out;
}
