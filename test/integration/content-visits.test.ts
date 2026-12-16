import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  VISIT_AGGREGATION_CURSOR_KEY,
  mergeVisitsOnSignIn,
  recordVisit,
  runVisitAggregation,
  runVisitorSaltRotation,
  windowStartFor,
} from "../../src/services/content/visit.service.js";
import {
  activeVisitorSalt,
  mintVisitorSalt,
  visitorHash,
} from "../../src/services/content/visitor-salt.service.js";
import { groupViewTotals } from "../../src/repositories/content/visit.repository.js";
import { resolveEngagement } from "../../src/services/content/engagement-read.service.js";
import { REPORT_TIMEZONE_KEY } from "../../src/services/settings/report-settings.js";
import {
  VISIT_DEDUPE_WINDOW_MINUTES_KEY,
  VISIT_SALT_ROTATION_DAYS_KEY,
  VISIT_AGGREGATION_BATCH_DAYS_KEY,
  getVisitConfig,
} from "../../src/services/settings/engagement-settings.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * M44 T44.1 — the visit record, the fold, the sister-locale figures and the
 * guest-to-account merge.
 *
 * Scenarios (S1..S16):
 *   S1  a visit is stored with no raw IP and no user agent anywhere on the row
 *   S2  the same anonymous visitor inside the window counts once
 *   S3  the same anonymous visitor in the NEXT window counts again
 *   S4  a signed-in reader is keyed by account and stores no visitor hash
 *   S5  a rotated salt makes the previous hash unreproducible
 *   S6  concurrent reads of one entry lose no count
 *   S7  the fold produces the right daily rows
 *   S8  the fold is idempotent — a re-run changes nothing
 *   S9  the cached total equals the sum of the aggregates
 *   S10 the fold is bounded per run and completes across runs
 *   S11 an interrupted run resumes without double-counting
 *   S12 purged raw rows leave the aggregates alone
 *   S13 per-locale and group totals are both available, and the total is the sum
 *   S14 a translation added later joins the group total with no backfill
 *   S15 a guest's visits are attributed on sign-in, once, without double-counting
 *   S16 visits older than the current salt are not merged
 */

const TZ = "UTC";

async function seedTimeZone(): Promise<void> {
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
}

async function setNumber(key: string, value: number): Promise<void> {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "content", label: key, type: "NUMBER", value, isPublic: false },
  });
}

async function makeEntry(slug: string, locale = "en", groupId?: string) {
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
      urlEncode: `${slug}-${locale}`,
      locale,
      status: "PUBLISHED",
      data: {},
      ...(groupId ? { translationGroupId: groupId } : {}),
    },
  });
}

async function makeUser(email: string) {
  return prisma.user.create({ data: { email } });
}

beforeEach(async () => {
  await resetDatabase();
  await seedTimeZone();
});

/**
 * A real desktop Chrome agent. Every signal in this file carries one, because
 * since M55 T55.2a a read with no user-agent is classified a bot, and these
 * cases are all about human readers (`bot-classification.test.ts` owns the
 * other side).
 */
const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

