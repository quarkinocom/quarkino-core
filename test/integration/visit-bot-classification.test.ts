import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, { add: ReturnType<typeof vi.fn> }>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

import { prisma, resetDatabase } from "../helpers/db.js";
import { enqueueVisit, recordVisit } from "../../src/services/content/visit.service.js";
import { logger } from "../../src/lib/logger.js";
import { REPORT_TIMEZONE_KEY } from "../../src/services/settings/report-settings.js";

/**
 * The verdict reaches the row and the user-agent reaches nothing (M55 T55.2a).
 *
 * `bot-classifier.test.ts` owns whether a given string is a bot. This file owns
 * everything downstream of that answer: that the visit is still recorded, that
 * a bot and a human cannot collapse into one row, and - the security criterion
 * - that the string itself appears in no column and no log line.
 */

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const GOOGLEBOT = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

beforeEach(async () => {
  queues.contentEngagementQueue?.add.mockReset();
  queues.contentEngagementQueue?.add.mockResolvedValue(undefined);
  await resetDatabase();
  await prisma.setting.create({
    data: {
      key: REPORT_TIMEZONE_KEY,
      group: "reports",
      label: "Report time zone",
      type: "TEXT",
      value: "UTC",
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

describe("M55 T55.2a - the verdict lands on the row", () => {
  it("records a browser read with isBot false (AC1)", async () => {
    const entry = await makeEntry("human");
    await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.7",
      userAgent: CHROME,
    });

    const rows = await prisma.entryVisit.findMany({ where: { entryId: entry.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isBot).toBe(false);
  });

  it("RECORDS a crawler rather than dropping it (AC7)", async () => {
    // The number of crawler reads has to be knowable. Dropping the row would
    // make "no bots visited" and "bots visited and we discarded them"
    // indistinguishable, which is the same absence-vs-zero mistake the daily
    // column is nullable to avoid.
    const entry = await makeEntry("crawled");
    const recorded = await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.8",
      userAgent: GOOGLEBOT,
    });

    expect(recorded, "the crawler's visit was dropped instead of classified").toBe(true);
    const rows = await prisma.entryVisit.findMany({ where: { entryId: entry.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isBot).toBe(true);
  });

  it("classifies a read with no user-agent as a bot, on the row (AC4)", async () => {
    const entry = await makeEntry("headless");
    await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.9",
      userAgent: null,
    });

    const rows = await prisma.entryVisit.findMany({ where: { entryId: entry.id } });
    expect(rows[0]?.isBot).toBe(true);
  });
});

describe("M55 T55.2a - a bot and a human never become one row (AC8)", () => {
  it("keeps them apart when they share an address, and the human's row is untouched", async () => {
    // Same address, same window, same entry: the dedupe key is identical, so
    // the unique index makes the second read a duplicate. The question the AC
    // asks is whether that can CHANGE the human's row - it must not, because a
    // crawler behind a shared NAT would otherwise flip a real reader's verdict.
    const entry = await makeEntry("shared-nat");
    const at = new Date("2026-09-03T09:00:00.000Z");
    const signal = { entryId: entry.id, locale: "en", userId: null, address: "203.0.113.10" };

    expect(await recordVisit({ ...signal, userAgent: CHROME }, at)).toBe(true);
    expect(await recordVisit({ ...signal, userAgent: GOOGLEBOT }, at)).toBe(false);

    const rows = await prisma.entryVisit.findMany({ where: { entryId: entry.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isBot, "the crawler overwrote the human reader's verdict").toBe(false);
  });

  it("counts them separately when their dedupe keys differ", async () => {
    const entry = await makeEntry("two-readers");
    const at = new Date("2026-09-03T09:00:00.000Z");
    await recordVisit(
      { entryId: entry.id, locale: "en", userId: null, address: "203.0.113.11", userAgent: CHROME },
      at,
    );
    await recordVisit(
      {
        entryId: entry.id,
        locale: "en",
        userId: null,
        address: "203.0.113.12",
        userAgent: GOOGLEBOT,
      },
      at,
    );

    const rows = await prisma.entryVisit.findMany({
      where: { entryId: entry.id },
      orderBy: { isBot: "asc" },
    });
    expect(rows.map((r) => r.isBot)).toEqual([false, true]);
  });
});

describe("M55 T55.2a - the user-agent reaches nothing (AC5)", () => {
  it("appears in no column of the stored row", async () => {
    const entry = await makeEntry("privacy");
    await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.13",
      userAgent: CHROME,
    });

    // Over the RAW row, not the typed one: a column added later that happened
    // to hold the agent would be invisible to a `select`.
    const raw = await prisma.$queryRaw<
      Record<string, unknown>[]
    >`SELECT * FROM entry_visits WHERE entry_id = ${entry.id}`;
    expect(raw).toHaveLength(1);
    const serialised = JSON.stringify(raw[0]);
    expect(serialised, "the user-agent was stored on the visit row").not.toContain("Mozilla");
    expect(serialised).not.toContain("Chrome");
    expect(serialised).not.toContain("AppleWebKit");
    // And the address it came with is not there either - that was always true
    // and is asserted here so a change to this path cannot quietly undo it.
    expect(serialised).not.toContain("203.0.113.13");
  });

  it("appears in no log line, on the path that logs", async () => {
    // `enqueueVisit` is the one place that logs anything about a signal, and it
    // logs on failure - so the failure is what has to be checked.
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    queues.contentEngagementQueue?.add.mockRejectedValueOnce(new Error("redis is gone"));

    await enqueueVisit({
      entryId: "e1",
      locale: "en",
      userId: null,
      address: "203.0.113.14",
      userAgent: CHROME,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Mozilla");
    warn.mockRestore();
  });
});

describe("M55 T55.2a - the classification happens in the worker (AC6)", () => {
  it("enqueues without classifying, so the read path still does one thing", async () => {
    await enqueueVisit({
      entryId: "e1",
      locale: "en",
      userId: null,
      address: "203.0.113.15",
      userAgent: GOOGLEBOT,
    });

    // The payload carries the agent and NO verdict. If a verdict appeared here
    // the classification would have moved onto the request, which is what
    // T44.1a AC1 forbids - and the payload is the only place it would show.
    const payload = queues.contentEngagementQueue?.add.mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({ userAgent: GOOGLEBOT });
    expect(payload).not.toHaveProperty("isBot");
  });
});
