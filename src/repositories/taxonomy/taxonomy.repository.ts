import { requestSitemapRegeneration } from "../../services/seo/sitemap/shards.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { recordPatternChange } from "../../services/seo/address-rules.js";
import { vocabularyPattern } from "../../services/seo/term-path.js";
import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import { Prisma, type Taxonomy, type Term } from "../../generated/prisma/client.js";
import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";
import { emit } from "../../services/events/emit.js";
import {
  TAXONOMY_CHANGED,
  TERM_CHANGED,
  type TaxonomyChangedPayload,
  type TermChangedPayload,
} from "../../modules/content/public/events.js";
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
  pathPattern?: string | null;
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
    ...(data.pathPattern !== undefined ? { pathPattern: data.pathPattern } : {}),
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

/** `content.taxonomy.changed`, in the transaction of the change. */
function taxonomyChanged(
  tx: Prisma.TransactionClient,
  taxonomy: { id: string; key: string },
  change: TaxonomyChangedPayload["change"],
) {
  return emit(tx, TAXONOMY_CHANGED, { taxonomyId: taxonomy.id, key: taxonomy.key, change });
}

/** `content.term.changed`, in the transaction of the change; `before` names a slug it moved from. */
async function termChanged(
  tx: Prisma.TransactionClient,
  term: { id: string; taxonomyId: string; slug: string },
  change: TermChangedPayload["change"],
  before?: { slug: string },
) {
  const taxonomy = await tx.taxonomy.findUniqueOrThrow({
    where: { id: term.taxonomyId },
    select: { key: true },
  });
  await emit(tx, TERM_CHANGED, {
    termId: term.id,
    taxonomyKey: taxonomy.key,
    slug: term.slug,
    ...(before && before.slug !== term.slug ? { previousSlug: before.slug } : {}),
    change,
  });
}

export function createTaxonomy(data: TaxonomyScalarData & { key: string; name: string }) {
  return prisma.$transaction(async (tx) => {
    const made = await tx.taxonomy.create({
      data: toTaxonomyWrite(data) as Prisma.TaxonomyCreateInput,
    });
    await taxonomyChanged(tx, made, "created");
    return made;
  });
}

export function updateTaxonomy(
  id: string,
  data: TaxonomyScalarData,
  addresses: {
    /** The instance's term pattern, which a vocabulary with none of its own has. */
    instancePattern: string;
    /** Whether a changed pattern leaves one redirect rule behind it (#304). */
    redirectOldAddresses: boolean;
  },
) {
  const change = async () => {
    let addressesMoved = false;
    const written = await prisma.$transaction(async (tx) => {
      const before =
        data.pathPattern === undefined
          ? null
          : await tx.taxonomy.findUniqueOrThrow({
              where: { id },
              select: { pathPattern: true },
            });
      const changed = await tx.taxonomy.update({ where: { id }, data: toTaxonomyWrite(data) });
      if (before) {
        addressesMoved = await recordPatternChange(tx, {
          subject: { kind: "vocabulary", key: changed.key },
          from: vocabularyPattern(before.pathPattern, addresses.instancePattern),
          to: vocabularyPattern(changed.pathPattern, addresses.instancePattern),
          keepOldAddresses: addresses.redirectOldAddresses,
        });
      }
      await taxonomyChanged(tx, changed, "updated");
      return changed;
    });
    if (addressesMoved) await bustRedirects();
    return written;
  };
  const write = change();
  // A vocabulary's path pattern moves every one of its term pages in the sitemap,
  // and retiring (or restoring) it takes them out (or puts them back).
  return data.pathPattern !== undefined || data.isActive !== undefined
    ? thenRebuildSitemap(write)
    : write;
}

/**
 * What still names a vocabulary (F-364): the content fields whose config points
 * at its key (nested in groups too), and the entries holding any of its terms.
 */