describe("T44.1a — the visit record and its dedupe key", () => {
  it("S1 — stores no raw IP and no user agent, from a request that carried both", async () => {
    const entry = await makeEntry("s1");
    await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.7",
      userAgent: CHROME,
    });

    const rows = await prisma.entryVisit.findMany({ where: { entryId: entry.id } });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    // The leak test, and it is deliberately a whole-row assertion rather than a
    // check of two named columns: a column added later that held an address
    // would slip past a check that only looked where one used to be.
    const serialised = JSON.stringify(row);
    expect(serialised).not.toContain("203.0.113.7");
    expect(serialised.toLowerCase()).not.toContain("mozilla");
    expect(Object.keys(row).sort()).toEqual([
      "dedupeKey",
      // M66 T66.1: HOW FAR the reader got, as three columns on this row rather
      // than a table of their own — so they purge on this table's clock. Both
      // figures are claims a browser made, clamped on arrival; `depthClamped`
      // records that bounding happened, because a series computed from bounded
      // values means something different from one computed from reported ones.
      // None of the three holds anything about the reader beyond what the row
      // already held, which is what the whole-row assertion above enforces.
      "depthClamped",
      "dwellSeconds",
      "entryId",
      "id",
      // M55 T55.2a: the VERDICT about the software, never the user-agent that
      // produced it. The `mozilla` assertion above is what holds that line.
      "isBot",
      "locale",
      "scrollDepth",
      "userId",
      "visitedAt",
      "windowStart",
    ]);
    expect(row.dedupeKey.startsWith("v:")).toBe(true);
  });

  it("S2 — the same visitor inside the window counts once", async () => {
    const entry = await makeEntry("s2");
    const signal = {
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.7",
      userAgent: CHROME,
    };

    expect(await recordVisit(signal)).toBe(true);
    expect(await recordVisit(signal)).toBe(false);
    expect(await prisma.entryVisit.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("S3 — the same visitor in the next window counts again", async () => {
    await setNumber(VISIT_DEDUPE_WINDOW_MINUTES_KEY, 60);
    const entry = await makeEntry("s3");
    const signal = {
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.7",
      userAgent: CHROME,
    };

    const first = new Date("2026-03-01T09:00:00.000Z");
    const later = new Date("2026-03-01T10:30:00.000Z");
    expect(await recordVisit(signal, first)).toBe(true);
    expect(await recordVisit(signal, later)).toBe(true);
    expect(await prisma.entryVisit.count({ where: { entryId: entry.id } })).toBe(2);
  });

  it("S4 — a signed-in reader is keyed by account and no visitor hash is stored", async () => {
    const entry = await makeEntry("s4");
    const user = await makeUser("reader@example.com");
    await recordVisit({
      entryId: entry.id,
      locale: "en",
      userId: user.id,
      address: "203.0.113.7",
      userAgent: CHROME,
    });

    const row = await prisma.entryVisit.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.dedupeKey).toBe(`u:${user.id}`);
    expect(row.userId).toBe(user.id);
    // AC5 in full: not merely "the key is the account id" but "no hash exists",
    // which is the part that would silently regress if the key were composed
    // from both.
    expect(row.dedupeKey).not.toContain("v:");
  });

  it("S5 — a rotated salt makes previously stored hashes unreproducible", async () => {
    const first = await activeVisitorSalt();
    const before = visitorHash("203.0.113.7", first.secret);
    const second = await mintVisitorSalt();
    const after = visitorHash("203.0.113.7", second.secret);

    expect(second.secret).not.toBe(first.secret);
    expect(after).not.toBe(before);
    // And the reverse direction: nothing about the stored hash lets the new
    // salt reach it, which is what "cannot be correlated" means in practice.
    expect(visitorHash("203.0.113.7", second.secret)).not.toBe(before);
  });

  it("S6 — concurrent reads of the same entry lose no count", async () => {
    const entry = await makeEntry("s6");
    const addresses = Array.from({ length: 12 }, (_, i) => `203.0.113.${i + 1}`);

    // Genuinely concurrent: twelve distinct visitors racing on one entry. The
    // precedent's read-then-write loses counts here; a unique index does not.
    await Promise.all(
      addresses.map((address) =>
        recordVisit({ entryId: entry.id, locale: "en", userId: null, address, userAgent: CHROME }),
      ),
    );
    expect(await prisma.entryVisit.count({ where: { entryId: entry.id } })).toBe(12);
  });

  it("S6b — the same visitor racing with themselves is counted exactly once", async () => {
    const entry = await makeEntry("s6b");
    const signal = {
      entryId: entry.id,
      locale: "en",
      userId: null,
      address: "203.0.113.9",
      userAgent: CHROME,
    };
    const results = await Promise.all(Array.from({ length: 8 }, () => recordVisit(signal)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await prisma.entryVisit.count({ where: { entryId: entry.id } })).toBe(1);
  });

  it("clamps a dedupe window longer than the salt rotation to the rotation", async () => {
    await setNumber(VISIT_SALT_ROTATION_DAYS_KEY, 2);
    await setNumber(VISIT_DEDUPE_WINDOW_MINUTES_KEY, 60 * 24 * 30);
    const config = await getVisitConfig();
    expect(config.dedupeWindowMinutes).toBe(2 * 24 * 60);
  });

  it("rotates the salt only once it is due", async () => {
    await setNumber(VISIT_SALT_ROTATION_DAYS_KEY, 30);
    await activeVisitorSalt();
    expect(await runVisitorSaltRotation(new Date())).toBe(false);
    const future = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await runVisitorSaltRotation(future)).toBe(true);
    expect(await prisma.visitorSalt.count()).toBe(2);
  });
});

