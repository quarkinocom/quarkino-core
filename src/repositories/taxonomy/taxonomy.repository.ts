import { requestSitemapRegeneration } from "../../services/seo/sitemap/shards.js";
import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import type { Prisma, Term } from "../../generated/prisma/client.js";
import { PUBLIC_VIEWER, whereFor } from "../../services/authz/visibility.js";
import {
  ancestorIdsFromPath,
  childPathDepth,
  descendantPrefix,
  reparentWrites,
} from "../../services/tree/materialized-path.js";

/**
 * Taxonomy / Term / EntryTerm repository. A `Taxonomy` is a vocabulary; `Term`
 * rows form its tree as an adjacency list PLUS a materialized `path` (slash-
 * joined ancestor ids, own id excluded) + `depth`, so descendant and breadcrumb
 * queries are single indexed lookups. `EntryTerm` is the entry↔term M2M.
 *
 * Path convention: a root term has `path = "/"`, `depth = 0`; a child of a term
 * `P` has `path = P.path + P.id + "/"`, `depth = P.depth + 1`. A term's own id is
 * NOT in its path — so its descendants are exactly `path LIKE <term.path><term.id>/%`.
 */

export interface TaxonomyScalarData {
  key?: string;
  name?: string;
  description?: string | null;
  hierarchical?: boolean;
  contentTypeKeys?: string[];
  isActive?: boolean;
}

export interface TermScalarData {
  name?: string;
  slug?: string;
  description?: string | null;
  iconSlug?: string | null;
  imageAssetId?: string | null;
  specFormId?: string | null;
  metadata?: Prisma.InputJsonValue;
  isActive?: boolean;
}

/**
 * The materialized-path helpers, re-exported under the names taxonomy already
 * uses. The arithmetic itself lives in `services/tree/materialized-path.ts`
 * (M54 T54.3) so geography's tree computes it identically rather than similarly.
 */
export { ancestorIdsFromPath, childPathDepth, descendantPrefix };

function toTaxonomyWrite(data: TaxonomyScalarData) {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.hierarchical !== undefined ? { hierarchical: data.hierarchical } : {}),
    ...(data.contentTypeKeys !== undefined ? { contentTypeKeys: data.contentTypeKeys } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

function toTermWrite(data: TermScalarData) {
  return {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.slug !== undefined ? { slug: data.slug } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.iconSlug !== undefined ? { iconSlug: data.iconSlug } : {}),
    ...(data.imageAssetId !== undefined ? { imageAssetId: data.imageAssetId } : {}),
    ...(data.specFormId !== undefined ? { specFormId: data.specFormId } : {}),
    ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    // 🔴 `sortOrder` is deliberately NOT here (#881). A term's position is
    // assigned by `createTerm`, moved by `reparentTerm` and authored by
    // `reorderTerms`; a fourth way to write the column is a way to write one
    // that is not a permutation of anything, and it is the way that has no
    // check in front of it.
  };
}

// --- Taxonomy ---------------------------------------------------------

export async function listTaxonomiesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.TaxonomyWhereInput;
  orderBy?: Prisma.TaxonomyOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.taxonomy.findMany({ where, orderBy: orderBy ?? { createdAt: "asc" }, skip, take }),
    prisma.taxonomy.count({ where }),
  ]);
  return { rows, total };
}

export function findTaxonomyById(id: string) {
  return prisma.taxonomy.findUnique({ where: { id } });
}

export function findTaxonomyByKey(key: string) {
  return prisma.taxonomy.findUnique({ where: { key } });
}

export function createTaxonomy(data: TaxonomyScalarData & { key: string; name: string }) {
  return prisma.taxonomy.create({ data: toTaxonomyWrite(data) as Prisma.TaxonomyCreateInput });
}

export function updateTaxonomy(id: string, data: TaxonomyScalarData) {
  return prisma.taxonomy.update({ where: { id }, data: toTaxonomyWrite(data) });
}

export function deleteTaxonomy(id: string) {
  return prisma.taxonomy.delete({ where: { id } });
}

// --- Term -------------------------------------------------------------

