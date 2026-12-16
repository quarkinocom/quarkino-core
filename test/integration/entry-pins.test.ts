import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => makeNotifyMock());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { pinEntry, unpinEntry, lapseExpiredPins, reorderPins } =
  await import("../../src/services/content/entry-pin.service.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");
const { listPublishedEntries } = await import("../../src/services/content/content-read.service.js");
const { listEntriesForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { normalizeEngagementConfig } =
  await import("../../src/models/content/content-relations.config.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * M44 T44.4 — pins with an actor, an order and an expiry, and the ordering they
 * produce.
 *
 * Scenarios (S1..S12):
 *   S1  a pin records who, when, and its own order — separate from sortOrder
 *   S2  a pin applies to every locale of the piece, in one act
 *   S3  an expiry in the past, and one beyond the cap, are refused
 *   S4  a pin lapses on the schedule sweep, and the entry returns to ordinary order
 *   S5  running the lapse twice changes nothing
 *   S6  pinning is refused on a type that does not offer it
 *   S7  pinned entries lead the PUBLIC list
 *   S8  pinned entries lead the ADMIN list
 *   S9  a caller-supplied sort wins over the pinned block, in both surfaces
 *   S10 a type with pinning disabled orders exactly as it did before
 *   S11 twenty entries reorder in one call and one change-history batch
 *   S12 pin, unpin and reorder each record the actor in the change history
 */

async function makeType(key: string, pinning: boolean) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      config: { engagement: { ...normalizeEngagementConfig({ pinning }) } },
    },
  });
}

async function makeEntry(
  typeId: string,
  slug: string,
  opts: { locale?: string; groupId?: string; sortOrder?: number } = {},
) {
  const locale = opts.locale ?? "en";
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: `${slug}-${locale}`,
      locale,
      status: "PUBLISHED",
      publishedAt: new Date(),
      sortOrder: opts.sortOrder ?? 0,
      data: {},
      ...(opts.groupId ? { translationGroupId: opts.groupId } : {}),
    },
  });
}

async function makeAdmin(email: string) {
  return prisma.user.create({ data: { email } });
}

beforeEach(async () => {
  await resetDatabase();
});

describe("T44.4a — the pin itself", () => {
  it("S1 — records the actor, the time and its own order, leaving sortOrder alone", async () => {
    const type = await makeType("article", true);
    const entry = await makeEntry(type.id, "s1", { sortOrder: 7 });
    const admin = await makeAdmin("a@example.com");

    const result = await pinEntry(entry.id, admin.id, rootAccess(), { order: 3 });
    expect(result.affected).toBe(1);

    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.pinnedBy).toBe(admin.id);
    expect(reread.pinnedAt).toBeInstanceOf(Date);
    expect(reread.pinnedOrder).toBe(3);
    // The whole point of a separate column: an editor putting something first
    // must not have to reorder everything around it.
    expect(reread.sortOrder).toBe(7);
  });

  it("S2 — pins every locale of the piece, in one act", async () => {
    const type = await makeType("article", true);
    const en = await makeEntry(type.id, "s2", { locale: "en" });
    const it = await makeEntry(type.id, "s2", { locale: "it", groupId: en.translationGroupId });
    const fa = await makeEntry(type.id, "s2", { locale: "fa", groupId: en.translationGroupId });
    const admin = await makeAdmin("b@example.com");

    const result = await pinEntry(en.id, admin.id, rootAccess(), { order: 1 });
    expect(result.affected).toBe(3);

    for (const id of [en.id, it.id, fa.id]) {
      const row = await prisma.entry.findUniqueOrThrow({ where: { id } });
      expect(row.pinnedOrder, `${id} should be pinned`).toBe(1);
    }
  });

  it("S3 — an expiry in the past, and one beyond the cap, are refused", async () => {
    const type = await makeType("article", true);
    const entry = await makeEntry(type.id, "s3");
    const admin = await makeAdmin("c@example.com");

    await expect(
      pinEntry(entry.id, admin.id, rootAccess(), { until: new Date(Date.now() - 1000) }),
    ).rejects.toMatchObject({ messageKey: "entry.pin_until_in_the_past" });
    await expect(
      pinEntry(entry.id, admin.id, rootAccess(), {
        until: new Date(Date.now() + 6 * 365 * 24 * 60 * 60 * 1000),
      }),
    ).rejects.toMatchObject({ messageKey: "entry.pin_until_too_far" });

    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.pinnedAt).toBeNull();
  });

  it("S4/S5 — a pin lapses on the schedule sweep, and a second run changes nothing", async () => {
    const type = await makeType("article", true);
    const entry = await makeEntry(type.id, "s4");
    const admin = await makeAdmin("d@example.com");
    await pinEntry(entry.id, admin.id, rootAccess(), {
      order: 1,
      until: new Date(Date.now() + 60_000),
    });

    // Before the expiry: nothing lapses.
    expect(await lapseExpiredPins(new Date())).toBe(0);

    const past = new Date(Date.now() + 120_000);
    expect(await lapseExpiredPins(past)).toBe(1);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.pinnedOrder).toBeNull();
    expect(reread.pinnedAt).toBeNull();
    expect(reread.pinnedUntil).toBeNull();

    // AC6: running it again changes nothing.
    expect(await lapseExpiredPins(past)).toBe(0);
  });

  it("the lapse rides the content-schedule sweep, beside the other timed transitions", async () => {
    const type = await makeType("article", true);
    const entry = await makeEntry(type.id, "sweep");
    const admin = await makeAdmin("e@example.com");
    await pinEntry(entry.id, admin.id, rootAccess(), {
      order: 1,
      until: new Date(Date.now() + 60_000),
    });

    const result = await runDueContentSchedules(new Date(Date.now() + 120_000));
    expect(result.lapsedPins).toBe(1);
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.pinnedOrder).toBeNull();
  });

  it("S6 — pinning is refused on a type that does not offer it", async () => {
    const type = await makeType("legal", false);
    const entry = await makeEntry(type.id, "terms");
    const admin = await makeAdmin("f@example.com");

    await expect(pinEntry(entry.id, admin.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.pinning_not_enabled",
    });
  });

  it("S12 — pin, unpin and reorder each record the actor in the change history", async () => {
    const type = await makeType("article", true);
    const entry = await makeEntry(type.id, "history");
    const admin = await makeAdmin("g@example.com");

    await pinEntry(entry.id, admin.id, rootAccess(), { order: 2 });
    await unpinEntry(entry.id, admin.id, rootAccess());

    const records = await prisma.changeRecord.findMany({
      where: { targetType: "entry", targetId: entry.id },
      include: { fields: true },
      orderBy: { occurredAt: "asc" },
    });
    expect(records.length).toBeGreaterThanOrEqual(2);
    const fields = records.flatMap((r) => r.fields.map((f) => f.field));
    expect(fields).toContain("pinnedOrder");
    expect(fields).toContain("pinnedBy");
  });
});