export async function countTaxonomyDependents(
  id: string,
  key: string,
): Promise<{ fields: number; entries: number }> {
  const [fields, entries] = await Promise.all([
    prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*)::bigint AS n
      FROM "content_field_definitions" f
      WHERE f."config" IS NOT NULL
        AND jsonb_path_exists(f."config", '$.** ? (@.taxonomyKey == $key)', jsonb_build_object('key', ${key}::text))
    `,
    prisma.entryTerm
      .findMany({
        where: { term: { taxonomyId: id } },
        select: { entryId: true },
        distinct: ["entryId"],
      })
      .then((rows) => rows.length),
  ]);
  return { fields: Number(fields[0]?.n ?? 0), entries };
}

export function deleteTaxonomy(id: string) {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.taxonomy.delete({ where: { id } });
    await taxonomyChanged(tx, deleted, "deleted");
    return deleted;
  });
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

/** A term beside the vocabulary it is in, for a list that spans them. */
const TERM_WITH_TAXONOMY = {
  taxonomy: { select: { id: true, key: true, name: true, isActive: true } },
} as const satisfies Prisma.TermInclude;

/** A page of terms across the vocabularies, each with the vocabulary it is in. */
export async function listTermsPage(options: {
  where: Prisma.TermWhereInput;
  orderBy: Prisma.TermOrderByWithRelationInput[];
  skip: number;
  take: number;
}) {
  const [rows, total] = await prisma.$transaction([
    prisma.term.findMany({
      ...options,
      include: TERM_WITH_TAXONOMY,
    }),
    prisma.term.count({ where: options.where }),
  ]);
  return { rows, total };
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

/** Terms are browse pages in the sitemap (F-417): a write to one asks for a rebuild once it has committed. */
function thenRebuildSitemap<T>(write: Promise<T>): Promise<T> {
  return write.then((result) => {
    requestSitemapRegeneration();
    return result;
  });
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
  return thenRebuildSitemap(
    prisma.$transaction(async (tx) => {
      // F-369: under the same lock a move takes, so a child is not given its path
      // from a parent that is being moved out from under it.
      await lockTaxonomyTree(tx, data.taxonomyId);
      const parent = parentId ? await tx.term.findUnique({ where: { id: parentId } }) : null;
      const { path, depth } = childPathDepth(parent);
      const made = await tx.term.create({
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
      await termChanged(tx, made, "created");
      return made;
    }),
  );
}

/** Update a term's scalar fields (not its tree position — see reorder/reparent). */
export function updateTerm(id: string, data: TermScalarData) {
  return thenRebuildSitemap(
    prisma.$transaction(async (tx) => {
      const before = await tx.term.findUnique({ where: { id }, select: { slug: true } });
      const changed = await tx.term.update({ where: { id }, data: toTermWrite(data) });
      await termChanged(tx, changed, "updated", before ?? undefined);
      return changed;
    }),
  );
}

export function deleteTerm(id: string) {
  // Cascades the subtree and the EntryTerm rows; the event names the term deleted.
  return thenRebuildSitemap(
    prisma.$transaction(async (tx) => {
      const deleted = await tx.term.delete({ where: { id } });
      await termChanged(tx, deleted, "deleted");
      return deleted;
    }),
  );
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
    const taxonomy = await tx.taxonomy.findUnique({
      where: { id: taxonomyId },
      select: { id: true, key: true },
    });
    if (taxonomy) await taxonomyChanged(tx, taxonomy, "reordered");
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
  return thenRebuildSitemap(
    prisma.$transaction((tx) => writeReparentStated(tx, term, newParent, descendants)),
  );
}

/**
 * The path and depth arithmetic is the shared one (M54 T54.3); this decides only
 * how to write the rows. Every descendant is rewritten, not just the moved
 * term, and the depth moves by one delta.
 */
async function writeReparent(
  tx: Prisma.TransactionClient,
  term: Pick<Term, "id" | "path" | "depth" | "taxonomyId">,
  newParent: Pick<Term, "id" | "path" | "depth"> | null,
  descendants: Term[],
) {
  const writes = reparentWrites(term, newParent, descendants);
  // The term still holds its OLD parentId here, so it is not among the rows
  // this aggregate sees. Callers only get here when the parent actually changes,
  // which is what makes that true.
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
}

/** A move on its own (`reparentTerm`): the moved term's fact, in the move's transaction. */
async function writeReparentStated(
  tx: Prisma.TransactionClient,
  term: Pick<Term, "id" | "path" | "depth" | "taxonomyId">,
  newParent: Pick<Term, "id" | "path" | "depth"> | null,
  descendants: Term[],
) {
  await writeReparent(tx, term, newParent, descendants);
  const moved = await tx.term.findUniqueOrThrow({ where: { id: term.id } });
  await termChanged(tx, moved, "updated");
}

/** Take the taxonomy's row for the rest of the transaction: its tree is judged and written under it. */
async function lockTaxonomyTree(tx: Prisma.TransactionClient, taxonomyId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "taxonomies" WHERE "id" = ${taxonomyId} FOR UPDATE
  `;
  return rows.length > 0;
}

export interface TermTreeState {
  taxonomy: Taxonomy;
  term: Term;
  newParent: Term | null;
  descendants: Term[];
}

/**
 * A term's move and its other changes as ONE write, judged under the taxonomy's
 * lock (F-368, F-369).
 *
 * The move used to commit first, in a transaction of its own, and the scalar
 * update after it: a slug that collided left the term moved with nothing said and
 * nothing busted. And the circle, depth and hierarchy were judged on rows read
 * before the transaction, so two moves at once could each be legal against the
 * tree as it was and a circle against the tree as it became. Now the taxonomy
 * row is taken first (`FOR UPDATE`), the term, its new parent and its subtree are
 * read under it, `check` judges that state and throws a refusal, and anything
 * thrown rolls the whole write back.
 *
 * `null` when the term is not in the taxonomy.
 */
export function updateTermInTree(
  taxonomyId: string,
  termId: string,
  plan: {
    /** `undefined`: no move was asked for. `null`: to the root. */
    newParentId: string | null | undefined;
    scalar: TermScalarData;
    check: (state: TermTreeState) => void;
  },
): Promise<Term | null> {
  return thenRebuildSitemap(
    prisma.$transaction(async (tx) => {
      if (!(await lockTaxonomyTree(tx, taxonomyId))) return null;
      const taxonomy = await tx.taxonomy.findUniqueOrThrow({ where: { id: taxonomyId } });
      const term = await tx.term.findUnique({ where: { id: termId } });
      if (!term || term.taxonomyId !== taxonomyId) return null;

      const wantsMove =
        plan.newParentId !== undefined && (plan.newParentId ?? null) !== term.parentId;
      if (wantsMove) {
        const newParent = plan.newParentId
          ? await tx.term.findUnique({ where: { id: plan.newParentId } })
          : null;
        const descendants = await tx.term.findMany({
          where: { taxonomyId, path: { startsWith: descendantPrefix(term) } },
        });
        plan.check({ taxonomy, term, newParent, descendants });
        await writeReparent(tx, term, newParent, descendants);
      }
      const changed = await tx.term.update({
        where: { id: termId },
        data: toTermWrite(plan.scalar),
      });
      // One fact for the move and the edit together, as they are one write.
      await termChanged(tx, changed, "updated", term);
      return changed;
    }),
  );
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

/** An entry's terms with their vocabularies, a vocabulary's together, each by name. */
export function findTermsOfEntry(entryId: string) {
  return prisma.term.findMany({
    where: { entries: { some: { entryId } } },
    include: TERM_WITH_TAXONOMY,
    orderBy: [{ taxonomy: { key: "asc" } }, { name: "asc" }, { id: "asc" }],
  });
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

/**
 * The entries, named `e`, a public read of a term counts and lists: one
 * predicate for the page, its total and the badge beside the term.
 *
 * `readable` is the reader's gate over `e` (`EntryReaderGate.sql("e")`). It was
 * not asked, so a members-only entry's title stood on its category's page (#336).
 */
function publicEntriesSql(readable: Prisma.Sql, storefront: string | null): Prisma.Sql {
  return Prisma.sql`e.status = 'PUBLISHED' AND e.deleted_at IS NULL AND e.is_template = false
    AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
    ${storefront ? Prisma.sql`AND e.organization_id = ${storefront}` : Prisma.empty}
    AND ${readable}`;
}

/** A page of the entry ids classified under any of `termIds` that a public reader may open, newest first. */
export async function publishedEntryPageForTerms(
  termIds: string[],
  skip: number,
  take: number,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null,
  readable: Prisma.Sql,
): Promise<{ ids: string[]; total: number }> {
  if (termIds.length === 0) return { ids: [], total: 0 };
  // The viewer is not a parameter because this read has only one: the endpoint
  // is tokenless (#742). Composing it into the `where` rather than filtering
  // the rows afterwards is what makes `total` and the page cut agree — an
  // after-the-fact filter passes a naive list test and leaks through both.
  const from = Prisma.sql`FROM entries e
    WHERE EXISTS (
        SELECT 1 FROM entry_terms et
        WHERE et.entry_id = e.id AND et.term_id = ANY(${termIds}::text[])
      )
      AND ${publicEntriesSql(readable, storefront)}`;
  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT e.id ${from}
      ORDER BY e.published_at DESC, e.created_at DESC, e.id ASC
      LIMIT ${take} OFFSET ${skip}`),
    prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS total ${from}`),
  ]);
  return { ids: rows.map((r) => r.id), total: totals[0]?.total ?? 0 };
}