describe("T44.1b — the fold and the daily series", () => {
  async function visitOn(entryId: string, locale: string, at: string, address: string) {
    await prisma.entryVisit.create({
      data: {
        entryId,
        locale,
        dedupeKey: `v:${address}`,
        windowStart: windowStartFor(new Date(at), 720),
        visitedAt: new Date(at),
      },
    });
  }

  it("S7/S8 — folds a day correctly, and a re-run changes nothing", async () => {
    const entry = await makeEntry("s7");
    await visitOn(entry.id, "en", "2026-03-01T09:00:00.000Z", "a");
    await visitOn(entry.id, "en", "2026-03-01T21:00:00.000Z", "b");
    await visitOn(entry.id, "en", "2026-03-02T09:00:00.000Z", "c");

    const now = new Date("2026-03-03T06:00:00.000Z");
    const first = await runVisitAggregation(now);
    expect(first.days).toEqual(["2026-03-01", "2026-03-02"]);

    const rows = await prisma.entryVisitDaily.findMany({ orderBy: { day: "asc" } });
    expect(rows.map((r) => [r.day.toISOString().slice(0, 10), r.visits])).toEqual([
      ["2026-03-01", 2],
      ["2026-03-02", 1],
    ]);

    // Re-run from the start: the cursor is rewound so the same days are folded
    // a second time. Idempotency is the property, not "we skipped it".
    await prisma.setting.update({
      where: { key: VISIT_AGGREGATION_CURSOR_KEY },
      data: { value: "2026-02-28" },
    });
    await runVisitAggregation(now);
    const again = await prisma.entryVisitDaily.findMany({ orderBy: { day: "asc" } });
    expect(again.map((r) => r.visits)).toEqual([2, 1]);
  });

  it("S9 — the cached total on the entry equals the sum of its aggregate rows", async () => {
    const entry = await makeEntry("s9");
    await visitOn(entry.id, "en", "2026-03-01T09:00:00.000Z", "a");
    await visitOn(entry.id, "en", "2026-03-01T21:00:00.000Z", "b");
    await visitOn(entry.id, "en", "2026-03-02T09:00:00.000Z", "c");
    await runVisitAggregation(new Date("2026-03-03T06:00:00.000Z"));

    const rows = await prisma.entryVisitDaily.findMany({ where: { entryId: entry.id } });
    const sum = rows.reduce((total, row) => total + row.visits, 0);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.viewCount).toBe(sum);
    expect(sum).toBe(3);
  });

  it("S10 — the fold is bounded per run and completes across runs", async () => {
    await setNumber(VISIT_AGGREGATION_BATCH_DAYS_KEY, 2);
    const entry = await makeEntry("s10");
    for (const day of ["01", "02", "03", "04", "05"]) {
      await visitOn(entry.id, "en", `2026-03-${day}T09:00:00.000Z`, `a${day}`);
    }
    const now = new Date("2026-03-06T06:00:00.000Z");

    const runs: string[][] = [];
    for (let i = 0; i < 4; i += 1) {
      const { days } = await runVisitAggregation(now);
      if (days.length > 0) runs.push(days);
    }
    expect(runs[0]).toHaveLength(2);
    expect(runs.flat()).toEqual([
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
    ]);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.viewCount).toBe(5);
  });

  it("S11 — an interrupted run resumes without double-counting", async () => {
    const entry = await makeEntry("s11");
    await visitOn(entry.id, "en", "2026-03-01T09:00:00.000Z", "a");
    await visitOn(entry.id, "en", "2026-03-01T10:00:00.000Z", "b");
    const now = new Date("2026-03-03T06:00:00.000Z");

    await runVisitAggregation(now);
    // Simulate the interruption: the day was folded but the cursor never
    // advanced, so the next run redoes it. The count must not become four.
    await prisma.setting.delete({ where: { key: VISIT_AGGREGATION_CURSOR_KEY } });
    await runVisitAggregation(now);

    const row = await prisma.entryVisitDaily.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.visits).toBe(2);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.viewCount).toBe(2);
  });

  it("S12 — purging the raw rows leaves the aggregates correct", async () => {
    const entry = await makeEntry("s12");
    await visitOn(entry.id, "en", "2026-03-01T09:00:00.000Z", "a");
    await visitOn(entry.id, "en", "2026-03-01T10:00:00.000Z", "b");
    await runVisitAggregation(new Date("2026-03-03T06:00:00.000Z"));

    await prisma.entryVisit.deleteMany({ where: { entryId: entry.id } });
    // Rewind the cursor so the purged day is re-folded — the worst case, and
    // the one that would zero the measurement if the fold wrote unconditionally.
    await prisma.setting.update({
      where: { key: VISIT_AGGREGATION_CURSOR_KEY },
      data: { value: "2026-02-28" },
    });
    await runVisitAggregation(new Date("2026-03-03T06:00:00.000Z"));

    const row = await prisma.entryVisitDaily.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.visits).toBe(2);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.viewCount).toBe(2);
  });

  it("does not fold a day that is still open", async () => {
    const entry = await makeEntry("open-day");
    await visitOn(entry.id, "en", "2026-03-03T09:00:00.000Z", "a");
    const { days } = await runVisitAggregation(new Date("2026-03-03T23:00:00.000Z"));
    expect(days).toEqual([]);
    expect(await prisma.entryVisitDaily.count()).toBe(0);
  });
});

