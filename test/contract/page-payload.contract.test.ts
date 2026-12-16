import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
const { addRow: addLayoutRow } =
  await import("../../src/repositories/content/entry-layout.repository.js");
const { addBlock: addEntryBlock } =
  await import("../../src/repositories/content/entry-block.repository.js");
const { getContentPage, bustPageDependency, settlePageRevalidations } =
  await import("../../src/services/content/content-page.service.js");
const cache = await import("../../src/lib/cache/content-page-cache.js");
const { normalizePagePayload } = await import("../helpers/page-fixture.js");

/**
 * The composed page is a CONTRACT the storefront renders (M46 T46.3d).
 *
 * ## Why snapshots, and the one way they go wrong
 *
 * A payload shape is not something a per-field assertion protects: nobody
 * writes `expect(body).not.toHaveProperty('somethingNobodyAddedYet')`. A
 * snapshot catches the whole shape, including the parts nobody thought to
 * assert — which is exactly where an accidental change lands.
 *
 * The failure mode is a snapshot regenerated with `-u` because it was red, by
 * somebody who did not read the diff. That is worse than no snapshot, because
 * it manufactures confidence. So: **a failing snapshot here means the
 * storefront's contract changed, and accepting one is a reviewable act.** If
 * the diff is not something you would write in the merge request description,
 * it is not something to accept.
 *
 * ## What is normalised, and what deliberately is not
 *
 * Ids and timestamps only — they are generated per run. NOT structure, NOT
 * ordering, NOT keys. Every field removed from a snapshot is a field the
 * contract stops protecting, and the temptation is to normalise until it stops
 * failing.
 */

/**
 * The payload-size budget for a deeply nested page (T46.3d AC4).
 *
 * Nesting multiplies a payload's shape, and the growth is invisible until a
 * storefront on a phone is parsing half a megabyte of JSON. The number is
 * generous — this fixture is far larger than a real page — and its job is to
 * fail when something starts embedding whole records where a summary belongs,
 * not to police ordinary content.
 */
const NESTED_PAYLOAD_BUDGET_BYTES = 64 * 1024;

