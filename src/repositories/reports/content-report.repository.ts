import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { sqlForOrg } from "../../services/authz/scope.js";
import type { ReportScopeInput } from "../../services/reports/types.js";

/**
 * The read side of the block-usage report (M59 T59.7, #480).
 *
 * ## The join direction IS the feature
 *
 * 🔴 The report exists to answer "which block types can we retire", and the
 * only row that answers it is the one for a type used **nowhere**. A `GROUP BY`
 * over `entry_blocks` — the obvious way to count usage, and the way this gets
 * written by anybody not thinking about it — cannot produce that row at all:
 * there is nothing to group. The report would be well-formed, its numbers would
 * be right, and it would be silent about exactly the types somebody is trying
 * to find.
 *
 * So the scan is a LEFT JOIN **from** `content_types`, and the organisation
 * narrowing sits in the JOIN's `ON` rather than in the `WHERE` — moving it to
 * the `WHERE` turns the outer join back into an inner one for every type this
 * tenant does not use, which is the same bug spelled differently.
 */

/** A text column out of a raw row, narrowed rather than coerced. */
function toText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  return Number(value ?? 0);
}

export interface BlockUsageQuery {
  scope: ReportScopeInput;
  /** Include types nobody has placed. Off only for the drill-through's total. */
  includeUnused?: boolean;
}

export interface BlockUsageRow {
  blockTypeId: string;
  blockTypeKey: string;
  name: string;
  isActive: boolean;
  /** `EntryBlock` rows: one type placed a hundred times on one page is a hundred. */
  uses: number;
  /** Distinct entries it appears in: the same case is one. */
  entries: number;
}

export async function loadBlockUsage(query: BlockUsageQuery): Promise<BlockUsageRow[]> {
  const orgOn = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('e."organization_id"'),
  );

  const rows = await prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT ct.id AS "blockTypeId",
           ct.key AS "blockTypeKey",
           ct.name AS "name",
           ct.is_active AS "isActive",
           COUNT(eb.id) AS "uses",
           COUNT(DISTINCT eb.entry_id) AS "entries"
      FROM content_types ct
      -- The placements are narrowed to the caller's reach INSIDE the derived
      -- table, so a type this tenant has never used still has a row to the left
      -- of the join. Narrowing them in a second LEFT JOIN to entries instead
      -- looks equivalent and is not: a type used only by another organisation
      -- then has a block row and no entry row, and every way of writing that
      -- predicate drops the type entirely — the AC 1 failure, reached by a
      -- different route. (Found by the cross-organisation case, which is why it
      -- is a test rather than a comment.)
      LEFT JOIN (
        SELECT eb.id AS id, eb.block_type_id AS block_type_id, eb.parent_entry_id AS entry_id
          FROM entry_blocks eb
          JOIN entries e ON e.id = eb.parent_entry_id
         WHERE ${orgOn}
      ) eb ON eb.block_type_id = ct.id
     WHERE ct.kind = 'BLOCK'
     GROUP BY ct.id, ct.key, ct.name, ct.is_active
     ORDER BY COUNT(eb.id) DESC, ct.key ASC
  `);

  return rows.map((r) => ({
    blockTypeId: String(r.blockTypeId),
    blockTypeKey: String(r.blockTypeKey),
    name: String(r.name),
    isActive: Boolean(r.isActive),
    uses: toNumber(r.uses),
    entries: toNumber(r.entries),
  }));
}

export interface BlockUsageEntriesQuery {
  blockTypeKey: string;
  scope: ReportScopeInput;
  skip: number;
  take: number;
}

export interface BlockUsageEntryRow {
  entryId: string;
  title: string;
  slug: string;
  status: string;
  locale: string;
  blocks: number;
}

/**
 * Where one block type is used — bounded, paginated, and counted in SQL.
 *
 * Grouped at ENTRY grain rather than at block grain, so the page is "the pages
 * this appears on" and the per-entry count is beside each. The totals are two
 * separate figures because the summary offers two measures to drill into, and
 * a page whose figure disagreed with the cell it was opened from would be
 * refused rather than served (T59.2).
 */
export async function loadBlockUsageEntries(
  query: BlockUsageEntriesQuery,
): Promise<{ records: BlockUsageEntryRow[]; entries: number; uses: number }> {
  const org = sqlForOrg(
    query.scope.orgScope,
    query.scope.organizationId,
    Prisma.raw('e."organization_id"'),
  );
  const where = Prisma.sql`ct.key = ${query.blockTypeKey} AND ct.kind = 'BLOCK' AND ${org}`;

  const [records, totals] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e.id AS "entryId",
             e.title AS "title",
             e.slug AS "slug",
             e.status::text AS "status",
             e.locale AS "locale",
             COUNT(eb.id) AS "blocks"
        FROM entry_blocks eb
        JOIN content_types ct ON ct.id = eb.block_type_id
        JOIN entries e ON e.id = eb.parent_entry_id
       WHERE ${where}
       GROUP BY e.id, e.title, e.slug, e.status, e.locale
       ORDER BY COUNT(eb.id) DESC, e.id ASC
       OFFSET ${query.skip} LIMIT ${query.take}
    `),
    prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT COUNT(DISTINCT e.id) AS "entries", COUNT(eb.id) AS "uses"
        FROM entry_blocks eb
        JOIN content_types ct ON ct.id = eb.block_type_id
        JOIN entries e ON e.id = eb.parent_entry_id
       WHERE ${where}
    `),
  ]);

  return {
    records: records.map((r) => ({
      entryId: String(r.entryId),
      title: toText(r.title),
      slug: toText(r.slug),
      status: String(r.status),
      locale: toText(r.locale),
      blocks: toNumber(r.blocks),
    })),
    entries: toNumber(totals[0]?.entries),
    uses: toNumber(totals[0]?.uses),
  };
}