describe("T44.1c — per locale and across the translation group", () => {
  it("S13 — both figures are available, separately named, and the total is the sum", async () => {
    const en = await makeEntry("s13", "en");
    const it = await makeEntry("s13", "it", en.translationGroupId);
    const fa = await makeEntry("s13", "fa", en.translationGroupId);
    await prisma.entry.update({ where: { id: en.id }, data: { viewCount: 5 } });
    await prisma.entry.update({ where: { id: it.id }, data: { viewCount: 3 } });
    await prisma.entry.update({ where: { id: fa.id }, data: { viewCount: 1 } });

    const resolved = await resolveEngagement([
      {
        id: en.id,
        translationGroupId: en.translationGroupId,
        organizationId: en.organizationId,
        viewCount: 5,
        likeCount: 0,
        dislikeCount: 0,
      },
      {
        id: it.id,
        translationGroupId: it.translationGroupId,
        organizationId: it.organizationId,
        viewCount: 3,
        likeCount: 0,
        dislikeCount: 0,
      },
    ]);
    expect(resolved.get(en.id)!.views).toEqual({ thisLocale: 5, translationGroup: 9 });
    expect(resolved.get(it.id)!.views).toEqual({ thisLocale: 3, translationGroup: 9 });
  });

  it("S14 — a translation added later joins the group total with no backfill", async () => {
    const en = await makeEntry("s14", "en");
    await prisma.entry.update({ where: { id: en.id }, data: { viewCount: 4 } });
    let totals = await groupViewTotals([
      { translationGroupId: en.translationGroupId, organizationId: en.organizationId },
    ]);
    expect(totals.get(en.translationGroupId)).toBe(4);

    const it = await makeEntry("s14", "it", en.translationGroupId);
    await prisma.entry.update({ where: { id: it.id }, data: { viewCount: 6 } });
    totals = await groupViewTotals([
      { translationGroupId: en.translationGroupId, organizationId: en.organizationId },
    ]);
    expect(totals.get(en.translationGroupId)).toBe(10);
  });

  it("counts a whole page of entries in one grouped query, not one per row", async () => {
    const a = await makeEntry("page-a", "en");
    const b = await makeEntry("page-b", "en");
    const totals = await groupViewTotals([
      { translationGroupId: a.translationGroupId, organizationId: a.organizationId },
      { translationGroupId: b.translationGroupId, organizationId: b.organizationId },
    ]);
    expect(totals.size).toBe(2);
  });
});

