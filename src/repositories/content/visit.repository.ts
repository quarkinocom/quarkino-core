import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { COMPLETION_DEPTH } from "../../services/content/visit-depth.js";

/**
 * Recorded reads and the daily series they fold into (M44 T44.1).
 *
 * Two rules govern every statement here, and both come from the defect this
 * milestone is built against — the precedent's `"view_count" => view_count + 1`
 * inside a read controller:
 *
 *   - **Nothing reads-then-writes.** A repeat visit is refused by a unique
 *     index, not by a preceding SELECT; two concurrent readers therefore cannot
 *     both find nothing and both insert.
 *   - **Nothing increments.** The daily row and the cached total are both
 *     written ABSOLUTELY from the rows they summarise, so a re-run of the
 *     aggregation is a no-op rather than a doubling.
 */

export interface RecordVisitInput {
  entryId: string;
  locale: string;
  dedupeKey: string;
  userId: string | null;
  windowStart: Date;
  visitedAt?: Date;
  /** Whether the read announced itself as a program (M55 T55.2a). */
  isBot: boolean;
}

/**
 * Record one visit, or do nothing if this visitor is already counted for this
 * entry in this window.
 *
 * `skipDuplicates` makes the unique index the arbiter. Returns whether a row
 * was actually written, because "was this the first read in the window" is what
 * a caller wants to know and re-querying to find out would reintroduce the race.
 */
export async function recordVisitRow(input: RecordVisitInput): Promise<boolean> {
  const { count } = await prisma.entryVisit.createMany({
    data: [
      {
        entryId: input.entryId,
        locale: input.locale,
        dedupeKey: input.dedupeKey,
        userId: input.userId,
        windowStart: input.windowStart,
        isBot: input.isBot,
        ...(input.visitedAt ? { visitedAt: input.visitedAt } : {}),
      },
    ],
    skipDuplicates: true,
  });
  return count > 0;
}

/**
 * Attach a bounded depth claim to a visit that already exists.
 *
 * 🔴 **One statement, and `GREATEST` is the whole design.** The obvious
 * implementation reads the row, compares, and writes — which two beacons
 * arriving together both pass, and the second overwrites the first's larger
 * value. `GREATEST` makes the database decide, so delivery order stops
 * mattering and a duplicate is a no-op by construction rather than by luck.
 * That is T66.1 AC 3, AC 4 and AC 5 in one expression.
 *
 * 🔴 **It never INSERTS.** A beacon for a visit that was never recorded — a
 * forged one, or a real one whose visit row has already been purged — matches
 * nothing and changes nothing. Creating the row here would make the beacon a
 * second way to register a read, so a client could inflate an entry's visit
 * count by posting progress for a page it never opened.
 *
 * `depth_clamped` is OR-ed rather than overwritten: once any claim for this
 * visit had to be bounded, the stored figure is a bounded one, and a later
 * well-behaved beacon must not erase that.
 */
export async function recordVisitDepth(input: {
  entryId: string;
  dedupeKey: string;
  windowStart: Date;
  dwellSeconds: number | null;
  scrollDepth: number | null;
  clamped: boolean;
}): Promise<boolean> {
  const updated = await prisma.$executeRaw`
    UPDATE "entry_visits"
       SET "dwell_seconds" = GREATEST(coalesce("dwell_seconds", 0), ${input.dwellSeconds ?? 0}),
           "scroll_depth"  = GREATEST(coalesce("scroll_depth", 0), ${input.scrollDepth ?? 0}),
           "depth_clamped" = "depth_clamped" OR ${input.clamped}
     WHERE "entry_id" = ${input.entryId}
       AND "dedupe_key" = ${input.dedupeKey}
       AND "window_start" = ${input.windowStart}
  `;
  return updated > 0;
}

/**
 * Fold one calendar day into `entry_visit_daily`, in the given zone.
 *
 * One statement: the group-by and the upsert are the same query, so an
 * interrupted run leaves either the whole day written or none of it, and a
 * re-run overwrites rather than adds (T44.1b AC1, AC5).
 *
 * It is also what makes AC4 hold. Once a day's raw rows have been purged the
 * SELECT finds nothing, so `ON CONFLICT` never fires and the stored count is
 * left exactly as it was — a re-fold of a purged day cannot zero the
 * measurement it produced.
 *
 * `day` is the civil date in `timeZone`; the same answer #534 gave the reports,
 * so a content chart and a revenue chart cut their days at the same instant.
 */
