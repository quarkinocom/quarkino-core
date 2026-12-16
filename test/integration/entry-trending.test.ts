import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => makeNotifyMock());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { listPublishedEntries } = await import("../../src/services/content/content-read.service.js");
const { refreshTrending } = await import("../../src/services/content/visit.service.js");
const { publicEntryListContract, publicListQuerySchema, usesTrending } =
  await import("../../src/models/content/content-public.schemas.js");
const { VISIT_TRENDING_WINDOW_DAYS_KEY } =
  await import("../../src/services/settings/engagement-settings.js");

/**
 * M55 T55.6 — trending, as a materialised score over a rolling window (#426).
 *
 * ## AC3 is the whole task, so it is the first case in the file
 *
 * "Popular now" is one `ORDER BY` away from being an aggregation over every
 * recorded read, per request, on the busiest listing a storefront has. That
 * version passes every functional test in this file. What tells the two apart
 * is the COST, and the only instrument that can see it is a count of what the
 * request actually touched — a timing assertion passes on a fast machine with
 * the aggregation still in it, which is the same reason `actor-representation`
 * counts queries rather than milliseconds.
 *
 * So: serving a trending page must not read `entry_visit_daily` at all. Not
 * "not much of it". At all.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

/** The civil day `n` days before `at`, as the `@db.Date` column stores it. */
function dayBefore(at: Date, n: number): Date {
  const d = new Date(at);
  d.setUTCDate(d.getUTCDate() - n);
  return new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

async function makeType(key = `trend-${uid()}`) {
  return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
}

async function makeEntry(
  typeId: string,
  slug: string,
  opts: { publishedAt?: Date; sortOrder?: number } = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: `${slug}-${uid()}`,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: opts.publishedAt ?? new Date("2026-01-01T00:00:00.000Z"),
      sortOrder: opts.sortOrder ?? 0,
      data: {},
    },
  });
}

/** One folded day for an entry. `botVisits: null` is the unclassified day. */
async function fold(
  entryId: string,
  day: Date,
  visits: number,
  botVisits: number | null = 0,
): Promise<void> {
  await prisma.entryVisitDaily.create({
    data: { entryId, locale: "en", day, visits, botVisits },
  });
}

/**
 * What a block of work touched in `entry_visit_daily` — through the ORM and
 * through raw SQL, because an aggregation could arrive either way and a spy on
 * one of them would prove only that the other was used.
 */
async function watchDailyReads<T>(
  run: () => Promise<T>,
): Promise<{ result: T; touched: string[] }> {
  const touched: string[] = [];
  const delegate = (["findMany", "findFirst", "count", "aggregate", "groupBy"] as const).map(
    (method) =>
      vi.spyOn(prisma.entryVisitDaily, method).mockImplementation(((...args: unknown[]) => {
        touched.push(`entryVisitDaily.${method}`);
        return (
          Object.getPrototypeOf(prisma.entryVisitDaily) as Record<string, (...a: unknown[]) => void>
        )[method]!(...args);
      }) as never),
  );
  // All four raw entry points, not the reading pair. The control case below
  // failed on exactly this: the refresh writes with `$executeRaw`, so a watcher
  // that saw only `$queryRaw` reported "nothing touched the table" for a run
  // whose entire job was to read it — which would have made the two assertions
  // above pass against an instrument that could not see the thing they forbid.
  const spies = (["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"] as const).map(
    (method) => vi.spyOn(prisma, method),
  );
  try {
    const result = await run();
    for (const call of spies.flatMap((spy) => spy.mock.calls)) {
      const first = call[0] as { strings?: string[]; sql?: string } | string | undefined;
      const text =
        typeof first === "string" ? first : (first?.sql ?? (first?.strings ?? []).join(" "));
      if (text.includes("entry_visit_daily")) touched.push("raw SQL over entry_visit_daily");
    }
    return { result, touched };
  } finally {
    for (const spy of [...delegate, ...spies]) spy.mockRestore();
  }
}

const NOW = new Date("2026-09-15T12:00:00.000Z");

beforeEach(async () => {
  await resetDatabase();
});

/** Three entries, read 5, 3 and 1 times inside the window. */
async function seedRanking() {
  const type = await makeType();
  const popular = await makeEntry(type.id, "popular");
  const middling = await makeEntry(type.id, "middling");
  const quiet = await makeEntry(type.id, "quiet");
  await fold(popular.id, dayBefore(NOW, 1), 5);
  await fold(middling.id, dayBefore(NOW, 2), 3);
  await fold(quiet.id, dayBefore(NOW, 3), 1);
  await refreshTrending(NOW);
  return { type, popular, middling, quiet };
}