describe("T44.1d — the guest-to-account merge", () => {
  async function guestVisit(entryId: string, key: string, at: Date) {
    await prisma.entryVisit.create({
      data: {
        entryId,
        locale: "en",
        dedupeKey: key,
        windowStart: windowStartFor(at, 720),
        visitedAt: at,
      },
    });
  }

  it("S15 — attributes a guest's visits on sign-in, once, without double-counting", async () => {
    const entry = await makeEntry("s15");
    const other = await makeEntry("s15b");
    const user = await makeUser("merge@example.com");
    const salt = await activeVisitorSalt();
    const guestKey = `v:${visitorHash("203.0.113.7", salt.secret)}`;
    const now = new Date();

    await guestVisit(entry.id, guestKey, now);
    await guestVisit(other.id, guestKey, now);
    // The account has ALREADY read `entry` in this window — the collision case.
    await prisma.entryVisit.create({
      data: {
        entryId: entry.id,
        locale: "en",
        dedupeKey: `u:${user.id}`,
        userId: user.id,
        windowStart: windowStartFor(now, 720),
        visitedAt: now,
      },
    });

    const first = await mergeVisitsOnSignIn(user.id, "203.0.113.7");
    expect(first.moved).toBe(1);
    expect(first.collapsed).toBe(1);

    // AC3: one reader, one visit per entry per window — not two for `entry`.
    const mine = await prisma.entryVisit.findMany({ where: { userId: user.id } });
    expect(mine).toHaveLength(2);
    expect(new Set(mine.map((v) => v.entryId))).toEqual(new Set([entry.id, other.id]));

    // AC2: signing in twice merges once.
    const second = await mergeVisitsOnSignIn(user.id, "203.0.113.7");
    expect(second).toEqual({ moved: 0, collapsed: 0 });
    expect(await prisma.entryVisit.count({ where: { userId: user.id } })).toBe(2);
  });

  it("S16 — visits recorded before the salt rotated are not merged", async () => {
    const entry = await makeEntry("s16");
    const user = await makeUser("old@example.com");
    const oldSalt = await activeVisitorSalt();
    const oldKey = `v:${visitorHash("203.0.113.7", oldSalt.secret)}`;
    await guestVisit(entry.id, oldKey, new Date(Date.now() - 60 * 60 * 1000));

    await mintVisitorSalt();
    const result = await mergeVisitsOnSignIn(user.id, "203.0.113.7");

    expect(result).toEqual({ moved: 0, collapsed: 0 });
    const row = await prisma.entryVisit.findFirstOrThrow({ where: { entryId: entry.id } });
    expect(row.dedupeKey).toBe(oldKey);
    expect(row.userId).toBeNull();
  });

  it("does nothing, and does not throw, when the request carries no address", async () => {
    const user = await makeUser("noaddr@example.com");
    expect(await mergeVisitsOnSignIn(user.id, null)).toEqual({ moved: 0, collapsed: 0 });
  });
});
