import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { resolved, type OpenApiFile } from "../../scripts/openapi/lib.js";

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
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const { bustPages, pageKey } = await import("../../src/lib/cache/content-page-cache.js");
const { addRow: addLayoutRow } =
  await import("../../src/repositories/content/entry-layout.repository.js");
const { addBlock: addEntryBlock } =
  await import("../../src/repositories/content/entry-block.repository.js");

/**
 * The payload carries the composition (M46 T46.3a).
 *
 * The assertion that matters most here is AC3's query count. Resolving each
 * block's referenced data per block is the natural N+1 for this feature, it
 * grows with exactly the thing the milestone adds, and it is invisible on the
 * two-row page anybody would test by hand.
 */
describe("the composed page payload", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let landingTypeId: string;
  let articleTypeId: string;
  let heroTypeId: string;
  let sectionTypeId: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;

    // The control: same shape, layout never turned on.
    const article = await createContentType({
      key: "article",
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
    });
    articleTypeId = article.id;

    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    const section = await createContentType({ key: "section", name: "Section", kind: "BLOCK" });
    await updateContentType(section.id, {
      config: { layout: { enabled: false, container: true } },
    });
    heroTypeId = hero.id;
    sectionTypeId = section.id;
    for (const type of [hero, section]) {
      await attachField(type.id, {
        fieldId: headline.id,
        sortOrder: 0,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
  });

  const H = () => ({ cookie: adminCookie });

  async function publishedEntry(typeId: string, slug: string): Promise<string> {
    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: slug,
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });
    return entry.id;
  }

  const addRow = (entryId: string, shape: string, parentBlockId?: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: parentBlockId ? { shape, parentBlockId } : { shape },
    });
  const addBlock = (entryId: string, blockTypeId: string, columnId: string, headline: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId, data: { headline }, columnId },
    });
  /** Reads the composed page, from the database rather than from Redis. */
  const page = async (typeKey: string, slug: string) => {
    // The composed-page cache survives `resetDatabase`, so a page another file
    // assembled under the same key would answer this instead of the one this
    // test just built.
    await bustPages([pageKey(typeKey, slug, "en")]);
    return app.inject({ method: "GET", url: `/content/${typeKey}/${slug}/page` });
  };

  it("AC1: one request returns rows, widths and resolved block data", async () => {
    const entryId = await publishedEntry(landingTypeId, "home");
    const row = (await addRow(entryId, "8-4")).json().row;
    await addBlock(entryId, heroTypeId, row.columns[0].id, "Wide");
    await addBlock(entryId, heroTypeId, row.columns[1].id, "Narrow");

    const res = await page("landing", "home");
    expect(res.statusCode).toBe(200);
    const layout = res.json().layout;
    expect(layout).toHaveLength(1);
    expect(layout[0].shape).toBe("8-4");
    expect(layout[0].columns.map((c: { width: number }) => c.width)).toEqual([8, 4]);
    expect(layout[0].columns[0].blocks[0].fields.headline).toBe("Wide");
    expect(layout[0].columns[1].blocks[0].fields.headline).toBe("Narrow");
  });

  it("AC2: a nested composition's payload tree matches the stored structure exactly", async () => {
    const entryId = await publishedEntry(landingTypeId, "nested");
    const outer = (await addRow(entryId, "12")).json().row;
    const container = (await addBlock(entryId, sectionTypeId, outer.columns[0].id, "Container"))
      .json()
      .entry.blocks.at(-1)!;
    const inner = (await addRow(entryId, "6-6", container.id)).json().row;
    await addBlock(entryId, heroTypeId, inner.columns[0].id, "Left");
    await addBlock(entryId, heroTypeId, inner.columns[1].id, "Right");

    const layout = (await page("landing", "nested")).json().layout;
    expect(layout).toHaveLength(1);
    const block = layout[0].columns[0].blocks[0];
    expect(block.fields.headline).toBe("Container");
    expect(block.rows).toHaveLength(1);
    expect(block.rows[0].shape).toBe("6-6");
    expect(
      block.rows[0].columns.map((c: { blocks: { fields: { headline: string } }[] }) =>
        c.blocks.map((b) => b.fields.headline),
      ),
    ).toEqual([["Left"], ["Right"]]);
  });

  it("AC3: assembly issues a bounded number of queries, independent of the block count", async () => {
    // The SAME shape twice — six four-column rows — with one block per column
    // and then three. Holding the row count fixed and varying only the blocks
    // is what makes this an assertion about block count specifically, rather
    // than about page size in general.
    // Built through the repositories rather than the API: this fixture is a
    // hundred and fifty writes, and driving them over HTTP trips the rate
    // limiter and makes the test fail for a reason that has nothing to do with
    // query counts. What is under test is the READ.
    async function build(slug: string, blocksPerColumn: number): Promise<void> {
      const entryId = await publishedEntry(landingTypeId, slug);
      for (let r = 0; r < 6; r += 1) {
        const row = await addLayoutRow(entryId, "3-3-3-3", [3, 3, 3, 3]);
        for (const column of row.columns) {
          for (let b = 0; b < blocksPerColumn; b += 1) {
            await addEntryBlock(entryId, {
              blockTypeId: heroTypeId,
              data: { headline: `${slug}-${r}-${b}` },
              columnId: column.id,
            });
          }
        }
      }
    }
    await build("thin", 1); // 24 blocks
    await build("thick", 2); // 48 blocks — under the fifty-block cap, so every
    // placement really happened and the comparison is between two whole pages.

    // Counting the delegate calls rather than timing: a timing assertion passes
    // on a fast machine with an N+1 still in it.
    async function queriesFor(slug: string): Promise<number> {
      await bustPages([pageKey("landing", slug, "en")]);
      const spies = [
        vi.spyOn(prisma.entryRow, "findMany"),
        vi.spyOn(prisma.entryBlock, "findMany"),
        vi.spyOn(prisma.entry, "findMany"),
        vi.spyOn(prisma.entry, "findFirst"),
        vi.spyOn(prisma.contentType, "findFirst"),
        vi.spyOn(prisma.contentType, "findUnique"),
        vi.spyOn(prisma.asset, "findMany"),
      ];
      try {
        await getContentPage("landing", slug, {});
        return spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    }

    // Warm first. The FIRST composed read of a process populates in-memory
    // caches (SEO defaults, locale config) that later reads do not touch, and
    // measuring across that boundary compares two different things — it cost an
    // hour before it was noticed, because the difference was exactly one query.
    await queriesFor("thin");
    const thin = await queriesFor("thin");
    const thick = await queriesFor("thick");
    expect(thin).toBeGreaterThan(0);
    expect(thick, "doubling the blocks must cost exactly the same number of queries").toBe(thin);
    // And bounded rather than merely equal — 48 blocks in fewer queries than
    // there are blocks is what "no N+1" means concretely.
    expect(thick).toBeLessThan(24);
    // The rows themselves are one read, at any depth.
    const rowSpy = vi.spyOn(prisma.entryRow, "findMany");
    try {
      await bustPages([pageKey("landing", "thick", "en")]);
      await getContentPage("landing", "thick", {});
      expect(rowSpy.mock.calls.length).toBe(1);
    } finally {
      rowSpy.mockRestore();
    }
  });

  it("AC4: a type that never turned layout on has NO layout key, and its blocks are unchanged", async () => {
    const entryId = await publishedEntry(articleTypeId, "post");
    await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { headline: "Flat" } },
    });

    const body = (await page("article", "post")).json();
    // Absent, not empty: a storefront that has never heard of layout sees the
    // response it always saw.
    expect(Object.prototype.hasOwnProperty.call(body, "layout")).toBe(false);
    expect(body.entry.blocks).toHaveLength(1);
    expect(body.entry.blocks[0].fields.headline).toBe("Flat");
  });

  it("AC5: the OpenAPI document describes the composition, including what a width means", async () => {
    const spec = app.swagger() as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const ok = spec.paths["/content/{typeKey}/{slug}/page"]!.get!.responses["200"] as {
      content: { "application/json": { schema: object } };
    };
    const page = resolved(
      ok.content["application/json"].schema as never,
      (spec as unknown as OpenApiFile).components.schemas,
    ) as { properties: { layout: unknown } };
    const layout = JSON.stringify(page.properties.layout);
    expect(layout).toContain("shape");
    expect(layout).toContain("width");
    // The one thing a description has to carry: a width is not an absolute.
    expect(layout).toMatch(/desktop/i);
  });

  it("the flat block list stays in the same order as the composition reads", async () => {
    const entryId = await publishedEntry(landingTypeId, "order");
    const first = (await addRow(entryId, "6-6")).json().row;
    await addBlock(entryId, heroTypeId, first.columns[0].id, "one");
    await addBlock(entryId, heroTypeId, first.columns[1].id, "two");
    const second = (await addRow(entryId, "12")).json().row;
    await addBlock(entryId, heroTypeId, second.columns[0].id, "three");

    const body = (await page("landing", "order")).json();
    expect(
      body.entry.blocks.map((b: { fields: { headline: string } }) => b.fields.headline),
    ).toEqual(["one", "two", "three"]);
    const flattened = body.layout.flatMap(
      (r: { columns: { blocks: { fields: { headline: string } }[] }[] }) =>
        r.columns.flatMap((c) => c.blocks.map((b) => b.fields.headline)),
    );
    expect(flattened).toEqual(["one", "two", "three"]);
  });
});
