import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";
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
  /**
   * The reader's gate over `entries`, which this query names `e`
   * (`EntryReaderGate.sql("e")`): what they are entitled to, and the date rules.
   */
  readable: Prisma.Sql;
}

/**
 * Reverse resolution: the entries of type `fromTypeKey` whose REFERENCE field
 * `fromFieldKey` points at `toEntryId` and which the reader may open —
 * newest-first, with a total. Powers "articles by this author", "programs using
 * this method", etc.
 *
 * 🔒 The page and the total share ONE predicate (#336): published, not deleted,
 * not a template, not restricted to a role, in the storefront's organisation, and
 * readable by whoever asks. It used to stop at the first two and the storefront,
 * so a members-only article's title and slug were printed on its author's page.
 */
export async function listPublishedReferrers(
  q: ReferrerQuery,
): Promise<{ items: PublicEntrySummary[]; total: number }> {
  const from = Prisma.sql`
    FROM entries e JOIN content_types ct ON ct.id = e.content_type_id
    WHERE ct.key = ${q.fromTypeKey}
      AND e.status = 'PUBLISHED' AND e.deleted_at IS NULL AND e.is_template = false
      AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
      AND EXISTS (
        SELECT 1 FROM entry_references r
        WHERE r.from_entry_id = e.id
          AND r.to_entry_id = ${q.toEntryId} AND r.field_key = ${q.fromFieldKey}
      )
      ${q.storefront ? Prisma.sql`AND e.organization_id = ${q.storefront}` : Prisma.empty}
      AND ${q.readable}`;
  const [items, totals] = await Promise.all([
    prisma.$queryRaw<PublicEntrySummary[]>(Prisma.sql`
      SELECT e.id, ct.key AS type, e.slug, e.title ${from}
      ORDER BY e.published_at DESC, e.created_at DESC, e.id ASC
      LIMIT ${q.take} OFFSET ${q.skip}`),
    prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS total ${from}`),
  ]);
  return { items, total: totals[0]?.total ?? 0 };
}
