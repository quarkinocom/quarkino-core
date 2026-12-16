import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/** One entry's folded reading depth over a window (M66 T66.2, #427). */
export interface DepthRow {
  entryId: string;
  title: string;
  locale: string;
  visits: number;
  depthSamples: number;
  completedReads: number;
  medianScrollDepth: number | null;
}

/**
 * Sum the folded depth columns over a window, per entry per locale.
 *
 * 🔴 The two counts are summed and the RATE is computed by the caller, never
 * summed. Averaging daily rates would weight a day with three readers the same
 * as a day with three hundred — the classic error in every "average of
 * percentages" report, and the reason the fold stores counts rather than a
 * ratio in the first place.
 *
 * The median is the median OF THE DAILY MEDIANS, which is an approximation and
 * says so in the report's `meta`: the exact figure would need the raw rows,
 * and those are purged. It is a footnote beside the completion rate rather
 * than a headline, for the reason `medianScrollDepth`'s own comment gives.
 */
export async function loadEntryDepth(input: {
  from: Date;
  to: Date;
  entryId?: string;
  locale?: string;
  limit: number;
}): Promise<DepthRow[]> {
  const conditions = [
    Prisma.sql`d.day >= ${input.from}::date AND d.day <= ${input.to}::date`,
    Prisma.sql`d.depth_samples IS NOT NULL`,
    input.entryId ? Prisma.sql`d.entry_id = ${input.entryId}` : Prisma.empty,
    input.locale ? Prisma.sql`d.locale = ${input.locale}` : Prisma.empty,
  ].filter((clause) => clause !== Prisma.empty);

  return prisma.$queryRaw<DepthRow[]>(Prisma.sql`
    SELECT
      d.entry_id                                   AS "entryId",
      e.title                                      AS "title",
      d.locale                                     AS "locale",
      COALESCE(SUM(d.visits), 0)::int              AS "visits",
      COALESCE(SUM(d.depth_samples), 0)::int       AS "depthSamples",
      COALESCE(SUM(d.completed_reads), 0)::int     AS "completedReads",
      percentile_cont(0.5) WITHIN GROUP (ORDER BY d.median_scroll_depth)::int
                                                   AS "medianScrollDepth"
    FROM entry_visit_daily d
    JOIN entries e ON e.id = d.entry_id
    WHERE ${Prisma.join(conditions, " AND ")}
    GROUP BY d.entry_id, e.title, d.locale
    ORDER BY SUM(d.depth_samples) DESC
    LIMIT ${input.limit}
  `);
}
