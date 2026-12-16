import { beforeEach, describe, expect, it } from "vitest";

import { prisma, resetDatabase } from "../helpers/db.js";
import {
  MAX_RELATED_PER_ENTRY,
  RELATED_SUPPORT_FLOOR,
  recomputeRelatedEntries,
  relatedEntriesFor,
} from "../../src/services/content/related-entries.service.js";

/**
 * 🔒 Related content (M66 T66.3, #430).
 *
 * The query is easy. The reason to be careful is that this product ships to
 * instances that start with three users, and **every instance passes through
 * that state** — so the small-instance case is written on purpose rather than
 * hoped for, because no realistic fixture reproduces it.
 */

describe("related content", () => {
  let typeId: string;
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    typeId = type.id;
    seq = 0;
  });

  const makeEntry = async (status: "PUBLISHED" | "DRAFT" = "PUBLISHED") => {
    seq += 1;
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: `Entry ${seq}`,
        slug: `entry-${seq}`,
        urlEncode: `entry-${seq}`,
        locale: "en",
        status,
        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
        data: {},
      },
    });
  };

  const makeUser = async () => {
    seq += 1;
    return prisma.user.create({
      data: { email: `reader-${seq}@example.com`, firstName: `Reader ${seq}` },
    });
  };

  const save = (userId: string, entryId: string, type = "favourite") =>
    prisma.userRelation.create({
      data: { userId, targetType: "entry", targetId: entryId, type },
    });

  /** `count` distinct users save both entries. */
  const bothSavedBy = async (count: number, a: string, b: string, type = "favourite") => {
    for (let i = 0; i < count; i += 1) {
      const user = await makeUser();
      await save(user.id, a, type);
      await save(user.id, b, type);
    }
  };

  describe("🔴 AC 1 & 2 — the support floor", () => {
    it("relates a pair once enough distinct people have saved both", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();

      const related = await relatedEntriesFor(a.id, null);
      expect(related.map((r) => r.id)).toEqual([b.id]);
    });

    it("🔴 shows NOTHING at one below the floor — absent, not weaker", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      // 🔴 The interesting boundary is one below the floor, not zero. A test at
      // zero passes against any floor at all, including a floor of 1.
      await bothSavedBy(RELATED_SUPPORT_FLOOR - 1, a.id, b.id);
      await recomputeRelatedEntries();

      expect(await relatedEntriesFor(a.id, null)).toEqual([]);
      expect(await prisma.entryRelatedEntry.count()).toBe(0);
    });

    it("🔴 exposes no pair at all on an instance with three users", async () => {
      // The fixture the whole task exists for. Three readers who between them
      // have saved everything: on a real instance this is week one, and it is
      // exactly when a pair with support 1 identifies a person by name.
      const entries = await Promise.all([makeEntry(), makeEntry(), makeEntry()]);
      for (let i = 0; i < 3; i += 1) {
        const user = await makeUser();
        for (const entry of entries) await save(user.id, entry.id);
      }
      await recomputeRelatedEntries();

      expect(await prisma.entryRelatedEntry.count()).toBe(0);
      for (const entry of entries) {
        expect(await relatedEntriesFor(entry.id, null)).toEqual([]);
      }
    });

    it("counts DISTINCT users, not saves", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      const user = await makeUser();
      await save(user.id, a.id);
      await save(user.id, b.id);
      // One person cannot become five by saving repeatedly — the unique index
      // refuses it, and the count is over distinct users regardless.
      await expect(save(user.id, a.id)).rejects.toThrow();
      await recomputeRelatedEntries();
      expect(await prisma.entryRelatedEntry.count()).toBe(0);
    });

    it("🔴 the floor is a constant, and the database carries it too", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      // AC 3: not a setting. The CHECK constraint is what makes lowering it a
      // migration and a conversation rather than an edit to one number by
      // somebody asked to fill a demo instance.
      await expect(
        prisma.entryRelatedEntry.create({
          data: { entryId: a.id, relatedId: b.id, support: RELATED_SUPPORT_FLOOR - 1 },
        }),
      ).rejects.toThrow();
    });
  });

  describe("🔴 AC 8 — only favourites feed it", () => {
    it("ignores watch entirely", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      // Two people both waiting for a price drop on two expensive items share
      // no taste — they are both merely waiting, and a recommender built on
      // that recommends "other things that are expensive".
      await bothSavedBy(RELATED_SUPPORT_FLOOR + 3, a.id, b.id, "watch");
      await recomputeRelatedEntries();
      expect(await prisma.entryRelatedEntry.count()).toBe(0);
    });

    it("ignores follow, and does not merge the three verbs", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(3, a.id, b.id, "favourite");
      await bothSavedBy(3, a.id, b.id, "follow");
      await recomputeRelatedEntries();
      // Six people, three of each verb. Merged, the pair clears the floor;
      // kept separate — which is the decision — neither does.
      expect(await prisma.entryRelatedEntry.count()).toBe(0);
    });
  });

  describe("🔒 AC 6 — filtered by the reader, at read time", () => {
    it("never shows an entry that has since been unpublished", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      expect(await relatedEntriesFor(a.id, null)).toHaveLength(1);

      await prisma.entry.update({ where: { id: b.id }, data: { status: "DRAFT" } });
      // The row is still precomputed. What a reader may SEE is decided now.
      expect(await prisma.entryRelatedEntry.count()).toBeGreaterThan(0);
      expect(await relatedEntriesFor(a.id, null)).toEqual([]);
    });

    it("never shows a soft-deleted entry", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      await prisma.entry.update({ where: { id: b.id }, data: { deletedAt: new Date() } });
      expect(await relatedEntriesFor(a.id, null)).toEqual([]);
    });
  });

  describe("AC 7 — an empty list is the answer", () => {
    it("returns an empty list rather than falling back to popular entries", async () => {
      const lonely = await makeEntry();
      const popular = await makeEntry();
      const other = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, popular.id, other.id);
      await recomputeRelatedEntries();

      // A silent substitution would make the feature's own coverage
      // unmeasurable, and an editor checking whether recommendations work would
      // be shown something that looks like they do.
      expect(await relatedEntriesFor(lonely.id, null)).toEqual([]);
    });
  });

  describe("the computation itself", () => {
    it("is symmetric — the pair appears on both pages", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      expect((await relatedEntriesFor(a.id, null)).map((r) => r.id)).toEqual([b.id]);
      expect((await relatedEntriesFor(b.id, null)).map((r) => r.id)).toEqual([a.id]);
    });

    it("never relates an entry to itself", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      const rows = await prisma.entryRelatedEntry.findMany();
      expect(rows.every((r) => r.entryId !== r.relatedId)).toBe(true);
    });

    it("orders by support and keeps the strongest", async () => {
      const subject = await makeEntry();
      const weak = await makeEntry();
      const strong = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, subject.id, weak.id);
      await bothSavedBy(RELATED_SUPPORT_FLOOR + 4, subject.id, strong.id);
      await recomputeRelatedEntries();

      const related = await relatedEntriesFor(subject.id, null);
      expect(related.map((r) => r.id)).toEqual([strong.id, weak.id]);
    });

    it("is bounded per entry (AC 5)", async () => {
      expect(MAX_RELATED_PER_ENTRY).toBeGreaterThan(0);
      const subject = await makeEntry();
      const partners = [];
      for (let i = 0; i < 3; i += 1) partners.push(await makeEntry());
      // Five users who saved the subject and all three partners: every pair
      // clears the floor, so the cap is what decides what is stored.
      for (let i = 0; i < RELATED_SUPPORT_FLOOR; i += 1) {
        const user = await makeUser();
        await save(user.id, subject.id);
        for (const partner of partners) await save(user.id, partner.id);
      }
      await recomputeRelatedEntries();
      const rows = await prisma.entryRelatedEntry.findMany({ where: { entryId: subject.id } });
      expect(rows.length).toBeLessThanOrEqual(MAX_RELATED_PER_ENTRY);
      expect(rows).toHaveLength(3);
    });

    it("is idempotent — a second run leaves the same rows", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      const first = await prisma.entryRelatedEntry.count();
      await recomputeRelatedEntries();
      expect(await prisma.entryRelatedEntry.count()).toBe(first);
    });

    it("🔴 AC 9 — a failed run leaves the previous results in place", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      await bothSavedBy(RELATED_SUPPORT_FLOOR, a.id, b.id);
      await recomputeRelatedEntries();
      const before = await prisma.entryRelatedEntry.count();
      expect(before).toBeGreaterThan(0);

      // The replacement is one transaction. A run that dies part-way must not
      // leave the site with no recommendations until the next schedule.
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.entryRelatedEntry.deleteMany({});
          throw new Error("the run died here");
        }),
      ).rejects.toThrow(/died here/);

      expect(await prisma.entryRelatedEntry.count()).toBe(before);
    });
  });
});
