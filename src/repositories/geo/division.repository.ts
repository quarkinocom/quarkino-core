import { prisma } from "../../database/prisma.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import { Prisma, type Division } from "../../generated/prisma/client.js";
import {
  childPathDepth,
  descendantPrefix,
  reparentWrites,
} from "../../services/tree/materialized-path.js";

/**
 * Reading and writing the division tree (M54 T54.3).
 *
 * Every path and depth here is DERIVED — computed by the shared arithmetic in
 * `services/tree/materialized-path.ts`, never accepted from a caller (T54.4
 * AC 6). This file decides which rows to read and how to write them; it does no
 * arithmetic of its own, which is what keeps the two trees in this repository
 * computing identically rather than similarly.
 */

/**
 * The one lock every write that depends on the SHAPE of the tree takes (F-324):
 * a move rewrites the paths of a whole subtree, and a create derives its path
 * from its parent. Without it a place added under a subtree while the subtree is
 * being moved keeps the path from before the move, and every prefix read of the
 * tree is then wrong with no error anywhere. Coarse on purpose (one lock for the
 * tree, not one per subtree): moves are rare and a move holds it for one
 * transaction. Transaction-scoped, so a commit or a rollback releases it.
 */
export async function lockTree(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('divisions:tree'))`;
}

/** The node shape the tree arithmetic needs, which is all most of this file passes around. */
export type DivisionNode = Pick<Division, "id" | "path" | "depth">;

export function findDivision(id: string) {
  return prisma.division.findUnique({ where: { id } });
}

/** Every descendant of a division, at any depth — one indexed prefix scan. */
export function findDescendants(node: DivisionNode) {
  return prisma.division.findMany({
    where: { path: { startsWith: descendantPrefix(node) } },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }],
  });
}

export function countChildren(id: string) {
  return prisma.division.count({ where: { parentId: id } });
}

/** The same count for several places at once; one with no child is absent. */
export async function countChildrenOf(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.division.groupBy({
    by: ["parentId"],
    where: { parentId: { in: ids } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.parentId!, row._count._all]));
}

export interface DivisionCreateData {
  name: string;
  level: Division["level"];
  parentId?: string | null;
  latitude?: Prisma.Decimal | number | null;
  longitude?: Prisma.Decimal | number | null;
  isoCode?: string | null;
  countryCode?: string | null;
  isActive?: boolean;
}

/**
 * Create a division under `parent`, with its path and depth derived.
 *
 * The caller supplies a name, a level, a parent and optionally coordinates —
 * and nothing else (T54.4 AC 8). An endpoint that accepted a `path` would be a
 * defect, because a caller-supplied path can name ancestors the row does not
 * have and every subtree read downstream would believe it.
 */
export function createDivision(data: DivisionCreateData, parent: DivisionNode | null) {
  const parentId = parent?.id ?? null;
  // Appended after its last sibling, in the transaction that creates it (#936
  // census). It used to take the column default of 0, so every division under
  // one parent tied and the order a reader saw was decided by the tiebreaker —
  // the same state #881 and #936 found on the other two trees.
  //
  // `sortOrder` stays out of the caller's data on purpose, and the argument is
  // already written down one file over: `division.schemas.ts` leaves it out of
  // both bodies because "a create that took a sortOrder would let one caller
  // renumber a set another was ordering". That was the house position on this
  // surface before this wave; what was missing is that leaving it out is only
  // half of it — something still has to assign one.
  return prisma.$transaction(async (tx) => {
    await lockTree(tx);
    // The parent is read again under the lock: a move that finished while this
    // create waited has given it another path, and the child's is derived from it.
    const fresh = parent ? await tx.division.findUnique({ where: { id: parent.id } }) : null;
    if (parent && !fresh) throw new BadRequestError({ messageKey: "geo.parent_not_found" });
    const { path, depth } = childPathDepth(fresh);
    return tx.division.create({
      data: {
        name: data.name,
        level: data.level,
        parentId,
        path,
        depth,
        latitude: data.latitude ?? null,
        longitude: data.longitude ?? null,
        isoCode: data.isoCode ?? null,
        countryCode: data.countryCode ?? null,
        sortOrder: await nextSortOrder(tx, tx.division, { parentId }),
      },
    });
  });
}

/** Update the fields a caller owns. `path`, `depth` and `parentId` are not among them. */
export function updateDivision(id: string, data: Partial<Omit<DivisionCreateData, "parentId">>) {
  return prisma.division.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.level !== undefined ? { level: data.level } : {}),
      ...(data.latitude !== undefined ? { latitude: data.latitude } : {}),
      ...(data.longitude !== undefined ? { longitude: data.longitude } : {}),
      ...(data.isoCode !== undefined ? { isoCode: data.isoCode } : {}),
      ...(data.countryCode !== undefined ? { countryCode: data.countryCode } : {}),
      ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
      // 🔴 `sortOrder` is not here (#936 census). `division.schemas.ts` already
      // kept it out of both request bodies — "a create that took a sortOrder
      // would let one caller renumber a set another was ordering" — so this
      // branch could never fire, and a dead writer of an ordered column is a
      // live one the day somebody adds the property back to the schema.
    },
  });
}

/**
 * Move a division and its whole subtree, in ONE transaction (AC 5).
 *
 * The rewrite is computed by the shared `reparentWrites` — the same function
 * `reparentTerm` calls — so the two trees cannot drift on the arithmetic that
 * is hardest to see wrong: every descendant's path is re-prefixed AND its depth
 * shifts by one delta. An implementation that rewrote paths and left depths
 * behind would pass any test that only read the moved node.
 *
 * One transaction, so a partial move is impossible (T54.4 AC 10). A half-moved
 * subtree is rows whose path names an ancestor that no longer contains them,
 * and every prefix read downstream would be wrong with no error anywhere.
 */
export async function reparentDivision(stale: DivisionNode, staleParent: DivisionNode | null) {
  return prisma.$transaction(async (tx) => {
    await lockTree(tx);
    // The two ends are read again under the lock too: their paths are the input
    // of every rewrite below, and a move that ran first has changed them.
    const node = await tx.division.findUnique({ where: { id: stale.id } });
    if (!node) throw new NotFoundError({ messageKey: "geo.not_found" });
    const newParent = staleParent
      ? await tx.division.findUnique({ where: { id: staleParent.id } })
      : null;
    if (staleParent && !newParent)
      throw new BadRequestError({ messageKey: "geo.parent_not_found" });
    // The subtree is read INSIDE the transaction and under the lock (F-324): a
    // place added to it before the lock was taken is among the descendants, and
    // one added after waits for this move to commit and takes the new path.
    const descendants = await tx.division.findMany({
      where: { path: { startsWith: descendantPrefix(node) } },
      orderBy: [{ depth: "asc" }, { sortOrder: "asc" }],
    });
    const writes = reparentWrites(node, newParent, descendants);
    await tx.division.update({
      where: { id: writes.node.id },
      data: { parentId: writes.node.parentId, path: writes.node.path, depth: writes.node.depth },
    });
    for (const d of writes.descendants) {
      await tx.division.update({ where: { id: d.id }, data: { path: d.path, depth: d.depth } });
    }
  });
}

/**
 * Delete a place with its translations, in one transaction (F-325): a
 * `Translation` row is keyed by `entityType` and `entityId` with no foreign key,
 * so nothing else removes it, and the rows would stay for ever pointing at a
 * place that is gone.
 */
export function deleteDivision(id: string) {
  return prisma.$transaction(async (tx) => {
    await tx.translation.deleteMany({ where: { entityType: "division", entityId: id } });
    return tx.division.delete({ where: { id } });
  });
}

/**
 * The names of the shipping zones that list a place by id (F-323). A zone keeps
 * places as bare ids (see the schema comment), so a deleted place silently
 * narrows the zone; the operator is told before, not after.
 *
 * Read across organisations on purpose: places belong to the instance, and a
 * zone of any organisation that names one is a reason not to remove it.
 */
export async function findZoneNamesNamingDivision(divisionId: string): Promise<string[]> {
  // Raw SQL, as `findPromotionsNamingDivision` reads the promotions: the tree is
  // the kernel's and the zones are the shipping module's, and a client read of
  // its table from here is a boundary the dependency check does not let grow.
  const zones = await prisma.$queryRaw<{ name: string }[]>`
    SELECT "name" FROM "shipping_zones" WHERE ${divisionId} = ANY("division_ids") ORDER BY "name"
  `;
  return zones.map((z) => z.name);
}

/**
 * Every address inside a division — at any depth — in ONE query (T54.5 AC 2).
 *
 * "Is this address in Tehran province" is a prefix comparison, not a walk up
 * parents: a neighbourhood's path already contains the province's id, so the
 * whole subtree is `path LIKE '<prefix>%'` plus the node itself. One indexed
 * scan whether the address is a province away or four levels down.
 */
export function findAddressesWithinDivision(node: DivisionNode) {
  return prisma.address.findMany({
    where: {
      division: { OR: [{ id: node.id }, { path: { startsWith: descendantPrefix(node) } }] },
    },
  });
}

/** One row of {@link groupAddressesByAncestorLevel}. */
export interface AddressesByDivision {
  divisionId: string;
  divisionName: string;
  addressCount: bigint;
}

/**
 * Count addresses grouped by their ancestor at a given level — "orders by
 * province" (T54.5 AC 6).
 *
 * ## One query, and its cost does not scale with the tree's depth
 *
 * That is the acceptance criterion, and it is the whole reason the path is
 * materialized. The alternative — resolve each address's division, then walk
 * its parents until a `PROVINCE` turns up — is a query per level per address,
 * and it gets slower as the tree gets deeper, which is exactly when a report
 * matters most.
 *
 * The join condition IS the prefix test: an address's division `d` is inside
 * ancestor `a` when `d.path` starts with `a.path || a.id || '/'`, or when it IS
 * `a`. Written as raw SQL because the ancestor join is a self-join Prisma has no
 * shape for, and because it must stay ONE statement to mean anything.
 *
 * Deliberately NOT filtered to a country or a parent: a caller that wants a
 * subtree passes the level it wants and filters the result, and adding a second
 * optional predicate here would invite the version of this query that takes an
 * id and quietly walks.
 */
export function groupAddressesByAncestorLevel(
  level: Division["level"],
): Promise<AddressesByDivision[]> {
  return prisma.$queryRaw<AddressesByDivision[]>`
    SELECT a."id"   AS "divisionId",
           a."name" AS "divisionName",
           COUNT(addr."id") AS "addressCount"
      FROM "divisions" a
      JOIN "divisions" d
        ON d."id" = a."id" OR d."path" LIKE a."path" || a."id" || '/%'
      JOIN "addresses" addr
        ON addr."division_id" = d."id"
     WHERE a."level" = ${level}::"division_level"
     GROUP BY a."id", a."name"
     ORDER BY a."name"
  `;
}

// --- the admin surface (T54.4) ---------------------------------------------

/** Several divisions by id, in one query — the ancestor hydration a search needs. */
export function findDivisionsByIds(ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.division.findMany({ where: { id: { in: ids } } });
}

/** The immediate children of a division, level and id only — the level-change check. */
export function findChildLevels(id: string) {
  return prisma.division.findMany({ where: { parentId: id }, select: { id: true, level: true } });
}

/** Every sibling id under one parent (`null` = the roots). */
export async function findSiblingIds(parentId: string | null): Promise<Set<string>> {
  const rows = await prisma.division.findMany({ where: { parentId }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

/**
 * Persist a sibling order — one `sortOrder` per position, in one transaction.
 *
 * `Term`'s precedent exactly (`reorderTerms`), and the reason it is per sibling
 * set rather than global: a global order makes inserting one city renumber every
 * place in the world.
 */
export function reorderDivisions(parentId: string | null, orderedIds: string[]) {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.division.findMany({
      where: { parentId },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { id: true, sortOrder: true },
    });
    // F-322: the request may name a subset. The places it lists come first, in
    // the order given, and the others follow in the order they already had, so
    // a set too large for one request can still be arranged and a drag of one
    // row does not need the whole list. What is written is always the whole set.
    const listed = new Set(orderedIds);
    const final = [...orderedIds, ...siblings.map((row) => row.id).filter((id) => !listed.has(id))];
    // 🔴 The sixth reorder surface, and the one no issue named — found by the
    // census #975 asked for rather than by a report (wave 6 §2.1). The final
    // order must still be each sibling exactly once: an id of another set or a
    // repeated id makes it something else.
    assertPermutation(
      siblings.map((row) => row.id),
      final,
      "geo.reorder_siblings",
    );
    const held = new Map(siblings.map((row) => [row.id, row.sortOrder]));
    for (const [index, id] of final.entries()) {
      if (held.get(id) === index) continue;
      await tx.division.updateMany({ where: { id, parentId }, data: { sortOrder: index } });
    }
    return final;
  });
}

/**
 * One page of divisions (T54.4 AC 3).
 *
 * Bounded, always. A country with fifty thousand neighbourhoods is a real shape
 * and an unpaginated read of it is a response nobody can render and a query
 * nobody can cancel — which is why this is the only list read the admin surface
 * has, and why the tree is browsed one sibling set at a time.
 */
export async function listDivisionsPage(params: {
  filter: Prisma.DivisionWhereInput;
  orderBy: Prisma.DivisionOrderByWithRelationInput[];
  skip: number;
  take: number;
}) {
  const [rows, total] = await Promise.all([
    prisma.division.findMany({
      where: params.filter,
      orderBy: params.orderBy,
      skip: params.skip,
      take: params.take,
    }),
    prisma.division.count({ where: params.filter }),
  ]);
  return { rows, total };
}

/**
 * Divisions whose name matches `q` in ANY locale (T54.4 AC 4).
 *
 * Two sources, because a place's name lives in two: the authoring-locale column
 * on the row, and every other locale in `translations` under
 * `entityType: "division"`. A search that read only the column would fail the
 * operator running a Persian panel, whose whole tree is translated — and the
 * failure would be silent, because an empty result looks like "no such place".
 *
 * Both now meet in `divisions.search_text`, which database triggers keep as
 * every name of the place, normalised (the column's comment in `places.prisma`).
 * The count and the page come from the same predicate (#531's rule), and the
 * trigram index serves the `LIKE '%…%'`.
 */
export async function searchDivisionsPage(params: {
  q: string;
  level?: Division["level"];
  isActive?: boolean;
  skip: number;
  take: number;
}) {
  // One normaliser for the stored text and for the query, in the database
  // (`division_search_normalise`), so "شاهين شهر" finds "شاهین‌شهر" and
  // "tehran" finds "Tehrān". `search_text` carries every name of the place in
  // every locale, kept current by triggers, so a translated name needs no
  // second read. A query that normalises to nothing (only punctuation or
  // spaces) matches nothing rather than everything.
  const level = params.level ?? null;
  const isActive = params.isActive ?? null;
  const matches = Prisma.sql`
    FROM "divisions" d,
         LATERAL (SELECT division_search_normalise(${params.q}) AS needle) n
   WHERE n.needle <> ''
     AND d."search_text" LIKE '%' || n.needle || '%'
     AND (${level}::"division_level" IS NULL OR d."level" = ${level}::"division_level")
     AND (${isActive}::boolean IS NULL OR d."is_active" = ${isActive}::boolean)`;
  const [hits, counted] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT d."id" ${matches}
       ORDER BY d."depth" ASC, d."name" ASC, d."id" ASC
       LIMIT ${params.take} OFFSET ${params.skip}`,
    prisma.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total ${matches}`,
  ]);
  const ids = hits.map((hit) => hit.id);
  const found = await prisma.division.findMany({ where: { id: { in: ids } } });
  const byId = new Map(found.map((row) => [row.id, row]));
  const rows = ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  return { rows, total: Number(counted[0]?.total ?? 0) };
}

/**
 * The promotions whose PUBLISHED rules name this place (M54 T54.7 AC 5).
 *
 * The declared answer to "what happens when somebody deletes a division a live
 * rulebook gates on" is: they cannot. The alternative is worse and it is silent
 * — the rule keeps the id, the id resolves to nothing, and every code behind
 * that promotion stops applying with no error anywhere and nothing for an
 * operator to read.
 *
 * The version a promotion publishes NOW, not every one it ever did (#349): the
 * older ones cannot be edited or deleted, so a place one of them named could
 * never be removed, whatever the operator did to the promotion. A basket still
 * held to an older version reads the place as gone, as it does when a place is
 * moved: its buyer is outside it. A draft is a promise to nobody.
 */
export async function findPromotionsNamingDivision(
  divisionId: string,
): Promise<{ id: string; name: string }[]> {
  return prisma.$queryRaw<{ id: string; name: string }[]>`
    SELECT b."id", b."name"
      FROM "coupon_rulebooks" b
      JOIN "coupon_rulebook_versions" v ON v."id" = b."published_version_id"
     WHERE EXISTS (
       SELECT 1 FROM jsonb_array_elements(v."rules") AS r
        WHERE r->>'type' = 'SHIP_TO_DIVISION'
          AND jsonb_exists(r->'config'->'divisionIds', ${divisionId})
     )
     ORDER BY b."name", b."id"`;
}
