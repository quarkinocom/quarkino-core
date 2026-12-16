import { beforeEach, describe, expect, it } from "vitest";

import { prisma, resetDatabase } from "../helpers/db.js";
import { foldVisitsForDay } from "../../src/repositories/content/visit.repository.js";
import { loadEntryDepth } from "../../src/repositories/reports/content-depth.repository.js";
import {
  COMPLETION_DEPTH,
  completionRate,
  MIN_DEPTH_SAMPLES,
} from "../../src/services/content/visit-depth.js";

/**
 * Folding depth into the series (M66 T66.2, #427).
 *
 * The fold inherits `EntryVisitDaily`'s rules — written absolutely, re-runnable,
 * surviving the raw rows it was computed from — and adds one of its own: the
 * aggregate is a **completion rate**, never a mean, because reading is bimodal
 * and a mean over a bimodal population describes nobody.
 */

const DAY = "2026-03-04";

describe("the depth fold", () => {
  let entryId: string;

  beforeEach(async () => {
    await resetDatabase();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A piece",
        slug: "a-piece",
        urlEncode: "a-piece",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    entryId = entry.id;
  });

  /** One recorded read on `DAY`, with the depth it reported. */
  let seq = 0;
  const read = (scrollDepth: number | null, isBot: boolean | null = false) =>
    prisma.entryVisit.create({
      data: {
        entryId,
        locale: "en",
        dedupeKey: `v:${(seq += 1)}`,
        windowStart: new Date(`${DAY}T10:00:00.000Z`),
        visitedAt: new Date(`${DAY}T10:30:00.000Z`),
        isBot,
        scrollDepth,
        ...(scrollDepth === null ? {} : { dwellSeconds: 30 }),
      },
    });

  const daily = () => prisma.entryVisitDaily.findFirstOrThrow({ where: { entryId } });

  describe("🔴 AC 4 — a completion rate, against a bimodal fixture", () => {
    beforeEach(async () => {
      // 🔴 Deliberately bimodal, because a uniform fixture makes every
      // aggregate look reasonable. Ten readers bounce and ten finish; the mean
      // is ~50%, which describes NOBODY in this population.
      for (let i = 0; i < 10; i += 1) await read(5);
      for (let i = 0; i < 10; i += 1) await read(95);
      await foldVisitsForDay(DAY, "UTC");
    });

    it("counts who reached the end rather than averaging how far people got", async () => {
      const row = await daily();
      expect(row.depthSamples).toBe(20);
      // Half of them finished. That is the true and useful statement.
      expect(row.completedReads).toBe(10);
      expect(completionRate(row.completedReads, row.depthSamples)).toBe(50);
    });

    it("🔴 the median sits in the empty middle, which is why it is the footnote", async () => {
      const row = await daily();
      // Nobody read to 50%. The median says 50 anyway — it is the least
      // misleading single figure available and still not a good one, which is
      // exactly why the completion rate is the headline.
      expect(row.medianScrollDepth).toBe(50);
    });

    it("counts a reader at exactly the completion depth as having finished", async () => {
      await read(COMPLETION_DEPTH);
      await foldVisitsForDay(DAY, "UTC");
      expect((await daily()).completedReads).toBe(11);
    });
  });

  describe("🔴 AC 2 — written absolutely, so a re-run is a no-op", () => {
    it("produces the same numbers on a second fold", async () => {
      for (let i = 0; i < 4; i += 1) await read(95);
      await foldVisitsForDay(DAY, "UTC");
      const first = await daily();

      await foldVisitsForDay(DAY, "UTC");
      const second = await daily();

      // The rule `EntryVisitDaily.visits` has followed since T44.1b: a re-run
      // of the aggregation must produce the same number rather than twice it.
      expect(second.depthSamples).toBe(first.depthSamples);
      expect(second.completedReads).toBe(first.completedReads);
      expect(second.visits).toBe(first.visits);
    });
  });

  describe("🔴 AC 3 — whose reads are counted", () => {
    it("excludes a read classified as a program", async () => {
      await read(95, false);
      await read(95, true);
      await foldVisitsForDay(DAY, "UTC");
      expect((await daily()).depthSamples).toBe(1);
    });

    it("🔴 does NOT count an unclassified read as human", async () => {
      await read(95, false);
      await read(95, null);
      await foldVisitsForDay(DAY, "UTC");
      // D66.5. `is_bot` is nullable precisely so "not measured" stays
      // distinguishable from "human", and depth inherits that.
      //
      // 🔴 The sabotage that finds this is `is_bot IS DISTINCT FROM true`, not
      // `NOT is_bot`. Swapping `= false` for `NOT` changes nothing — both are
      // NULL for a NULL verdict, and a FILTER drops them — which a sabotage
      // established rather than an argument. `IS DISTINCT FROM` is the one
      // spelling that admits the NULLs, and it silently reclassifies every
      // unmeasured read as human.
      expect((await daily()).depthSamples).toBe(1);
    });

    it("ignores a read that reported no depth at all", async () => {
      await read(95);
      await read(null);
      await foldVisitsForDay(DAY, "UTC");
      const row = await daily();
      // Both are reads; only one is a measurement. The gap between the two
      // columns is this measurement's coverage.
      expect(row.visits).toBe(2);
      expect(row.depthSamples).toBe(1);
    });

    it("leaves the depth columns NULL when a day produced no depth", async () => {
      await read(null);
      await foldVisitsForDay(DAY, "UTC");
      const row = await daily();
      // NULL, not 0: "nobody's browser reported" and "everybody bounced
      // instantly" are different facts and only one is about readers.
      expect(row.visits).toBe(1);
      expect(row.depthSamples).toBeNull();
      expect(row.completedReads).toBeNull();
    });
  });

  describe("🔴 AC 5 — what the rate means at low N", () => {
    it("suppresses the rate below the floor, and still reports the sample", async () => {
      for (let i = 0; i < 3; i += 1) await read(95);
      await foldVisitsForDay(DAY, "UTC");
      const row = await daily();

      expect(row.depthSamples).toBe(3);
      expect(row.completedReads).toBe(3);
      // "Three of three finished" reads as 100% and moves an editor exactly as
      // much as 100% over three hundred. Suppressed rather than caveated,
      // because a caveat relies on being read.
      expect(completionRate(row.completedReads, row.depthSamples)).toBeNull();
    });

    it("reports it once there are enough readers", async () => {
      for (let i = 0; i < MIN_DEPTH_SAMPLES; i += 1) await read(95);
      await foldVisitsForDay(DAY, "UTC");
      const row = await daily();
      expect(completionRate(row.completedReads, row.depthSamples)).toBe(100);
    });

    it("distinguishes 'not enough readers' from 'nobody finished'", () => {
      // Both produce no rate, and they must not produce the same number: a zero
      // for the first would be read as the second.
      expect(completionRate(0, 2)).toBeNull();
      expect(completionRate(0, MIN_DEPTH_SAMPLES)).toBe(0);
    });
  });

  describe("🔴 AC 6 — the measurement outlives the evidence", () => {
    it("survives the raw rows being purged", async () => {
      for (let i = 0; i < 4; i += 1) await read(95);
      await foldVisitsForDay(DAY, "UTC");
      const before = await daily();

      await prisma.entryVisit.deleteMany({ where: { entryId } });
      await foldVisitsForDay(DAY, "UTC");

      // The whole trade the two tables were designed around: the evidence is
      // short-lived and the measurement is permanent. A re-fold of a purged day
      // finds nothing, so ON CONFLICT never fires and the figure stands.
      const after = await daily();
      expect(after.depthSamples).toBe(before.depthSamples);
      expect(after.completedReads).toBe(before.completedReads);
    });
  });

  describe("the report's own arithmetic", () => {
    it("🔴 sums the counts and derives the rate — never averages daily rates", async () => {
      // A day where one of one finished, and a day where one of nineteen did.
      // Averaging the daily rates gives (100 + 5.3) / 2 ≈ 53%. The truth is
      // 2 of 20 — 10%. This is the classic "average of percentages" error, and
      // it is why the fold stores counts rather than a ratio.
      await read(95);
      await foldVisitsForDay(DAY, "UTC");

      await prisma.entryVisit.deleteMany({ where: { entryId } });
      const other = "2026-03-05";
      for (let i = 0; i < 18; i += 1) {
        await prisma.entryVisit.create({
          data: {
            entryId,
            locale: "en",
            dedupeKey: `v:b${(seq += 1)}`,
            windowStart: new Date(`${other}T10:00:00.000Z`),
            visitedAt: new Date(`${other}T10:30:00.000Z`),
            isBot: false,
            scrollDepth: 5,
          },
        });
      }
      await prisma.entryVisit.create({
        data: {
          entryId,
          locale: "en",
          dedupeKey: `v:b${(seq += 1)}`,
          windowStart: new Date(`${other}T10:00:00.000Z`),
          visitedAt: new Date(`${other}T10:30:00.000Z`),
          isBot: false,
          scrollDepth: 95,
        },
      });
      await foldVisitsForDay(other, "UTC");

      const [row] = await loadEntryDepth({
        from: new Date("2026-03-01T00:00:00.000Z"),
        to: new Date("2026-03-31T00:00:00.000Z"),
        limit: 10,
      });
      expect(row!.depthSamples).toBe(20);
      expect(row!.completedReads).toBe(2);
      expect(completionRate(row!.completedReads, row!.depthSamples)).toBe(10);
    });
  });
});