describe("the composed page payload contract", () => {
  let app: FastifyInstance;
  let landingTypeId: string;
  let blockTypeIds: Record<string, string>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;

    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });

    // Every BLOCK type this instance has. The all-block-types snapshot below is
    // built by ENUMERATING these rather than by listing them again, so adding
    // one here changes the snapshot (AC5) instead of being quietly uncovered.
    blockTypeIds = {};
    for (const [key, field] of [
      ["hero", headline],
      ["quote", body],
      ["section", headline],
    ] as const) {
      const type = await createContentType({ key, name: key, kind: "BLOCK" });
      if (key === "section") {
        await updateContentType(type.id, {
          config: { layout: { enabled: false, container: true } },
        });
      }
      await attachField(type.id, {
        fieldId: field.id,
        sortOrder: 0,
        required: false,
        labelOverride: null,
        group: null,
      });
      blockTypeIds[key] = type.id;
    }
  });

  async function publishedEntry(slug: string): Promise<string> {
    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: landingTypeId,
      title: slug,
      slug,
      urlEncode: slug,
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    return entry.id;
  }

  /** The composed page, assembled fresh rather than answered from Redis. */
  async function payload(slug: string): Promise<unknown> {
    await cache.bustPages([cache.pageKey("landing", slug, "en")]);
    return normalizePagePayload(await getContentPage("landing", slug, {}));
  }

  it("AC2: a FLAT page — no layout section at all", async () => {
    // A type with layout off. This is the shape every storefront reads today,
    // and the one a regression would break most quietly.
    const article = await createContentType({
      key: "article",
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
    });
    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: article.id,
      title: "Post",
      slug: "post",
      urlEncode: "post",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    await addEntryBlock(entry.id, { blockTypeId: blockTypeIds.hero!, data: { headline: "One" } });

    await cache.bustPages([cache.pageKey("article", "post", "en")]);
    expect(normalizePagePayload(await getContentPage("article", "post", {}))).toMatchSnapshot();
  });

  it("AC2: a MULTI-ROW page", async () => {
    const entryId = await publishedEntry("multi-row");
    const wide = await addLayoutRow(entryId, "12", [12]);
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.hero!,
      data: { headline: "Banner" },
      columnId: wide.columns[0]!.id,
    });
    const split = await addLayoutRow(entryId, "8-4", [8, 4]);
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.quote!,
      data: { body: "Main" },
      columnId: split.columns[0]!.id,
    });
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.hero!,
      data: { headline: "Rail" },
      columnId: split.columns[1]!.id,
    });

    expect(await payload("multi-row")).toMatchSnapshot();
  });

  it("AC2: a NESTED page", async () => {
    const entryId = await publishedEntry("nested");
    const outer = await addLayoutRow(entryId, "12", [12]);
    const container = await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.section!,
      data: { headline: "Container" },
      columnId: outer.columns[0]!.id,
    });
    const inner = await addLayoutRow(entryId, "6-6", [6, 6], {
      blockId: container.id,
      depth: 1,
    });
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.hero!,
      data: { headline: "Left" },
      columnId: inner.columns[0]!.id,
    });
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.quote!,
      data: { body: "Right" },
      columnId: inner.columns[1]!.id,
    });

    expect(await payload("nested")).toMatchSnapshot();
  });

  it("AC5: a page carrying EVERY block type — adding one changes this snapshot", async () => {
    const entryId = await publishedEntry("all-blocks");
    // Enumerated from the database, not listed again here: a block type added
    // to the fixture reaches this page automatically, which is what makes the
    // snapshot fail rather than silently keep passing.
    const types = await prisma.contentType.findMany({
      where: { kind: "BLOCK" },
      orderBy: { key: "asc" },
    });
    expect(types.length).toBeGreaterThan(1);

    const row = await addLayoutRow(entryId, "12", [12]);
    for (const type of types) {
      await addEntryBlock(entryId, {
        blockTypeId: type.id,
        data: { headline: type.key, body: type.key },
        columnId: row.columns[0]!.id,
      });
    }

    const body = (await payload("all-blocks")) as {
      layout: { columns: { blocks: unknown[] }[] }[];
    };
    // The snapshot is only meaningful if it actually carries every type.
    expect(body.layout[0]!.columns[0]!.blocks).toHaveLength(types.length);
    expect(body).toMatchSnapshot();
  });

  it("AC4: a deeply nested page's payload stays within the documented budget", async () => {
    const entryId = await publishedEntry("deep");
    // The worst shape the model allows: the widest row, a container in every
    // column, and a full nested row under each of them.
    const outer = await addLayoutRow(entryId, "3-3-3-3", [3, 3, 3, 3]);
    for (const column of outer.columns) {
      const container = await addEntryBlock(entryId, {
        blockTypeId: blockTypeIds.section!,
        data: { headline: "Container" },
        columnId: column.id,
      });
      const inner = await addLayoutRow(entryId, "6-6", [6, 6], {
        blockId: container.id,
        depth: 1,
      });
      for (const innerColumn of inner.columns) {
        await addEntryBlock(entryId, {
          blockTypeId: blockTypeIds.quote!,
          data: { body: "x".repeat(200) },
          columnId: innerColumn.id,
        });
      }
    }

    const bytes = Buffer.byteLength(JSON.stringify(await payload("deep")), "utf8");
    expect(
      bytes,
      `a deeply nested page serialised to ${bytes} bytes, over the ${NESTED_PAYLOAD_BUDGET_BYTES}-byte budget. ` +
        "Nesting multiplies a payload's shape and the growth is invisible until a phone is parsing " +
        "it — check whether something started embedding whole records where a summary belongs.",
    ).toBeLessThan(NESTED_PAYLOAD_BUDGET_BYTES);
  });

  it("AC3: a stale read answers without touching the database, which is what keeps it fast", async () => {
    const entryId = await publishedEntry("swr");
    const row = await addLayoutRow(entryId, "12", [12]);
    await addEntryBlock(entryId, {
      blockTypeId: blockTypeIds.hero!,
      data: { headline: "Cached" },
      columnId: row.columns[0]!.id,
    });
    await cache.bustPages([cache.pageKey("landing", "swr", "en")]);
    await getContentPage("landing", "swr", {});

    // A WIDE bust, which is the case stale-while-revalidate exists for.
    await bustPageDependency("setting", "seo_default_title");

    // Measured as QUERIES rather than as wall-clock. A millisecond assertion in
    // vitest passes on a quiet machine and flakes on a loaded one, and the
    // property that actually makes the stale answer fast is that it does no
    // database work at all before returning. Wall-clock belongs to the
    // benchmark harness (`npm run perf:bench`), which is serial and is the main
    // session's to run.
    const spies = [
      vi.spyOn(prisma.entry, "findFirst"),
      vi.spyOn(prisma.entryRow, "findMany"),
      vi.spyOn(prisma.contentType, "findFirst"),
    ];
    try {
      const served = await getContentPage("landing", "swr", {});
      expect(served.entry.title).toBe("swr");
      expect(
        spies.reduce((total, spy) => total + spy.mock.calls.length, 0),
        "a stale read must answer from the cached body, not by reassembling",
      ).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    // …and the rebuild it scheduled does land, so the staleness is bounded by
    // one request rather than by the TTL.
    await settlePageRevalidations();
    const after = await cache.getCachedPage("landing", "swr", "en");
    expect(after?.stale, "the background rebuild must have refreshed the entry").toBe(false);
  });

  it("AC1/AC3: the stale window is a declared number, not a guess", () => {
    // Documented where it is used, because `docs/performance-budget.md` does
    // not exist in this repository (see the milestone document).
    expect(cache.STALE_GRACE_MS).toBe(30_000);
    expect(cache.FAN_OUT_REPORT_THRESHOLD).toBe(200);
  });
});