/** Every term of a taxonomy, ordered for deterministic tree assembly. */
export function countTermsInTaxonomy(taxonomyId: string): Promise<number> {
  return prisma.term.count({ where: { taxonomyId } });
}

export function listTerms(taxonomyId: string) {
  return prisma.term.findMany({
    where: { taxonomyId },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export function findTermById(id: string) {
  return prisma.term.findUnique({ where: { id } });
}

/**
 * One term with the `isActive` flag of the taxonomy it belongs to (#1041).
 *
 * A term's own liveness is two columns in two tables, and reading only the
 * term's gets the answer wrong for every term in a retired taxonomy. The public
 * collection read already joins both (`t."is_active" AND tax."is_active"`);
 * this is the same question asked at a write, from the same two columns, so the
 * two surfaces cannot come to disagree about what a live term is.
 */
export function findTermWithTaxonomyActivity(id: string) {
  return prisma.term.findUnique({
    where: { id },
    include: { taxonomy: { select: { isActive: true } } },
  });
}

export function findTermBySlug(taxonomyId: string, slug: string) {
  return prisma.term.findUnique({ where: { taxonomyId_slug: { taxonomyId, slug } } });
}

/**
 * Create a term under `parentId` (or a root when null); its `path`/`depth` are
 * derived from the parent — never client-supplied.
 */
export async function createTerm(
  data: TermScalarData & {
    taxonomyId: string;
    name: string;
    slug: string;
    parentId?: string | null;
  },
) {
  const parentId = data.parentId ?? null;
  // One transaction, because the position is read from the siblings and then
  // written beside them (#881): a delete committing between the two would leave
  // the new term above a gap it could have filled.
  const created = await prisma.$transaction(async (tx) => {
    const parent = parentId ? await tx.term.findUnique({ where: { id: parentId } }) : null;
    const { path, depth } = childPathDepth(parent);
    return tx.term.create({
      data: {
        taxonomyId: data.taxonomyId,
        parentId,
        path,
        depth,
        // Appended after its last sibling, so a fresh vocabulary has the order
        // it was authored in rather than three rows tied at 0 and resolved by
        // `createdAt`. The scope is the full sibling key — taxonomy AND parent.
        sortOrder: await nextSortOrder(tx, tx.term, { taxonomyId: data.taxonomyId, parentId }),
        ...toTermWrite(data),
      } as Prisma.TermUncheckedCreateInput,
    });
  });
  requestSitemapRegeneration();
  return created;
}

/** Update a term's scalar fields (not its tree position — see reorder/reparent). */
export async function updateTerm(id: string, data: TermScalarData) {
  const term = await prisma.term.update({ where: { id }, data: toTermWrite(data) });
  // Terms are browse pages in the sitemap (F-417).
  requestSitemapRegeneration();
  return term;
}

export async function deleteTerm(id: string) {
  const term = await prisma.term.delete({ where: { id } }); // cascades the subtree + EntryTerm rows
  requestSitemapRegeneration();
  return term;
}

/** All descendants of a term (any depth), via the materialized path. */
export function descendantsOf(term: Pick<Term, "id" | "path" | "taxonomyId">) {
  return prisma.term.findMany({
    where: { taxonomyId: term.taxonomyId, path: { startsWith: descendantPrefix(term) } },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }],
  });
}

/** The ancestors of a term (root → parent), from its path. */
export function ancestorsOf(term: Pick<Term, "path">) {
  const ids = ancestorIdsFromPath(term.path);
  if (ids.length === 0) return Promise.resolve<Term[]>([]);
  return prisma.term
    .findMany({ where: { id: { in: ids } } })
    .then((rows) => ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is Term => !!r));
}

/** Persist a new sibling order under one parent (sortOrder = index), atomically. */
export function reorderTerms(
  taxonomyId: string,
  parentId: string | null,
  orderedTermIds: string[],
) {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.term.findMany({
      where: { taxonomyId, parentId },
      select: { id: true },
    });
    // The sibling set is read here rather than handed down: the service read it
    // one statement earlier, which made the totality check a check-then-act
    // against a set another request could have grown (#975).
    assertPermutation(
      siblings.map((row) => row.id),
      orderedTermIds,
      "term.reorder_siblings",
    );
    for (const [index, id] of orderedTermIds.entries()) {
      await tx.term.updateMany({ where: { id, taxonomyId }, data: { sortOrder: index } });
    }
  });
}