describe("serving a trending page reads no visit series (AC3)", () => {
  it("orders by the stored score, and never aggregates", async () => {
    const { type } = await seedRanking();

    const { result, touched } = await watchDailyReads(() =>
      listPublishedEntries(type.key, { sort: "-trending" }),
    );

    expect(result.entries.map((e) => e.slug)).toEqual(["popular", "middling", "quiet"]);
    expect(
      touched,
      "a trending page reached entry_visit_daily — the score is being computed per request",
    ).toEqual([]);
  });

  it("does not aggregate for a filtered trending page either", async () => {
    // The raw branch. A materialised score that only stays materialised while
    // nobody filters is not materialised.
    const { type } = await seedRanking();
    const { touched } = await watchDailyReads(() =>
      listPublishedEntries(type.key, { sort: "-trending", filter: undefined, terms: "" }),
    );
    expect(touched).toEqual([]);
  });

  it("the refresh itself DOES read the series — otherwise the case above proves nothing", async () => {
    // The control. If `watchDailyReads` could not see a read of the table, the
    // two assertions above would pass against an implementation that never
    // looked at it and against one that did.
    const { touched } = await watchDailyReads(() => refreshTrending(NOW));
    expect(touched).toContain("raw SQL over entry_visit_daily");
  });
});

describe("the ranking (AC1)", () => {
  it("is score first, then the newer entry, then id", async () => {
    const type = await makeType();
    const older = await makeEntry(type.id, "older", {
      publishedAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    const newer = await makeEntry(type.id, "newer", {
      publishedAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const best = await makeEntry(type.id, "best");
    await fold(older.id, dayBefore(NOW, 1), 4);
    await fold(newer.id, dayBefore(NOW, 1), 4);
    await fold(best.id, dayBefore(NOW, 1), 9);
    await refreshTrending(NOW);

    const page = await listPublishedEntries(type.key, { sort: "-trending" });
    // The tiebreak is the point: `older` and `newer` are tied on 4, and without
    // it their order across a page boundary would be whatever the plan chose
    // that day.
    expect(page.entries.map((e) => e.slug)).toEqual(["best", "newer", "older"]);
  });

  it("pages without repeating or skipping a tied entry", async () => {
    const type = await makeType();
    const slugs: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const entry = await makeEntry(type.id, `tied-${i}`);
      await fold(entry.id, dayBefore(NOW, 1), 7);
      slugs.push(entry.slug);
    }
    await refreshTrending(NOW);

    const first = await listPublishedEntries(type.key, { sort: "-trending", pageSize: 3, page: 1 });
    const second = await listPublishedEntries(type.key, {
      sort: "-trending",
      pageSize: 3,
      page: 2,
    });
    const seen = [...first.entries, ...second.entries].map((e) => e.slug);
    expect(new Set(seen).size).toBe(6);
    expect(seen.sort()).toEqual(slugs.sort());
  });

  it("ascending is the least-read first, which is the other real question", async () => {
    const { type } = await seedRanking();
    const page = await listPublishedEntries(type.key, { sort: "trending" });
    expect(page.entries.map((e) => e.slug)).toEqual(["quiet", "middling", "popular"]);
  });
});

describe("an entry nobody read is ABSENT, not last (AC6)", () => {
  it("is left out of the rows and out of the total", async () => {
    const { type } = await seedRanking();
    const unread = await makeEntry(type.id, "unread");

    const trending = await listPublishedEntries(type.key, { sort: "-trending" });
    expect(trending.entries.map((e) => e.slug)).not.toContain("unread");
    expect(trending.total, "the total counted a row the page cannot show").toBe(3);

    // …and it is still a perfectly ordinary entry on the browse listing.
    const browse = await listPublishedEntries(type.key, {});
    expect(browse.entries.map((e) => e.slug)).toContain("unread");
    expect(browse.total).toBe(4);
    expect(unread.slug).toBe("unread");
  });

  it("loses its score when the window moves past its last read", async () => {
    const { type, quiet } = await seedRanking();
    // Eight days on: `quiet`'s only read was three days before NOW, so a
    // seven-day window no longer contains it.
    await refreshTrending(new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000));

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: quiet.id } });
    expect(row.trendingScore).toBeNull();
    expect(row.trendingBasis).toBeNull();
    expect(row.trendingComputedAt).toBeNull();
    const page = await listPublishedEntries(type.key, { sort: "-trending" });
    expect(page.entries.map((e) => e.slug)).toEqual([]);
  });
});

