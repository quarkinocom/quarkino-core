import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  VISIT_BOT_FILTERING_SINCE_KEY,
  getBotFilteringSince,
  runVisitAggregation,
} from "../../src/services/content/visit.service.js";
import { REPORT_TIMEZONE_KEY } from "../../src/services/settings/report-settings.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The discontinuity (M55 T55.2b, #434).
 *
 * Filtering crawlers makes every figure recorded before it incomparable with
 * every figure recorded after. The brief asks for that to be HANDLED, not
 * merely caused, and the handling is three separate refusals:
 *
 *   - `visits` does not move. Not one historical number changes basis.
 *   - `botVisits` is NULL for a day nobody measured. Never 0 - "no crawlers
 *     came" and "nobody was counting" are different facts, and a zero would
 *     merge them permanently.
 *   - the date measurement began travels WITH the figure, so a chart that bends
 *     carries its own explanation.
 *
 * The tempting alternative - backfill `bot_visits = 0` and have a clean column
 * - is precisely the lie these cases exist to prevent.
 */

const TZ = "UTC";
const DAY = "2026-09-03";

beforeEach(async () => {
  await resetDatabase();
  await prisma.setting.create({
    data: {
      key: REPORT_TIMEZONE_KEY,
      group: "reports",
      label: "Report time zone",
      type: "TEXT",
      value: TZ,
      isPublic: false,
    },
  });
});

