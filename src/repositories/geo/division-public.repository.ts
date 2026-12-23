import { prisma } from "../../database/prisma.js";
import { Prisma, type Division, type DivisionLevel } from "../../generated/prisma/client.js";
import { descendantPrefix } from "../../services/tree/materialized-path.js";

/**
 * The tree as the public reads see it: active places whose ancestors are all
 * active too.
 *
 * Retiring a place hides everything under it from these reads without touching
 * the children's own flag, so restoring it brings the subtree back as it was.
 * The rule is one SQL fragment, used by every read here, so the children, the
 * search and the by-id read cannot disagree about what is visible.
 */
const VISIBLE = Prisma.sql`d."is_active" AND NOT EXISTS (
  SELECT 1 FROM "divisions" a
   WHERE NOT a."is_active"
     AND a."id" = ANY (string_to_array(trim(both '/' from d."path"), '/'))
)`;

/** Rows by id, in the order of `ids`; an id with no row is skipped. */
async function rowsInOrder(ids: string[]): Promise<Division[]> {
  if (ids.length === 0) return [];
  const found = await prisma.division.findMany({ where: { id: { in: ids } } });
  const byId = new Map(found.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

/** One place, if it is visible. */
export async function findVisibleDivision(id: string): Promise<Division | null> {
  const hit = await prisma.$queryRaw<{ id: string }[]>`
    SELECT d."id" FROM "divisions" d WHERE d."id" = ${id} AND ${VISIBLE}`;
  if (hit.length === 0) return null;
  return prisma.division.findUnique({ where: { id } });
}

/** A COUNTRY row by its ISO code, if it is visible. */
export async function findVisibleCountry(countryCode: string): Promise<Division | null> {
  const hit = await prisma.$queryRaw<{ id: string }[]>`
    SELECT d."id" FROM "divisions" d
     WHERE d."level" = 'COUNTRY' AND d."country_code" = ${countryCode.toUpperCase()} AND ${VISIBLE}
     LIMIT 1`;
  return hit[0] ? prisma.division.findUnique({ where: { id: hit[0].id } }) : null;
}

/** The visible children of a place, in the operator's order. */
export async function listVisibleChildren(params: {
  parentId: string;
  skip: number;
  take: number;
}) {
  const where = Prisma.sql`d."parent_id" = ${params.parentId} AND ${VISIBLE}`;
  const [hits, counted] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT d."id" FROM "divisions" d WHERE ${where}
       ORDER BY d."sort_order" ASC, d."name" ASC, d."id" ASC
       LIMIT ${params.take} OFFSET ${params.skip}`,
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT count(*) AS total FROM "divisions" d WHERE ${where}`,
  ]);
  return {
    rows: await rowsInOrder(hits.map((hit) => hit.id)),
    total: Number(counted[0]?.total ?? 0),
  };
}

/**
 * The visible places below `within` (a descendant prefix, `<path><id>/`) whose
 * names match `q`, through the same normaliser the admin search uses.
 *
 * A place whose name STARTS with the query comes first, which is what a
 * customer typing the start of their city expects: "تهر" puts Tehran before
 * every place with "تهر" in the middle of its name.
 */
export async function searchVisibleDivisions(params: {
  q: string;
  within: string;
  level?: Division["level"];
  skip: number;
  take: number;
}) {
  const level = params.level ?? null;
  const matches = Prisma.sql`
    FROM "divisions" d,
         LATERAL (SELECT division_search_normalise(${params.q}) AS needle) n
   WHERE n.needle <> ''
     AND d."search_text" LIKE '%' || n.needle || '%'
     AND d."path" LIKE ${params.within} || '%'
     AND (${level}::"division_level" IS NULL OR d."level" = ${level}::"division_level")
     AND ${VISIBLE}`;
  const [hits, counted] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT d."id" ${matches}
       ORDER BY (d."search_text" LIKE n.needle || '%' OR d."search_text" LIKE '%|' || n.needle || '%') DESC,
                d."depth" ASC, d."name" ASC, d."id" ASC
       LIMIT ${params.take} OFFSET ${params.skip}`,
    prisma.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total ${matches}`,
  ]);
  return {
    rows: await rowsInOrder(hits.map((hit) => hit.id)),
    total: Number(counted[0]?.total ?? 0),
  };
}

/** Which of `ids` have at least one active child. */
export async function idsWithActiveChildren(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.division.findMany({
    where: { parentId: { in: ids }, isActive: true },
    select: { parentId: true },
    distinct: ["parentId"],
  });
  return new Set(rows.flatMap((row) => (row.parentId ? [row.parentId] : [])));
}

/** Rows by id, for ancestors: no visibility filter, a visible place's ancestors are visible. */
export function findDivisionsById(ids: string[]): Promise<Division[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.division.findMany({ where: { id: { in: ids } } });
}

/** A country's COUNTRY row by its ISO code, retired or not. */
export function findCountryDivision(countryCode: string): Promise<Division | null> {
  return prisma.division.findFirst({
    where: { level: "COUNTRY", countryCode: countryCode.toUpperCase() },
  });
}

/**
 * Whether the country's tree has a visible place at one of these levels. A
 * retired province takes its cities out of the form, so an active city under
 * it does not count.
 */
export async function countryHasActivePlaceAt(
  country: Pick<Division, "id" | "path">,
  levels: DivisionLevel[],
): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "divisions" d
       WHERE d."path" LIKE ${`${descendantPrefix(country)}%`}::text
         AND d."level"::text = ANY(${levels}::text[])
         AND ${VISIBLE}
    ) AS found`;
  return rows[0]?.found === true;
}