describe("what the score counts (AC5, AC10)", () => {
  it("counts humans, and says so", async () => {
    const type = await makeType();
    const entry = await makeEntry(type.id, "measured");
    await fold(entry.id, dayBefore(NOW, 1), 10, 4);
    await fold(entry.id, dayBefore(NOW, 2), 6, 1);
    await refreshTrending(NOW);

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.trendingScore, "10-4 plus 6-1").toBe(11);
    expect(row.trendingBasis).toBe("human");
    const page = await listPublishedEntries(type.key, { sort: "-trending" });
    expect(page.trending?.basis).toBe("human");
  });

  it("falls back to the total for a day recorded before classification, and says MIXED", async () => {
    const type = await makeType();
    const entry = await makeEntry(type.id, "part-measured");
    await fold(entry.id, dayBefore(NOW, 1), 10, 4);
    // The discontinuity T55.2b made visible: this day has no verdict at all.
    await fold(entry.id, dayBefore(NOW, 2), 6, null);
    await refreshTrending(NOW);

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.trendingScore, "10-4 plus the whole of 6").toBe(12);
    expect(row.trendingBasis).toBe("mixed");
    expect((await listPublishedEntries(type.key, { sort: "-trending" })).trending?.basis).toBe(
      "mixed",
    );
  });

  it("one mixed entry makes the whole PAGE mixed", async () => {
    const type = await makeType();
    const clean = await makeEntry(type.id, "clean");
    const murky = await makeEntry(type.id, "murky");
    await fold(clean.id, dayBefore(NOW, 1), 9, 0);
    await fold(murky.id, dayBefore(NOW, 1), 3, null);
    await refreshTrending(NOW);
    // Fail-closed: a page that is part-measured is not a measured page, and a
    // reader comparing two rows on it is comparing two different things.
    expect((await listPublishedEntries(type.key, { sort: "-trending" })).trending?.basis).toBe(
      "mixed",
    );
  });

  it("is written absolutely — a second run produces the same number (AC10)", async () => {
    const type = await makeType();
    const entry = await makeEntry(type.id, "steady");
    await fold(entry.id, dayBefore(NOW, 1), 8, 2);
    await refreshTrending(NOW);
    const first = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    await refreshTrending(NOW);
    await refreshTrending(NOW);
    const third = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(third.trendingScore).toBe(first.trendingScore);
    expect(third.trendingScore).toBe(6);
  });

  it("never lets a bad fold subtract from the other days", async () => {
    const type = await makeType();
    const entry = await makeEntry(type.id, "impossible");
    await fold(entry.id, dayBefore(NOW, 1), 2, 9);
    await fold(entry.id, dayBefore(NOW, 2), 5, 0);
    await refreshTrending(NOW);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.trendingScore, "the nonsense day contributes nothing, not minus seven").toBe(5);
  });
});

describe("the window is a setting, not a parameter (AC7)", () => {
  it("sums only the configured days", async () => {
    const type = await makeType();
    const entry = await makeEntry(type.id, "long-lived");
    await fold(entry.id, dayBefore(NOW, 1), 4);
    await fold(entry.id, dayBefore(NOW, 20), 100);
    await refreshTrending(NOW);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).trendingScore).toBe(
      4,
    );

    await prisma.setting.create({
      data: {
        key: VISIT_TRENDING_WINDOW_DAYS_KEY,
        group: "content",
        label: "Trending window",
        type: "NUMBER",
        value: 30,
        isPublic: false,
      },
    });
    await refreshTrending(NOW);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).trendingScore).toBe(
      104,
    );
  });

  it("the listing states the window it used", async () => {
    const { type } = await seedRanking();
    const page = await listPublishedEntries(type.key, { sort: "-trending" });
    expect(page.trending?.windowDays).toBe(7);
  });
});

describe("the listing declares its staleness (AC4)", () => {
  it("reports the OLDEST computation on the page, and the bound", async () => {
    const type = await makeType();
    const stale = await makeEntry(type.id, "stale");
    await fold(stale.id, dayBefore(NOW, 1), 5);
    await refreshTrending(NOW);
    const fresh = await makeEntry(type.id, "fresh");
    const later = new Date(NOW.getTime() + 60 * 60 * 1000);
    await fold(fresh.id, dayBefore(NOW, 1), 9);
    await refreshTrending(later);

    const page = await listPublishedEntries(type.key, { sort: "-trending" });
    // Both rows were recomputed by the second run — that is what "absolutely"
    // means — so the page's age is that run, not the first.
    expect(page.trending?.computedAt).toBe(later.toISOString());
    expect(page.trending?.maxStalenessMinutes).toBe(15);
  });

  it("says nothing about trending on a browse listing", async () => {
    const { type } = await seedRanking();
    const page = await listPublishedEntries(type.key, {});
    expect(page.trending).toBeUndefined();
  });
});