export async function foldVisitsForDay(day: string, timeZone: string): Promise<number> {
  const affected = await prisma.$executeRaw(Prisma.sql`
    INSERT INTO entry_visit_daily (
      id, entry_id, locale, day, visits, bot_visits,
      depth_samples, completed_reads, median_scroll_depth, created_at, updated_at
    )
    SELECT
      md5(v.entry_id || ':' || v.locale || ':' || ${day}),
      v.entry_id,
      v.locale,
      ${day}::date,
      COUNT(*)::int,
      -- NULL, never 0, when ANY of the day's rows carries no verdict (M55
      -- T55.2b AC1). A day recorded before classification existed was not
      -- measured, and the difference between "no crawlers came" and "nobody
      -- looked" is the whole reason this column is nullable. A single
      -- unclassified row makes the day's figure unknowable, so it says so.
      CASE
        WHEN bool_or(v.is_bot IS NULL) THEN NULL
        ELSE COUNT(*) FILTER (WHERE v.is_bot)::int
      END,
      -- 🔴 The depth figures count HUMAN reads that actually reported a depth.
      --
      -- The filter is is_bot = false. A NULL verdict means the read was never
      -- classified, and D66.5 says an unclassified read is not counted as
      -- human -- so a NULL row must be excluded here, which this does because
      -- NULL = false is NULL and a FILTER drops it.
      --
      -- Writing it NOT is_bot would behave identically, and that is worth
      -- knowing rather than guessing: a sabotage swapping the two changed no
      -- test. The spelling that DOES break this is is_bot IS DISTINCT FROM
      -- true, which admits the NULLs and quietly reclassifies every
      -- unmeasured read as a human one. That one fails the test below, which
      -- is the guard that actually matters.
      --
      -- NULL rather than 0 when the day produced no depth at all, because
      -- "nobody's browser reported" and "everybody bounced instantly" are
      -- different facts and only one of them is about readers.
      NULLIF(COUNT(*) FILTER (WHERE v.is_bot = false AND v.scroll_depth IS NOT NULL), 0)::int,
      CASE
        WHEN COUNT(*) FILTER (WHERE v.is_bot = false AND v.scroll_depth IS NOT NULL) = 0 THEN NULL
        ELSE COUNT(*) FILTER (
          WHERE v.is_bot = false AND v.scroll_depth >= ${COMPLETION_DEPTH}
        )::int
      END,
      percentile_cont(0.5) WITHIN GROUP (
        ORDER BY v.scroll_depth
      ) FILTER (WHERE v.is_bot = false AND v.scroll_depth IS NOT NULL)::int,
      NOW(),
      NOW()
    FROM entry_visits v
    WHERE (v.visited_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::date = ${day}::date
    GROUP BY v.entry_id, v.locale
    ON CONFLICT (entry_id, locale, day)
      -- Both figures written ABSOLUTELY, never incremented, on the one rule
      -- the visits column has followed since T44.1b AC1 (T55.2b AC6).
      DO UPDATE SET
        visits = EXCLUDED.visits,
        bot_visits = EXCLUDED.bot_visits,
        depth_samples = EXCLUDED.depth_samples,
        completed_reads = EXCLUDED.completed_reads,
        median_scroll_depth = EXCLUDED.median_scroll_depth,
        updated_at = NOW()
  `);
  return affected;
}

/**
 * Rewrite `entries.view_count` from the daily rows, for every entry that has
 * any.
 *
 * Absolute, and over the whole set rather than only the day just folded: a
 * cached total recomputed from its source cannot drift from it, whereas one
 * nudged by each day's delta drifts by exactly the runs that failed halfway.
 * The `IS DISTINCT FROM` keeps the write to the rows whose number actually
 * moved, so a sweep over a large catalogue is not a full-table rewrite.
 */
export async function refreshCachedViewCounts(): Promise<number> {
  return prisma.$executeRaw(Prisma.sql`
    UPDATE entries e
    SET view_count = COALESCE(d.total, 0)
    FROM (
      SELECT entry_id, SUM(visits)::int AS total
      FROM entry_visit_daily
      GROUP BY entry_id
    ) d
    WHERE d.entry_id = e.id AND e.view_count IS DISTINCT FROM COALESCE(d.total, 0)
  `);
}

/**
 * The first day whose bot figure was measured, or null if none has been.
 *
 * Bounded to the days just folded, and consulted only until the answer is
 * known: the caller records it once, as a setting, and never asks again. A
 * `MIN(day) WHERE bot_visits IS NOT NULL` over the whole table would walk the
 * entire unclassified prefix on every read, which is the wrong shape for a
 * value that changes exactly once in a deployment's life.
 */