/**
 * Move a term under `newParent` (or to root when null), rebuilding the
 * materialized `path`/`depth` for the term AND its entire subtree in one
 * transaction. Descendant paths are rewritten by prefix-replacement, and their
 * depth is shifted by the same delta as the moved term.
 *
 * The moved term also takes a **new position**, at the end of its new siblings
 * (#881). It used to carry its old index across: a term at 2 under one parent
 * landed beside a term at 0 under another and shared a position with whatever
 * was already there, which is the create defect re-created by a move. Its
 * descendants keep theirs — they are still each other's siblings, and their
 * order was authored.
 */
export async function reparentTerm(
  term: Pick<Term, "id" | "path" | "depth" | "taxonomyId">,
  newParent: Pick<Term, "id" | "path" | "depth"> | null,
) {
  const descendants = await prisma.term.findMany({
    where: { taxonomyId: term.taxonomyId, path: { startsWith: descendantPrefix(term) } },
  });

  // The path and depth arithmetic is the shared one (M54 T54.3); this function
  // decides only which rows to read and how to write them. Every descendant is
  // rewritten, not just the moved term — and the depth moves by one delta.
  const writes = reparentWrites(term, newParent, descendants);

  const moved = await prisma.$transaction(async (tx) => {
    // The term still holds its OLD parentId here, so it is not among the rows
    // this aggregate sees. The service only reaches this function when the
    // parent actually changes, which is what makes that true.
    const sortOrder = await nextSortOrder(tx, tx.term, {
      taxonomyId: term.taxonomyId,
      parentId: writes.node.parentId,
    });
    await tx.term.update({
      where: { id: writes.node.id },
      data: {
        parentId: writes.node.parentId,
        path: writes.node.path,
        depth: writes.node.depth,
        sortOrder,
      },
    });
    for (const d of writes.descendants) {
      await tx.term.update({ where: { id: d.id }, data: { path: d.path, depth: d.depth } });
    }
  });
  requestSitemapRegeneration();
  return moved;
}

// --- EntryTerm (assignment) ------------------------------------------

export function assignTerms(entryId: string, termIds: string[]) {
  if (termIds.length === 0) return Promise.resolve({ count: 0 });
  return prisma.entryTerm.createMany({
    data: termIds.map((termId) => ({ entryId, termId })),
    skipDuplicates: true,
  });
}

export function unassignTerms(entryId: string, termIds: string[]) {
  return prisma.entryTerm.deleteMany({ where: { entryId, termId: { in: termIds } } });
}

export function unassignAllTerms(entryId: string) {
  return prisma.entryTerm.deleteMany({ where: { entryId } });
}

export function listTermIdsForEntry(entryId: string): Promise<string[]> {
  return prisma.entryTerm
    .findMany({ where: { entryId }, select: { termId: true } })
    .then((rows) => rows.map((r) => r.termId));
}

/** Batch-resolve term ids to their taxonomy `key` (for membership validation). */
export async function resolveTermTaxonomyKeys(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.term.findMany({
    where: { id: { in: ids } },
    select: { id: true, taxonomy: { select: { key: true } } },
  });
  return new Map(rows.map((r) => [r.id, r.taxonomy.key]));
}

/** Resolve the terms of many entries in ONE query (no N+1), with taxonomy key. */
export function termsForEntries(entryIds: string[]) {
  if (entryIds.length === 0) return Promise.resolve([]);
  return prisma.entryTerm.findMany({
    where: { entryId: { in: entryIds } },
    include: { term: { include: { taxonomy: { select: { key: true } } } } },
  });
}

/**
 * Resolve public content-list `?terms=` slugs to concrete term-id groups for a
 * content type. Only ACTIVE terms in ACTIVE taxonomies that apply to the type
 * (contentTypeKeys empty = any, or contains the key) are considered. With
 * `includeSubtree`, each matched term expands to its active descendant subtree
 * (via the materialized path). Returns a map keyed by the resolved slug; a slug
 * with no match is simply absent (the caller decides AND/OR semantics).
 */