describe("it composes with the rest of the list (AC2)", () => {
  it("popular now IN A TERM, which is the question the task opens with", async () => {
    const { type, popular, quiet } = await seedRanking();
    const taxonomy = await prisma.taxonomy.create({
      data: { key: `bags-${uid()}`, name: "Bags", contentTypeKeys: [type.key] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, slug: "handbags", name: "Handbags" },
    });
    await prisma.entryTerm.create({ data: { entryId: quiet.id, termId: term.id } });

    const page = await listPublishedEntries(type.key, { sort: "-trending", terms: "handbags" });
    expect(page.entries.map((e) => e.slug)).toEqual(["quiet"]);
    expect(page.total).toBe(1);
    // …and the whole-type ranking is unchanged, so the filter narrowed rather
    // than replaced the order.
    const all = await listPublishedEntries(type.key, { sort: "-trending" });
    expect(all.entries[0]?.slug).toBe(popular.slug);
  });

  it("narrows by an id set, in the filtered branch too", async () => {
    const { type, popular, middling, quiet } = await seedRanking();
    const page = await listPublishedEntries(type.key, {
      sort: "-trending",
      ids: `${middling.id},${quiet.id}`,
    });
    expect(page.entries.map((e) => e.slug)).toEqual(["middling", "quiet"]);
    expect(page.total).toBe(2);
    expect(page.entries.map((e) => e.id)).not.toContain(popular.id);
  });

  it("pages", async () => {
    const { type } = await seedRanking();
    const page = await listPublishedEntries(type.key, { sort: "-trending", pageSize: 2, page: 2 });
    expect(page.entries.map((e) => e.slug)).toEqual(["quiet"]);
    expect(page.total).toBe(3);
    expect(page.pageSize).toBe(2);
  });
});

describe("what the list refuses (AC9)", () => {
  it("names the values it accepts", async () => {
    const { type } = await seedRanking();
    await expect(listPublishedEntries(type.key, { sort: "popularity" })).rejects.toMatchObject({
      messageKey: "list.invalid_sort",
      messageParams: { allowed: expect.stringContaining("-trending") },
    });
  });

  it("refuses a sort beside a relevance search rather than dropping one", async () => {
    const { type } = await seedRanking();
    await expect(
      listPublishedEntries(type.key, { sort: "-trending", q: "popular" }),
    ).rejects.toMatchObject({ messageKey: "content.sort_with_search" });
  });
});

describe("the sort is DECLARED, not restated (AC11)", () => {
  it("the request schema's enum is the contract's, value for value", () => {
    const declared = publicEntryListContract.sortValues;
    // Identity, not equality: a hand-written list that happened to match would
    // pass a `toEqual` and would be exactly the restatement AC11 forbids. The
    // cast is because spreading the contract's properties into an `as const`
    // literal loses their static shape, not their runtime presence — which the
    // HTTP cases above prove by getting a 400 out of the enum.
    const properties = publicListQuerySchema.properties as Record<
      string,
      { enum?: readonly string[] } | undefined
    >;
    expect(properties.sort?.enum).toBe(declared);
    expect(declared).toContain("trending");
    expect(declared).toContain("-trending");
  });

  it("one predicate decides what trending means", () => {
    expect(usesTrending("trending")).toBe(true);
    expect(usesTrending("-trending")).toBe(true);
    expect(usesTrending("-createdAt")).toBe(false);
    expect(usesTrending(undefined)).toBe(false);
  });
});

describe("over HTTP, the sort is a closed enum on the public list (AC8, AC9)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await (await import("../../src/app.js")).buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  it("answers the ranking, with the block that describes it", async () => {
    const { type } = await seedRanking();
    const res = await app.inject({ method: "GET", url: `/content/${type.key}?sort=-trending` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.entries.map((e: { slug: string }) => e.slug)).toEqual([
      "popular",
      "middling",
      "quiet",
    ]);
    // The response schema serialises it, which is the half a service-level
    // assertion cannot see: a field absent from the schema is stripped on the
    // way out and the listing would declare nothing at all.
    expect(body.trending).toMatchObject({ windowDays: 7, basis: "human", maxStalenessMinutes: 15 });
  });

  it("refuses a value outside the enum, naming what it accepts", async () => {
    const { type } = await seedRanking();
    const res = await app.inject({ method: "GET", url: `/content/${type.key}?sort=popularity` });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain("-trending");
  });

  it("refuses a caller-chosen WINDOW outright (AC7)", async () => {
    // Not "ignores it". A window is a setting because a caller who could name
    // one would be asking a question no stored column can answer, and the only
    // way to answer it is the per-request aggregation AC3 forbids. Strict
    // validation is what makes that a refusal rather than a surprise.
    const { type } = await seedRanking();
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}?sort=-trending&windowDays=30`,
    });
    expect(res.statusCode).toBe(400);
  });
});
