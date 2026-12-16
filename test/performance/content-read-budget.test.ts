import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The query-cost budget for the public content read, once counting reads is
 * switched on (M44 T44.1a AC1, T44.1c).
 *
 * ## Why a count and not a stopwatch
 *
 * "The response latency is unchanged" is the claim, and a stopwatch cannot
 * substantiate it on a machine running three test suites: it passes on a fast
 * box with a synchronous write still in the read path, and fails on a busy one
 * with nothing wrong. What DOES substantiate it is the two things that would
 * actually make the read slower, and both are countable:
 *
 *   - a WRITE on the read path — the precedent's defect, exactly — and
 *   - a per-row aggregate, which is the shape a group total takes if nobody
 *     batches it.
 *
 * So this file counts writes (must be zero) and asserts that a list of
 * twenty-four entries costs the same number of statements as a list of one.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { getPublishedEntry, listPublishedEntries } =
  await import("../../src/services/content/content-read.service.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function seedType() {
  return prisma.contentType.upsert({
    where: { key: "article" },
    update: {},
    create: { key: "article", name: "Article", kind: "COLLECTION" },
  });
}

async function seedEntries(count: number): Promise<void> {
  const type = await seedType();
  for (let i = 0; i < count; i += 1) {
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `piece ${i}`,
        slug: `piece-${i}`,
        urlEncode: `piece-${i}`,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        viewCount: i,
        data: {},
      },
    });
  }
}

/** Every Prisma entry point that WRITES, spied at once. */
function spyOnWrites() {
  return [
    vi.spyOn(prisma.entryVisit, "create"),
    vi.spyOn(prisma.entryVisit, "createMany"),
    vi.spyOn(prisma.entryVisitDaily, "upsert"),
    vi.spyOn(prisma.entry, "update"),
    vi.spyOn(prisma.entry, "updateMany"),
    vi.spyOn(prisma, "$executeRaw"),
    vi.spyOn(prisma, "$executeRawUnsafe"),
  ];
}

beforeEach(async () => {
  await resetDatabase();
  vi.restoreAllMocks();
});

describe("M44 T44.1a AC1 — the read path does not write", () => {
  it("a published entry read issues no write of any kind", async () => {
    await seedEntries(1);
    const spies = spyOnWrites();

    const entry = await getPublishedEntry("article", "piece-0", "en");
    expect(entry.engagement.views.thisLocale).toBe(0);

    for (const spy of spies) {
      expect(spy, `${spy.getMockName()} was called on a read path`).not.toHaveBeenCalled();
    }
    // And the same claim end-to-end rather than by spy: nothing was recorded.
    expect(await prisma.entryVisit.count()).toBe(0);
  });

  it("a list read issues no write of any kind", async () => {
    await seedEntries(5);
    const spies = spyOnWrites();

    await listPublishedEntries("article", { pageSize: 5 });

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});

describe("M44 T44.1c — the group total is batched, not per row", () => {
  it("twenty-four entries cost the same number of statements as one", async () => {
    await seedEntries(24);

    const one = vi.spyOn(prisma, "$queryRaw");
    await listPublishedEntries("article", { pageSize: 1 });
    const forOne = one.mock.calls.length;
    one.mockRestore();

    const many = vi.spyOn(prisma, "$queryRaw");
    const page = await listPublishedEntries("article", { pageSize: 24 });
    const forMany = many.mock.calls.length;
    many.mockRestore();

    expect(page.entries).toHaveLength(24);
    // The N+1 assertion. If the group total were resolved per entry this would
    // be `forOne + 23`, which is the regression this test exists to name.
    expect(forMany).toBe(forOne);
  });

  it("every entry on the page carries both figures", async () => {
    await seedEntries(3);
    const page = await listPublishedEntries("article", { pageSize: 3 });
    for (const entry of page.entries) {
      expect(entry.engagement.views).toHaveProperty("thisLocale");
      expect(entry.engagement.views).toHaveProperty("translationGroup");
    }
  });
});
