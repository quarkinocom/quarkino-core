import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { PublicEntrySummary } from "./entry.repository.js";

/**
 * EntryReference — normalized edges mirrored from an entry's REFERENCE fields.
 * The edge set for an entry is always replaced as a whole on write, keeping it
 * in exact sync with the entry's current `data`.
 */

export interface ReferenceEdge {
  toEntryId: string;
  fieldKey: string;
  sortOrder: number;
}

/**
 * Replaces every outgoing edge of `fromEntryId` with `edges`, transactionally.
 * Idempotent: running twice with the same edges yields the same rows. Duplicate
 * (toEntryId, fieldKey) pairs in the input are de-duplicated to satisfy the
 * unique constraint.
 *
 * ## `client` — and why it is not simply substituted for `prisma` (M57 T57.4)
 *
 * The import engine applies every row INSIDE a transaction, and the preview
 * applies the same rows inside one that is unconditionally rolled back. An edge
 * write on the global client would escape that rollback, so a preview of an
 * entry import would leave real edges behind.
 *
 * The two paths differ in more than the client. An **interactive transaction
 * client has no `$transaction` method** — `services/authz/guards.ts` lists it
 * among the six a `TransactionClient` omits — so the array form below cannot
 * simply be handed a different client. When one is supplied the array collapses
 * into sequential awaits, and nothing is lost: the caller's transaction already
 * provides the atomicity the array form was buying.
 */
export async function replaceEdgesForEntry(
  fromEntryId: string,
  edges: ReferenceEdge[],
  client?: Prisma.TransactionClient,
): Promise<void> {
  const seen = new Set<string>();
  const deduped = edges.filter((e) => {
    // `\u0000` as an escape, never the byte: written literally it makes this
    // file `data` to `file(1)`, and grep then skips it in silence — with no
    // invocation that reports the skip (#1099).
    const key = `${e.toEntryId}\u0000${e.fieldKey}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const rows = deduped.map((e) => ({
    fromEntryId,
    toEntryId: e.toEntryId,
    fieldKey: e.fieldKey,
    sortOrder: e.sortOrder,
  }));

  if (client) {
    // Already inside the caller's transaction — see the note above.
    await client.entryReference.deleteMany({ where: { fromEntryId } });
    if (rows.length) await client.entryReference.createMany({ data: rows });
    return;
  }

  await prisma.$transaction([
    prisma.entryReference.deleteMany({ where: { fromEntryId } }),
    ...(rows.length ? [prisma.entryReference.createMany({ data: rows })] : []),
  ]);
}

/** The entries that reference `toEntryId` (reverse lookup / delete-guard). */
export function listIncoming(toEntryId: string) {
  return prisma.entryReference.findMany({
    where: { toEntryId },
    orderBy: { fieldKey: "asc" },
  });
}

/** Reverse lookup enriched with each referrer's summary (for the admin UI). */
export function listIncomingWithFrom(toEntryId: string) {
  return prisma.entryReference.findMany({
    where: { toEntryId },
    orderBy: { fieldKey: "asc" },
    include: { fromEntry: { select: { id: true, title: true, slug: true, status: true } } },
  });
}

export function countIncoming(toEntryId: string) {
  return prisma.entryReference.count({ where: { toEntryId } });
}

/** Whether `fromEntryId` references `toEntryId` through any field (edge exists). */
export async function hasReferenceEdge(fromEntryId: string, toEntryId: string): Promise<boolean> {
  const edge = await prisma.entryReference.findFirst({
    where: { fromEntryId, toEntryId },
    select: { id: true },
  });
  return edge !== null;
}

export function listOutgoing(fromEntryId: string) {
  return prisma.entryReference.findMany({
    where: { fromEntryId },
    orderBy: [{ fieldKey: "asc" }, { sortOrder: "asc" }],
  });
}

export interface ReferrerQuery {
  toEntryId: string;
  fromTypeKey: string;
  fromFieldKey: string;
  skip: number;
  take: number;
  /**
   * The storefront's organisation, or null for the whole instance (#1106):
   * a shop lists the entries of its own that point at this one.
   */
  storefront: string | null;
}

/**
 * Reverse resolution: the PUBLISHED, non-deleted entries of type `fromTypeKey`
 * whose REFERENCE field `fromFieldKey` points at `toEntryId` — newest-first, with
 * a total. Powers "articles by this author", "programs using this method", etc.
 * Draft / soft-deleted referrers are never returned.
 */
export async function listPublishedReferrers(
  q: ReferrerQuery,
): Promise<{ items: PublicEntrySummary[]; total: number }> {
  const where = {
    status: "PUBLISHED" as const,
    deletedAt: null,
    contentType: { key: q.fromTypeKey },
    outgoingRefs: { some: { toEntryId: q.toEntryId, fieldKey: q.fromFieldKey } },
    ...(q.storefront ? { organizationId: q.storefront } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.entry.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      skip: q.skip,
      take: q.take,
      select: { id: true, slug: true, title: true, contentType: { select: { key: true } } },
    }),
    prisma.entry.count({ where }),
  ]);
  return {
    items: rows.map((r) => ({ id: r.id, type: r.contentType.key, slug: r.slug, title: r.title })),
    total,
  };
}