export async function firstMeasuredBotDay(days: string[]): Promise<Date | null> {
  if (days.length === 0) return null;
  const row = await prisma.entryVisitDaily.findFirst({
    where: {
      day: { in: days.map((d) => new Date(`${d}T00:00:00.000Z`)) },
      botVisits: { not: null },
    },
    orderBy: { day: "asc" },
    select: { day: true },
  });
  return row?.day ?? null;
}

/** The oldest recorded visit, or null when nothing has been recorded yet. */
export async function earliestVisitAt(): Promise<Date | null> {
  const row = await prisma.entryVisit.findFirst({
    orderBy: { visitedAt: "asc" },
    select: { visitedAt: true },
  });
  return row?.visitedAt ?? null;
}

/**
 * The summed view count per translation GROUP (T44.1c).
 *
 * Batched over a page of entries rather than asked per row: a list of
 * twenty-four products must not cost twenty-four aggregate queries, which is
 * the N+1 this codebase has spent three milestones removing elsewhere. One
 * indexed grouped scan answers the whole page.
 *
 * ## The organisation is in the GROUP BY, and that is deliberate
 *
 * This is an aggregate across rows, and an aggregate that silently crosses
 * tenants is the failure shape that ships: one number, slightly too large, with
 * nothing about it to say so. A translation group is one piece and its locales
 * share an organisation, so grouping by both is a no-op today — and it is the
 * guarantee that "across locales" can never quietly become "across tenants" if
 * a future path links two organisations' rows into one group.
 *
 * Soft-deleted rows are excluded, so a piece whose German translation was
 * deleted stops counting its reads — the group total is "how many people read
 * this piece", and a deleted locale is no longer part of the piece.
 */
export async function groupViewTotals(
  keys: readonly { translationGroupId: string; organizationId: string }[],
): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const groupIds = [...new Set(keys.map((k) => k.translationGroupId))];
  const rows = await prisma.$queryRaw<{ groupId: string; orgId: string; total: number }[]>(
    Prisma.sql`
    SELECT translation_group_id AS "groupId",
           organization_id AS "orgId",
           COALESCE(SUM(view_count), 0)::int AS total
    FROM entries
    WHERE translation_group_id IN (${Prisma.join(groupIds)})
      AND deleted_at IS NULL
    GROUP BY translation_group_id, organization_id
  `,
  );
  const byPair = new Map(rows.map((row) => [`${row.groupId}:${row.orgId}`, row.total]));
  const out = new Map<string, number>();
  for (const key of keys) {
    const total = byPair.get(`${key.translationGroupId}:${key.organizationId}`);
    if (total !== undefined) out.set(key.translationGroupId, total);
  }
  return out;
}

/**
 * Attribute a guest's visits to the account they have just signed in as
 * (T44.1d).
 *
 * Idempotent, and the `NOT EXISTS` is why. Where the account ALREADY has a
 * visit for the same entry in the same window, the guest row cannot move — the
 * unique index would refuse it — so it is deleted instead. That is both the
 * right answer (one reader, one visit, AC3) and what makes a second run a
 * no-op: after the first, no row carries the guest key at all.
 *
 * `since` is the bound the salt rotation imposes (AC4). Visits older than the
 * current salt were counted under a key nobody can reproduce, so they are not
 * reachable to be merged and are deliberately left anonymous.
 *
 * Returns how many rows moved and how many were dropped as already-counted.
 */
export async function mergeGuestVisits(
  guestDedupeKey: string,
  userId: string,
  since: Date,
): Promise<{ moved: number; collapsed: number }> {
  const accountKey = `u:${userId}`;
  const moved = await prisma.$executeRaw(Prisma.sql`
    UPDATE entry_visits v
    SET dedupe_key = ${accountKey}, user_id = ${userId}
    WHERE v.dedupe_key = ${guestDedupeKey}
      AND v.visited_at >= ${since}
      AND NOT EXISTS (
        SELECT 1 FROM entry_visits other
        WHERE other.entry_id = v.entry_id
          AND other.dedupe_key = ${accountKey}
          AND other.window_start = v.window_start
      )
  `);
  // What could not move is a read the account already has for that entry and
  // window. Removing it is the deduplication AC3 asks for — leaving it would
  // let one reader count twice for the same window merely by signing in.
  const collapsed = await prisma.entryVisit.deleteMany({
    where: { dedupeKey: guestDedupeKey, visitedAt: { gte: since } },
  });
  return { moved, collapsed: collapsed.count };
}

