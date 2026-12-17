import type { EntryVersion, EntryVersionEvent, Prisma } from "../../generated/prisma/client.js";
import {
  createVersion,
  findVersionById,
  listVersions,
  nextVersionNumber,
  pruneVersions,
} from "../../repositories/content/entry-version.repository.js";
import { getVersionKeep } from "../settings/workflow-settings.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { redactUnreadable } from "../fields/permission.js";
import { withheldFieldsForViewer } from "./entry-field-access.js";
import { NotFoundError } from "../../utils/app-error.js";
import { entryVersionListContract } from "../../models/content/content-entry.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Entry versioning (M16). A snapshot of the entry's own content is written on
 * every save/publish/unpublish/rollback/schedule-fire; the history is browsable
 * and prunable. The snapshot scope is the entry ROW (blocks/terms/specs stay
 * live — see the milestone doc).
 */

/** The minimal entry shape a snapshot captures. */
export interface Snapshotable {
  id: string;
  title: string;
  slug: string;
  locale: string;
  status: EntryVersion["status"];
  data: Prisma.JsonValue;
  seo: Prisma.JsonValue | null;
  sortOrder: number;
}

/**
 * Snapshot an entry into a new version, then prune to the configured cap. The
 * per-entry `versionNumber` is assigned max+1; a concurrent write can collide on
 * the unique index, so retry once with a fresh number.
 */
export async function snapshotEntry(
  entry: Snapshotable,
  event: EntryVersionEvent,
  actorId: string | null,
): Promise<void> {
  const write = (versionNumber: number) =>
    createVersion({
      entryId: entry.id,
      versionNumber,
      event,
      title: entry.title,
      slug: entry.slug,
      locale: entry.locale,
      status: entry.status,
      data: entry.data as Prisma.InputJsonValue,
      seo: entry.seo ?? null,
      sortOrder: entry.sortOrder,
      createdById: actorId,
    });

  try {
    await write(await nextVersionNumber(entry.id));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await write(await nextVersionNumber(entry.id)); // one retry on a sequence race
  }

  await pruneVersions(entry.id, await getVersionKeep());
}

// --- read (admin history) --------------------------------------------------

export interface EntryVersionSummary {
  id: string;
  versionNumber: number;
  event: EntryVersionEvent;
  title: string;
  slug: string;
  status: EntryVersion["status"];
  createdById: string | null;
  /** The resolved author of the version (#545). */
  createdBy: ActorRef | null;
  createdAt: string;
}

export interface EntryVersionDetail extends EntryVersionSummary {
  locale: string;
  sortOrder: number;
  data: unknown;
  seo: unknown;
}

function toSummary(v: EntryVersion, actors: ReadonlyMap<string, ActorRef>): EntryVersionSummary {
  return {
    id: v.id,
    versionNumber: v.versionNumber,
    event: v.event,
    title: v.title,
    slug: v.slug,
    status: v.status,
    createdById: v.createdById,
    createdBy: v.createdById ? (actors.get(v.createdById) ?? unknownActor(v.createdById)) : null,
    createdAt: v.createdAt.toISOString(),
  };
}

function toDetail(
  v: EntryVersion,
  actors: ReadonlyMap<string, ActorRef>,
  withheld: ReadonlySet<string>,
): EntryVersionDetail {
  return {
    ...toSummary(v, actors),
    locale: v.locale,
    sortOrder: v.sortOrder,
    // The fields the caller may not read are withheld from a past version as
    // they are from the entry itself (F-048): an old value of a field is the
    // same secret as its current one.
    data:
      v.data !== null && typeof v.data === "object" && !Array.isArray(v.data)
        ? redactUnreadable(v.data, withheld)
        : v.data,
    seo: v.seo,
  };
}

export interface EntryVersionListResult {
  versions: EntryVersionSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * One entry's version history — for an entry this caller can reach (#866).
 *
 * 🔴 The parent resolution is not decoration on a list. `listVersions` and
 * `countVersions` are a `findMany`/`count` keyed by `entryId`: an id nobody
 * recognises matches nothing and answers `200 { versions: [], total: 0 }`, and
 * an id belonging to ANOTHER organisation matches that organisation's rows and
 * answers with their titles, slugs and statuses. The route declared its 404 and
 * could not produce one.
 *
 * This is the shape a narrowed child query does not fix and a narrowed PARENT
 * does: filtering the versions by the entry's organisation would still answer
 * `200 []` for an id out of reach, which is the enumeration answer wearing a
 * success code. The entry is resolved first, and "no such entry" and "no
 * versions yet" stay two different answers.
 */
export async function listEntryVersionsForAdmin(
  entryId: string,
  access: AdminAccess,
  query: ListQueryInput,
): Promise<EntryVersionListResult> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = entryVersionListContract.resolve(query, dateContext);
  // One call, so the total cannot describe a different set from the page (#900).
  const { rows, total } = await listVersions(entryId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const actors = await resolveAdminActors(rows.map((row) => row.createdById));
  return { versions: rows.map((row) => toSummary(row, actors)), ...pageMeta(total, page) };
}

/**
 * Load a single version, asserting it belongs to `entryId` (else 404).
 *
 * 🔴 The `entryId` match alone was the whole check, and it is satisfied by
 * another organisation's (entryId, versionId) pair (#866) — which answers with
 * the full snapshot, `data` and `seo` included. Belonging to the named parent
 * is only worth asserting once the named parent is one the caller may name.
 */
export async function getEntryVersionForAdmin(
  entryId: string,
  versionId: string,
  access: AdminAccess,
): Promise<EntryVersionDetail> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  const version = await findVersionById(versionId);
  if (!version || version.entryId !== entryId)
    throw new NotFoundError({ messageKey: "entry.version_not_found" });
  return toDetail(
    version,
    await resolveAdminActors([version.createdById]),
    await withheldFieldsForViewer([entry.contentTypeId], access.viewer),
  );
}