export async function termIdsBySlugForType(
  typeKey: string,
  slugs: string[],
  includeSubtree: boolean,
): Promise<Map<string, string[]>> {
  const wanted = [...new Set(slugs.map((s) => s.trim()).filter(Boolean))];
  if (wanted.length === 0) return new Map();

  const active = await prisma.taxonomy.findMany({
    where: { isActive: true },
    select: { id: true, contentTypeKeys: true },
  });
  // A taxonomy applies to the type when it targets no specific types (empty =
  // any) or explicitly lists this type key.
  const taxonomyIds = active
    .filter((t) => t.contentTypeKeys.length === 0 || t.contentTypeKeys.includes(typeKey))
    .map((t) => t.id);
  if (taxonomyIds.length === 0) return new Map();

  const base = await prisma.term.findMany({
    where: { taxonomyId: { in: taxonomyIds }, slug: { in: wanted }, isActive: true },
  });
  if (base.length === 0) return new Map();

  const groups = new Map<string, Set<string>>();
  for (const term of base) {
    const set = groups.get(term.slug) ?? new Set<string>();
    set.add(term.id);
    groups.set(term.slug, set);
  }

  if (includeSubtree) {
    const descendants = await prisma.term.findMany({
      where: {
        isActive: true,
        OR: base.map((t) => ({
          taxonomyId: t.taxonomyId,
          path: { startsWith: descendantPrefix(t) },
        })),
      },
    });
    for (const d of descendants) {
      for (const term of base) {
        if (d.taxonomyId === term.taxonomyId && d.path.startsWith(descendantPrefix(term))) {
          groups.get(term.slug)!.add(d.id);
        }
      }
    }
  }

  return new Map([...groups].map(([slug, set]) => [slug, [...set]]));
}

/** A page of PUBLISHED entry ids classified under any of `termIds`, newest first. */
export async function publishedEntryPageForTerms(
  termIds: string[],
  skip: number,
  take: number,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null,
): Promise<{ ids: string[]; total: number }> {
  if (termIds.length === 0) return { ids: [], total: 0 };
  // The viewer is not a parameter because this read has only one: the endpoint
  // is tokenless (#742). Composing it into the `where` rather than filtering
  // the rows afterwards is what makes `total` and the page cut agree — an
  // after-the-fact filter passes a naive list test and leaks through both.
  const where = {
    status: "PUBLISHED" as const,
    deletedAt: null,
    terms: { some: { termId: { in: termIds } } },
    ...whereFor(PUBLIC_VIEWER),
    ...(storefront ? { organizationId: storefront } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.entry.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      skip,
      take,
      select: { id: true },
    }),
    prisma.entry.count({ where }),
  ]);
  return { ids: rows.map((r) => r.id), total };
}

// --- Facets -----------------------------------------------------------

/** `{ termId: entryCount }` for a taxonomy; `publishedOnly` counts live entries. */
export async function facetCounts(
  taxonomyId: string,
  publishedOnly: boolean,
  /**
   * The storefront's organisation, or null for the whole instance (#1106). The
   * term is shared; what it counts is a shop's entries, so the badge agrees
   * with the list the same storefront is shown under it.
   */
  storefront: string | null,
): Promise<Map<string, number>> {
  const rows = await prisma.entryTerm.groupBy({
    by: ["termId"],
    where: {
      term: { taxonomyId },
      // The same viewer as the term page's own list (#742). Both callers of
      // this function are the public read service, and a term whose badge said
      // 5 above a list of 3 would be a worse answer than either number alone.
      ...(publishedOnly || storefront
        ? {
            entry: {
              ...(publishedOnly
                ? { status: "PUBLISHED" as const, deletedAt: null, ...whereFor(PUBLIC_VIEWER) }
                : {}),
              ...(storefront ? { organizationId: storefront } : {}),
            },
          }
        : {}),
    },
    _count: { termId: true },
  });
  return new Map(rows.map((r) => [r.termId, r._count.termId]));
}