async function makeEntry(slug: string) {
  const type = await prisma.contentType.upsert({
    where: { key: "article" },
    update: {},
    create: { key: "article", name: "Article", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      urlEncode: slug,
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
}

/**
 * Raw visit rows, written directly.
 *
 * `isBot: null` is what a row recorded before M55 looks like, and it is the
 * only way to write one now - the service always classifies. AC3 is about
 * exactly those rows, so they have to be constructible.
 */
async function visits(entryId: string, verdicts: (boolean | null)[], day = DAY) {
  await prisma.entryVisit.createMany({
    data: verdicts.map((isBot, i) => ({
      entryId,
      locale: "en",
      dedupeKey: `v:reader-${i}`,
      userId: null,
      windowStart: new Date(`${day}T09:00:00.000Z`),
      visitedAt: new Date(`${day}T09:0${i}:00.000Z`),
      isBot,
    })),
  });
}

function daily(entryId: string) {
  return prisma.entryVisitDaily.findFirstOrThrow({ where: { entryId } });
}

/** Fold everything up to and including `DAY` by running the sweep from after it. */
function fold() {
  return runVisitAggregation(new Date("2026-09-04T09:00:00.000Z"));
}

describe("M55 T55.2b - a day nobody measured says so (AC1)", () => {
  it("folds botVisits as NULL when every row predates classification", async () => {
    const entry = await makeEntry("legacy");
    await visits(entry.id, [null, null, null]);

    await fold();

    const row = await daily(entry.id);
    expect(row.visits, "the historical count moved").toBe(3);
    expect(row.botVisits, "an unmeasured day was reported as zero crawlers").toBeNull();
  });

  it("folds botVisits as NULL when even ONE row of the day carries no verdict", async () => {
    // A day straddling the deploy. One unclassified row makes the day's crawler
    // figure unknowable, and a partial count would be worse than none: it would
    // be a real number, smaller than the truth, with nothing marking it.
    const entry = await makeEntry("straddling");
    await visits(entry.id, [null, false, true]);

    const row = (await fold(), await daily(entry.id));
    expect(row.visits).toBe(3);
    expect(row.botVisits).toBeNull();
  });

  it("distinguishes a measured day with no crawlers from an unmeasured one", async () => {
    // The pair that makes the nullability load-bearing rather than decorative.
    const measured = await makeEntry("measured");
    const unmeasured = await makeEntry("unmeasured");
    await visits(measured.id, [false, false]);
    await visits(unmeasured.id, [null, null]);

    await fold();

    expect((await daily(measured.id)).botVisits, "a measured zero was lost").toBe(0);
    expect((await daily(unmeasured.id)).botVisits).toBeNull();
  });
});

describe("M55 T55.2b - the human figure is computed, never stored (AC2)", () => {
  it("counts every read in visits and only the crawlers in botVisits", async () => {
    const entry = await makeEntry("mixed");
    await visits(entry.id, [false, true, false, true, true]);

    await fold();

    const row = await daily(entry.id);
    expect(row.visits, "visits stopped counting all recorded reads").toBe(5);
    expect(row.botVisits).toBe(3);
    // Subtraction is the READER's job. Storing a third figure would be a third
    // thing to keep consistent, and the first time the fold changed, two of
    // them would agree and one would not.
    expect(row.visits - (row.botVisits ?? 0)).toBe(2);
  });
});

describe("M55 T55.2b - no historical number moves (AC3)", () => {
  it("produces byte-identical visits for a day folded before and after", async () => {
    const entry = await makeEntry("stable");
    await visits(entry.id, [null, null, null, null]);

    await fold();
    const before = await daily(entry.id);

    // Re-fold the same day. This is the operation that would rewrite history if
    // the new column had changed what the old one counts.
    await prisma.setting.deleteMany({ where: { key: "visit_aggregation_cursor" } });
    await fold();
    const after = await daily(entry.id);

    expect(after.visits).toBe(before.visits);
    expect(after.visits).toBe(4);
    expect(after.botVisits).toBeNull();
    expect(after.id, "the row was replaced rather than updated").toBe(before.id);
  });
});

describe("M55 T55.2b - the fold writes both figures absolutely (AC6)", () => {
  it("does not double a re-folded day, and corrects a figure that changed", async () => {
    const entry = await makeEntry("absolute");
    await visits(entry.id, [true, false]);

    await fold();
    expect(await daily(entry.id)).toMatchObject({ visits: 2, botVisits: 1 });

    // A third read arrives for the same day and the day is folded again.
    await prisma.entryVisit.create({
      data: {
        entryId: entry.id,
        locale: "en",
        dedupeKey: "v:reader-late",
        userId: null,
        windowStart: new Date(`${DAY}T10:00:00.000Z`),
        visitedAt: new Date(`${DAY}T10:00:00.000Z`),
        isBot: true,
      },
    });
    await prisma.setting.deleteMany({ where: { key: "visit_aggregation_cursor" } });
    await fold();

    // 3 and 2, not 5 and 3: absolute, never incremented.
    expect(await daily(entry.id)).toMatchObject({ visits: 3, botVisits: 2 });
  });
});

describe("M55 T55.2b - the date travels with the figure (AC4)", () => {
  it("is null while nothing has been measured", async () => {
    const entry = await makeEntry("nothing-measured");
    await visits(entry.id, [null, null]);

    await fold();

    expect(await getBotFilteringSince()).toBeNull();
    expect(await prisma.setting.findUnique({ where: { key: VISIT_BOT_FILTERING_SINCE_KEY } })).toBe(
      null,
    );
  });

  it("records the first day the DATA supports, not the day the code shipped", async () => {
    const entry = await makeEntry("measured-later");
    await visits(entry.id, [null, null], "2026-09-01");
    await visits(entry.id, [false, true], "2026-09-02");

    await runVisitAggregation(new Date("2026-09-03T09:00:00.000Z"));

    expect(await getBotFilteringSince()).toBe("2026-09-02");
  });

  it("is written once and never moved by a later fold", async () => {
    // It marks where the series changed basis. A value that drifted forward
    // would erase the very boundary it exists to name.
    const entry = await makeEntry("stable-date");
    await visits(entry.id, [false], "2026-09-01");
    await runVisitAggregation(new Date("2026-09-02T09:00:00.000Z"));
    expect(await getBotFilteringSince()).toBe("2026-09-01");

    await visits(entry.id, [true], "2026-09-02");
    await runVisitAggregation(new Date("2026-09-03T09:00:00.000Z"));

    expect(await getBotFilteringSince()).toBe("2026-09-01");
  });
});
