import { prisma } from "../../database/prisma.js";
import type { EntryStatus, EntryVersionEvent, Prisma } from "../../generated/prisma/client.js";

/**
 * EntryVersion repository (M16). Immutable snapshots of an entry's own content,
 * one per save/publish/unpublish/rollback/schedule-fire. `versionNumber` is a
 * per-entry sequence assigned server-side (max+1); the `@@unique([entryId,
 * versionNumber])` guards against a race — the caller retries on a conflict.
 */

export interface CreateVersionInput {
  entryId: string;
  versionNumber: number;
  event: EntryVersionEvent;
  title: string;
  slug: string;
  locale: string;
  status: EntryStatus;
  data: Prisma.InputJsonValue;
  seo: Prisma.InputJsonValue | null;
  sortOrder: number;
  createdById: string | null;
}

/** The next per-entry version number (1 for a fresh entry). */
export async function nextVersionNumber(entryId: string): Promise<number> {
  const top = await prisma.entryVersion.aggregate({
    where: { entryId },
    _max: { versionNumber: true },
  });
  return (top._max.versionNumber ?? 0) + 1;
}

export function createVersion(input: CreateVersionInput) {
  return prisma.entryVersion.create({
    data: {
      entryId: input.entryId,
      versionNumber: input.versionNumber,
      event: input.event,
      title: input.title,
      slug: input.slug,
      locale: input.locale,
      status: input.status,
      data: input.data,
      seo: input.seo === null ? undefined : input.seo,
      sortOrder: input.sortOrder,
      createdById: input.createdById,
    },
  });
}

export function listVersions(
  entryId: string,
  opts: {
    skip?: number;
    take?: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.EntryVersionWhereInput;
    orderBy?: Prisma.EntryVersionOrderByWithRelationInput[];
  } = {},
) {
  return pageOf(entryId, opts);
}

/**
 * The page and **the total that describes it** — one `where`, used twice.
 *
 * 🔴 Found by #900's survey rather than reported: `listEntryVersionsForAdmin`
 * passed the list contract's resolved filter to this list and paired it with an
 * unfiltered `countVersions`, so a narrowed version history answered a page of
 * three beside a total of forty. Exactly #900, in a second surface, and the
 * reason that task's repair is a shape rather than a line.
 */
async function pageOf(
  entryId: string,
  opts: {
    filter?: Prisma.EntryVersionWhereInput;
    orderBy?: Prisma.EntryVersionOrderByWithRelationInput[];
    skip?: number;
    take?: number;
  },
) {
  // The parent narrowing is built HERE rather than handed in, so it stays
  // visible to the read that uses it. Passing an assembled `where` down worked
  // and blinded the parent-scope registry, which looks for `entryId` in the
  // function that queries — the guard reads the code, and the code had stopped
  // saying it.
  const where: Prisma.EntryVersionWhereInput = { ...(opts.filter ?? {}), entryId };
  const [rows, total] = await prisma.$transaction([
    prisma.entryVersion.findMany({
      where,
      // `versionNumber`, and it is APPENDED to whatever the caller asked for
      // rather than only defaulted (#696).
      //
      // `created_at` is `TIMESTAMP(3)` and consecutive saves land in the same
      // millisecond, so `ORDER BY created_at DESC` over tied rows has no defined
      // order — the same query can answer [5, 4] once and [5, 3] the next time.
      // `versionNumber` is total (`@@unique([entryId, versionNumber])`), monotonic
      // (`nextVersionNumber()` is max + 1) and indexed by that same constraint,
      // which is why it replaces the timestamp rather than sitting behind it.
      //
      // Appended, not defaulted, because `entry-version.service.ts` passes the
      // list contract's own `orderBy` through here — and a caller sorting by a
      // non-unique column would otherwise re-introduce this defect at the API
      // surface. `list-query.ts` appends a unique tiebreaker for exactly this
      // reason; this file is the one place that builds its sort by hand.
      orderBy: [...(opts.orderBy ?? []), { versionNumber: "desc" }],
      skip: opts.skip ?? 0,
      take: opts.take ?? 20,
    }),
    prisma.entryVersion.count({ where }),
  ]);
  return { rows, total };
}

export function findVersionById(id: string) {
  return prisma.entryVersion.findUnique({ where: { id } });
}

/** Keep only the newest `keep` versions of an entry; delete the rest. */
export async function pruneVersions(entryId: string, keep: number): Promise<number> {
  // The same tie, and here it DELETES. Versions are pruned on every save, so a
  // burst of saves inside one millisecond made "the newest N" an arbitrary N of
  // the tied rows: this could keep version 2 and delete version 5, permanently,
  // on a production path (#696).
  const survivors = await prisma.entryVersion.findMany({
    where: { entryId },
    orderBy: [{ versionNumber: "desc" }],
    take: keep,
    select: { id: true },
  });
  const { count } = await prisma.entryVersion.deleteMany({
    where: { entryId, id: { notIn: survivors.map((v) => v.id) } },
  });
  return count;
}