/** What one trending refresh did, for the log line and for the tests. */
export interface TrendingRefresh {
  /** Entries whose score was written from the window. */
  scored: number;
  /** Entries that had a score and no longer have one, because the window moved on. */
  cleared: number;
}

/**
 * Recompute every entry's trending score from the window (M55 T55.6).
 *
 * ## Why the score is stored at all
 *
 * Because the alternative is an aggregation over `entry_visit_daily` on the
 * page path, and that is the risk the milestone brief names by hand: it looks
 * fine against a seed and falls over on the day the listing matters. AC3 states
 * it as a cost — serving one page must not touch this table — and the only way
 * to hold that is for the answer to be sitting on the row already.
 *
 * ## Absolutely, never incremented (AC10)
 *
 * The same rule `entry_visit_daily` itself follows. Two runs an hour apart over
 * an unchanged window produce the same number rather than twice it, so an
 * interrupted sweep costs nothing and a re-run is a no-op. That is what makes
 * the refresh safe to call on EVERY sweep rather than once a day — which is
 * what bounds the staleness the payload declares (AC4) at the sweep interval
 * instead of at a day.
 *
 * ## Human reads, and the honest word for a day that cannot say (AC5)
 *
 * Per day the contribution is `visits - bot_visits`. Where `bot_visits` is null
 * the day was folded before classification existed, so it contributes its total
 * and the whole score is marked `mixed`. It is one word on a payload rather
 * than a second column, and it is the difference between a ranking a reader can
 * interpret and one they cannot.
 *
 * ## Every row in the window is rewritten, unchanged score included
 *
 * `refreshCachedViewCounts` next door guards its update with `IS DISTINCT FROM`
 * and writes only what moved, which is right for a counter and wrong here.
 * `trending_computed_at` is what the listing states its staleness from (AC4),
 * and under that guard it would come to mean "when the score last CHANGED" — so
 * a steadily popular entry would report a timestamp from last week while being
 * recomputed every quarter of an hour. The bound has to rest on when the figure
 * was last COMPUTED, so the write is unconditional. It is bounded to entries
 * read within the window rather than to the catalogue, and nothing indexed
 * changes when the score is the same, so Postgres updates those rows in place.
 *
 * ## An entry with no reads in the window has NO score (AC6)
 *
 * Not zero. Zero would rank the entire catalogue — every draft, every archive,
 * every piece nobody has opened since it was written — below the read ones but
 * still IN the listing, so page four of "popular now" would be an arbitrary
 * slice of everything. `NULL` is absent, which is the same sparse rule the
 * price series follows (T55.3 AC3), and the second statement below is what
 * enforces it as the window slides forward.
 */
export async function refreshTrendingScores(fromDay: string, at: Date): Promise<TrendingRefresh> {
  // The window, named once: both statements must mean the same days, and two
  // spellings of "since" is how they would come to disagree.
  const window = Prisma.sql`SELECT entry_id, visits, bot_visits FROM entry_visit_daily WHERE day >= ${fromDay}::date`;

  const scored = await prisma.$executeRaw(Prisma.sql`
    UPDATE entries e
    SET trending_score = w.score,
        trending_basis = w.basis,
        trending_computed_at = ${at}
    FROM (
      SELECT entry_id,
             -- GREATEST guards the one arithmetic that could go negative: a
             -- day whose crawler count exceeds its total is a fold that went
             -- wrong, and a negative contribution would silently subtract from
             -- the other days rather than showing up as the nonsense it is.
             SUM(GREATEST(visits - COALESCE(bot_visits, 0), 0))::int AS score,
             CASE WHEN bool_or(bot_visits IS NULL) THEN 'mixed' ELSE 'human' END AS basis
      FROM (${window}) d
      GROUP BY entry_id
    ) w
    WHERE w.entry_id = e.id
  `);

  // What has fallen out of the window loses its score entirely. Bounded to rows
  // that HAVE one, so a steady state costs nothing and the count means
  // "entries that stopped trending" rather than "entries".
  const cleared = await prisma.$executeRaw(Prisma.sql`
    UPDATE entries e
    SET trending_score = NULL, trending_basis = NULL, trending_computed_at = NULL
    WHERE e.trending_score IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM (${window}) d WHERE d.entry_id = e.id)
  `);

  return { scored, cleared };
}
