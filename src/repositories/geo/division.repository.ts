import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import type { Division, Prisma } from "../../generated/prisma/client.js";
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

export interface DivisionCreateData {
  name: string;
  level: Division["level"];
  parentId?: string | null;
  latitude?: Prisma.Decimal | number | null;
  longitude?: Prisma.Decimal | number | null;
  isoCode?: string | null;
  countryCode?: string | null;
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
  const { path, depth } = childPathDepth(parent);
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
export async function reparentDivision(node: DivisionNode, newParent: DivisionNode | null) {
  const descendants = await findDescendants(node);
  const writes = reparentWrites(node, newParent, descendants);

  return prisma.$transaction([
    prisma.division.update({
      where: { id: writes.node.id },
      data: { parentId: writes.node.parentId, path: writes.node.path, depth: writes.node.depth },
    }),
    ...writes.descendants.map((d) =>
      prisma.division.update({ where: { id: d.id }, data: { path: d.path, depth: d.depth } }),
    ),
  ]);
}

export function deleteDivision(id: string) {
  return prisma.division.delete({ where: { id } });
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
    const siblings = await tx.division.findMany({ where: { parentId }, select: { id: true } });
    // 🔴 The sixth reorder surface, and the one no issue named — found by the
    // census #975 asked for rather than by a report (wave 6 §2.1).
    assertPermutation(
      siblings.map((row) => row.id),
      orderedIds,
      "geo.reorder_siblings",
    );
    for (const [index, id] of orderedIds.entries()) {
      await tx.division.updateMany({ where: { id, parentId }, data: { sortOrder: index } });
    }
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
 * The translation half is resolved to ids first and folded into ONE `where`, so
 * the count and the rows come from the same predicate (#531's rule) and the
 * whole search is two queries whatever the tree's depth.
 */
export async function searchDivisionsPage(params: {
  q: string;
  level?: Division["level"];
  skip: number;
  take: number;
}) {
  const translated = await prisma.translation.findMany({
    where: {
      entityType: "division",
      field: "name",
      value: { contains: params.q, mode: "insensitive" },
    },
    select: { entityId: true },
    // Bounded like everything else: a one-character query must not pull the
    // whole translation table into memory to build an `IN` list.
    take: 500,
  });

  const where: Prisma.DivisionWhereInput = {
    ...(params.level ? { level: params.level } : {}),
    OR: [
      { name: { contains: params.q, mode: "insensitive" } },
      ...(translated.length > 0 ? [{ id: { in: translated.map((t) => t.entityId) } }] : []),
    ],
  };

  const [rows, total] = await Promise.all([
    prisma.division.findMany({
      where,
      orderBy: [{ depth: "asc" }, { name: "asc" }, { id: "asc" }],
      skip: params.skip,
      take: params.take,
    }),
    prisma.division.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Is this place named by a PUBLISHED promotion (M54 T54.7 AC 5)?
 *
 * The declared answer to "what happens when somebody deletes a division a live
 * rulebook gates on" is: they cannot. The alternative is worse and it is silent
 * — the frozen rule keeps the id, the id resolves to nothing, and every code
 * behind that promotion stops applying with no error anywhere and nothing for
 * an operator to read.
 *
 * Every `coupon_rulebook_versions` row IS published (it is written at publish
 * time), so there is no status to filter on. The scan is over the frozen rules
 * rather than the draft: a draft naming a place nobody has published is not yet
 * a promise to anybody.
 */
export async function isNamedByPublishedPromotion(divisionId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ one: number }[]>`
    SELECT 1 AS one
      FROM "coupon_rulebook_versions" v,
           LATERAL jsonb_array_elements(v."rules") AS r
     WHERE r->>'type' = 'SHIP_TO_DIVISION'
       AND jsonb_exists(r->'config'->'divisionIds', ${divisionId})
     LIMIT 1
  `;
  return rows.length > 0;
}