/**
 * The active terms of every active hierarchical vocabulary that classifies a
 * content type: its categories (#64). A flat vocabulary is tags. Whether a
 * term's parents are active too is the caller's to follow.
 */
export async function activeCategoryTerms(
  typeKey: string,
  /** The vocabularies the type's own fields name, whatever types they list. */
  named: readonly string[],
) {
  return prisma.term.findMany({
    where: {
      isActive: true,
      taxonomy: {
        isActive: true,
        hierarchical: true,
        // Empty is any type, as everywhere the applicability is read.
        OR: [
          { key: { in: [...named] } },
          { contentTypeKeys: { isEmpty: true } },
          { contentTypeKeys: { has: typeKey } },
        ],
      },
    },
    select: {
      id: true,
      parentId: true,
      slug: true,
      name: true,
      depth: true,
      taxonomy: { select: { key: true } },
    },
    orderBy: [{ taxonomy: { key: "asc" } }, { sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
  });
}

// --- Facets -----------------------------------------------------------

/**
 * `{ termId: entryCount }` for a taxonomy, over the entries the term's own page
 * lists: a term whose badge said 5 above a list of 3 would be a worse answer
 * than either number alone (#742).
 */
export async function facetCounts(
  taxonomyId: string,
  /**
   * The storefront's organisation, or null for the whole instance (#1106). The
   * term is shared; what it counts is a shop's entries, so the badge agrees
   * with the list the same storefront is shown under it.
   */
  storefront: string | null,
  readable: Prisma.Sql,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ termId: string; count: number }[]>(Prisma.sql`
    SELECT et.term_id AS "termId", COUNT(*)::int AS count
    FROM entry_terms et
    JOIN terms t ON t.id = et.term_id AND t.taxonomy_id = ${taxonomyId}
    JOIN entries e ON e.id = et.entry_id
    WHERE ${publicEntriesSql(readable, storefront)}
    GROUP BY et.term_id
  `);
  return new Map(rows.map((r) => [r.termId, r.count]));
}