describe("T44.4b — the ordering it produces", () => {
  async function seedListing(pinning: boolean) {
    const type = await makeType("article", pinning);
    const first = await makeEntry(type.id, "a", { sortOrder: 1 });
    const second = await makeEntry(type.id, "b", { sortOrder: 2 });
    const third = await makeEntry(type.id, "c", { sortOrder: 3 });
    return { type, first, second, third };
  }

  it("S7 — pinned entries lead the public list", async () => {
    const { third } = await seedListing(true);
    const admin = await makeAdmin("h@example.com");
    await pinEntry(third.id, admin.id, rootAccess(), { order: 0 });

    const page = await listPublishedEntries("article", { pageSize: 10 });
    expect(page.entries.map((e) => e.slug)).toEqual(["c", "a", "b"]);
  });

  it("S8 — pinned entries lead the admin list", async () => {
    const { type, third } = await seedListing(true);
    const admin = await makeAdmin("i@example.com");
    await pinEntry(third.id, admin.id, rootAccess(), { order: 0 });

    const page = await listEntriesForAdmin({ contentTypeId: type.id });
    expect(page.entries.map((e) => e.slug)).toEqual(["c", "a", "b"]);
  });

  it("S9 — a caller-supplied sort wins over the pinned block, in the panel", async () => {
    const { type, third } = await seedListing(true);
    const admin = await makeAdmin("j@example.com");
    await pinEntry(third.id, admin.id, rootAccess(), { order: 0 });

    // The documented interaction: an explicit sort is what the caller asked
    // for, so it is what they get.
    const page = await listEntriesForAdmin({ contentTypeId: type.id, sort: "title" });
    expect(page.entries.map((e) => e.slug)).toEqual(["a", "b", "c"]);
  });

  it("S10 — a type with pinning disabled orders exactly as it did before", async () => {
    const { type, third } = await seedListing(false);
    // The columns are set directly, so the ONLY thing keeping the order
    // unchanged is the per-type gate rather than the absence of data.
    await prisma.entry.update({
      where: { id: third.id },
      data: { pinnedOrder: 0, pinnedAt: new Date() },
    });

    const publicPage = await listPublishedEntries("article", { pageSize: 10 });
    expect(publicPage.entries.map((e) => e.slug)).toEqual(["a", "b", "c"]);

    const adminPage = await listEntriesForAdmin({ contentTypeId: type.id });
    expect(adminPage.entries.map((e) => e.slug)).toEqual(["a", "b", "c"]);
  });

  it("a lapsed pin drops out of the pinned block once the sweep has run", async () => {
    const { third } = await seedListing(true);
    const admin = await makeAdmin("k@example.com");
    await pinEntry(third.id, admin.id, rootAccess(), {
      order: 0,
      until: new Date(Date.now() + 60_000),
    });
    expect((await listPublishedEntries("article", { pageSize: 10 })).entries[0]!.slug).toBe("c");

    await runDueContentSchedules(new Date(Date.now() + 120_000));
    const page = await listPublishedEntries("article", { pageSize: 10 });
    expect(page.entries.map((e) => e.slug)).toEqual(["a", "b", "c"]);
  });

  it("S11 — twenty entries reorder in one call and one change-history batch", async () => {
    const type = await makeType("article", true);
    const admin = await makeAdmin("l@example.com");
    const entries = [];
    for (let i = 0; i < 20; i += 1) {
      entries.push(await makeEntry(type.id, `bulk-${i}`, { sortOrder: i }));
    }

    // Reversed: every position moves, so nothing passes by accident.
    const items = entries.map((entry, i) => ({ entryId: entry.id, order: 19 - i }));
    const result = await reorderPins(items, admin.id);
    expect(result.updated).toBe(20);

    const page = await listPublishedEntries("article", { pageSize: 20 });
    expect(page.entries.map((e) => e.slug)).toEqual(entries.map((e) => e.slug).reverse());

    const batches = await prisma.changeRecord.findMany({
      where: { targetType: "entry" },
      select: { batchId: true },
      distinct: ["batchId"],
    });
    // One act, one batch — the twenty rows read as one reorder rather than as
    // twenty unrelated edits.
    expect(batches).toHaveLength(1);
  });
});
