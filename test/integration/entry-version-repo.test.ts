import { beforeEach, describe, expect, it } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  createVersion,
  findVersionById,
  listVersions,
  nextVersionNumber,
  pruneVersions,
} from "../../src/repositories/content/entry-version.repository.js";
import {
  findDuePublish,
  findDueUnpublish,
  setEntrySchedule,
} from "../../src/repositories/content/entry.repository.js";

// T16.1 — content-workflow schema: EntryVersion sequence/cascade/prune +
// the scheduling due-queries + schedule setter.

async function makeEntry(slug: string, status: "DRAFT" | "PUBLISHED" = "DRAFT") {
  const ct = await prisma.contentType.create({
    data: { key: `t_${Math.random().toString(36).slice(2)}`, name: "T", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: { contentTypeId: ct.id, title: slug, slug, data: {}, status },
  });
}

const snapshot = (entryId: string, versionNumber: number, createdById: string | null = null) =>
  createVersion({
    entryId,
    versionNumber,
    event: "SAVE",
    title: `v${versionNumber}`,
    slug: `s${versionNumber}`,
    locale: "en",
    status: "DRAFT",
    data: { n: versionNumber },
    seo: null,
    sortOrder: 0,
    createdById,
  });

describe("entry-version + scheduling repository (T16.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("assigns a per-entry version sequence and enforces uniqueness", async () => {
    const e = await makeEntry("a");
    expect(await nextVersionNumber(e.id)).toBe(1);
    await snapshot(e.id, 1);
    expect(await nextVersionNumber(e.id)).toBe(2);
    await snapshot(e.id, 2);
    // a duplicate (entryId, versionNumber) is rejected
    await expect(snapshot(e.id, 2)).rejects.toThrow();
    // a second entry has its own independent sequence
    const e2 = await makeEntry("b");
    expect(await nextVersionNumber(e2.id)).toBe(1);
  });

  it("cascades versions on entry delete and set-nulls the author on user delete", async () => {
    const e = await makeEntry("c");
    const user = await prisma.user.create({ data: { email: "ed@x.com", role: "ADMIN" } });
    await giveSystemRole(user.id, "super_admin");
    const v = await snapshot(e.id, 1, user.id);
    expect((await findVersionById(v.id))?.createdById).toBe(user.id);

    await prisma.user.delete({ where: { id: user.id } });
    expect((await findVersionById(v.id))?.createdById).toBeNull(); // history survives

    await prisma.entry.delete({ where: { id: e.id } });
    expect(await findVersionById(v.id)).toBeNull(); // cascaded
  });

  it("lists newest-first with pagination + count, and prunes to the newest N", async () => {
    const e = await makeEntry("d");
    for (let i = 1; i <= 5; i += 1) await snapshot(e.id, i);
    expect((await listVersions(e.id)).total).toBe(5);

    const { rows: page } = await listVersions(e.id, { skip: 0, take: 2 });
    expect(page.map((v) => v.versionNumber)).toEqual([5, 4]); // newest-first

    const removed = await pruneVersions(e.id, 3);
    expect(removed).toBe(2);
    const { rows: kept } = await listVersions(e.id, { take: 10 });
    expect(kept.map((v) => v.versionNumber)).toEqual([5, 4, 3]);
  });

  it("🔒 orders and prunes deterministically when versions share a timestamp (#696)", async () => {
    // The tie is FORCED rather than raced. It happens on its own — `created_at`
    // is `TIMESTAMP(3)` and five saves in a loop land in one millisecond, which
    // is how the flake was found — but a test that waits for a race to recur is
    // a test that passes for the wrong reason most of the time.
    const e = await makeEntry("tied");
    for (let i = 1; i <= 5; i += 1) await snapshot(e.id, i);
    const sameMoment = new Date("2026-01-01T00:00:00.000Z");
    await prisma.entryVersion.updateMany({
      where: { entryId: e.id },
      data: { createdAt: sameMoment },
    });

    // Ordering by `created_at` alone leaves all five equal, so the database may
    // return them in any order — and did.
    const { rows: page } = await listVersions(e.id, { skip: 0, take: 2 });
    expect(
      page.map((v) => v.versionNumber),
      "versions that share a timestamp came back in an order the database was free to choose",
    ).toEqual([5, 4]);

    // The same tie decides what is DELETED. Pruning runs on every save, so this
    // is the half that loses history rather than the half that reads oddly.
    expect(await pruneVersions(e.id, 3)).toBe(2);
    const { rows: kept } = await listVersions(e.id, { take: 10 });
    expect(
      kept.map((v) => v.versionNumber),
      "the prune kept an arbitrary three of the tied versions instead of the newest three",
    ).toEqual([5, 4, 3]);
  });

  it("🔒 appends the tiebreak to a caller's own sort rather than replacing it (#696)", async () => {
    // `entry-version.service.ts` passes the list contract's `orderBy` straight
    // through, so a caller sorting by a non-unique column would re-introduce
    // the defect at the API surface if the tiebreak were only a default. With
    // every row tied, the caller's `createdAt` decides nothing and the appended
    // `versionNumber` decides everything — which is the property being asserted.
    const e = await makeEntry("caller-sort");
    for (let i = 1; i <= 3; i += 1) await snapshot(e.id, i);
    await prisma.entryVersion.updateMany({
      where: { entryId: e.id },
      data: { createdAt: new Date("2026-01-01T00:00:00.000Z") },
    });

    const { rows: asc } = await listVersions(e.id, { orderBy: [{ createdAt: "asc" }], take: 10 });
    expect(
      asc.map((v) => v.versionNumber),
      "a caller-supplied sort over tied rows was left without a tiebreak",
    ).toEqual([3, 2, 1]);
  });

  it("finds entries due to publish / unpublish by the schedule boundary", async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    const now = new Date();

    const duePub = await makeEntry("due-pub", "DRAFT");
    await setEntrySchedule(duePub.id, { scheduledPublishAt: past });
    const notYet = await makeEntry("not-yet", "DRAFT");
    await setEntrySchedule(notYet.id, { scheduledPublishAt: future });
    const alreadyPub = await makeEntry("already", "PUBLISHED");
    await setEntrySchedule(alreadyPub.id, { scheduledPublishAt: past }); // published → not "due"

    const duePublish = await findDuePublish(now);
    const ids = duePublish.map((e) => e.id);
    expect(ids).toContain(duePub.id);
    expect(ids).not.toContain(notYet.id);
    expect(ids).not.toContain(alreadyPub.id);

    const dueUnpub = await makeEntry("due-unpub", "PUBLISHED");
    await setEntrySchedule(dueUnpub.id, { scheduledUnpublishAt: past });
    const draftWithUnpub = await makeEntry("draft-unpub", "DRAFT");
    await setEntrySchedule(draftWithUnpub.id, { scheduledUnpublishAt: past }); // not published → not due

    const dueUnpublish = await findDueUnpublish(now);
    const uids = dueUnpublish.map((e) => e.id);
    expect(uids).toContain(dueUnpub.id);
    expect(uids).not.toContain(draftWithUnpub.id);
  });

  it("clears a schedule field when set to null", async () => {
    const e = await makeEntry("clr");
    await setEntrySchedule(e.id, { scheduledPublishAt: new Date(Date.now() - 1000) });
    const cleared = await setEntrySchedule(e.id, { scheduledPublishAt: null });
    expect(cleared.scheduledPublishAt).toBeNull();
  });
});
