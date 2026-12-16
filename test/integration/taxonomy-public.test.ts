import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.6 — public taxonomy reads (tree + term page + breadcrumb + facets + subtree).

describe("public taxonomy read (T13.6)", () => {
  let app: FastifyInstance;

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
  });

  async function seed() {
    const ct = await prisma.contentType.create({
      data: { key: "blog-post", name: "BP", kind: "COLLECTION" },
    });
    const tax = await prisma.taxonomy.create({ data: { key: "blog_category", name: "Category" } });
    const guides = await prisma.term.create({
      data: {
        taxonomyId: tax.id,
        name: "Guides",
        slug: "guides",
        path: "/",
        depth: 0,
        sortOrder: 0,
      },
    });
    const visas = await prisma.term.create({
      data: {
        taxonomyId: tax.id,
        parentId: guides.id,
        name: "Visas",
        slug: "visas",
        path: `/${guides.id}/`,
        depth: 1,
        sortOrder: 0,
      },
    });
    const hidden = await prisma.term.create({
      data: {
        taxonomyId: tax.id,
        name: "Hidden",
        slug: "hidden",
        path: "/",
        depth: 0,
        isActive: false,
        sortOrder: 1,
      },
    });
    // published entry under the sub-term "visas"; a draft one under "guides"
    const pub = await prisma.entry.create({
      data: {
        contentTypeId: ct.id,
        title: "Work Visa",
        slug: "work-visa",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
    const draft = await prisma.entry.create({
      data: { contentTypeId: ct.id, title: "Draft", slug: "draft", data: {}, status: "DRAFT" },
    });
    // #742 — published, and restricted to a role. The public must not see it,
    // must not be able to page past it, and must not be told it is there.
    const restricted = await prisma.entry.create({
      data: {
        contentTypeId: ct.id,
        title: "Members only",
        slug: "members-only",
        data: {},
        status: "PUBLISHED",
        // Deliberately the NEWEST, so it sorts first under
        // `publishedAt desc`. That is what makes the page-window half of the
        // defect observable: page 1 of size 1 used to be filled with this row
        // and then emptied by the summary read.
        publishedAt: new Date(Date.now() + 60_000),
        visibleToRoleIds: ["role_members"],
      },
    });
    await prisma.entryTerm.create({ data: { entryId: pub.id, termId: visas.id } });
    await prisma.entryTerm.create({ data: { entryId: draft.id, termId: guides.id } });
    await prisma.entryTerm.create({ data: { entryId: restricted.id, termId: visas.id } });
    return { guides, visas, hidden, pub, restricted };
  }

  it("returns the active tree with facet counts; disabled terms omitted", async () => {
    await seed();
    const res = await app.inject({ method: "GET", url: "/taxonomies/blog_category" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    const body = res.json();
    expect(body.terms.map((t: { slug: string }) => t.slug)).toEqual(["guides"]); // hidden omitted
    const guides = body.terms[0];
    expect(guides.children[0].slug).toBe("visas");
    expect(guides.children[0].count).toBe(1); // one published entry
    expect(guides.count).toBe(0); // its own draft entry isn't counted
  });

  it("returns a term page: breadcrumb + children + published entries; subtree opt", async () => {
    await seed();
    // the sub-term page lists its published entry
    const visas = await app.inject({ method: "GET", url: "/taxonomies/blog_category/terms/visas" });
    expect(visas.statusCode).toBe(200);
    const vbody = visas.json();
    expect(vbody.term.slug).toBe("visas");
    expect(vbody.breadcrumb.map((b: { slug: string }) => b.slug)).toEqual(["guides"]);
    expect(vbody.entries.map((e: { slug: string }) => e.slug)).toEqual(["work-visa"]);

    // the parent page alone has no published entries; with subtree it includes the child's
    const guidesAlone = await app.inject({
      method: "GET",
      url: "/taxonomies/blog_category/terms/guides",
    });
    expect(guidesAlone.json().entries).toHaveLength(0);
    const guidesSub = await app.inject({
      method: "GET",
      url: "/taxonomies/blog_category/terms/guides?includeSubtree=true",
    });
    expect(guidesSub.json().entries.map((e: { slug: string }) => e.slug)).toEqual(["work-visa"]);
    expect(guidesSub.json().children.map((c: { slug: string }) => c.slug)).toEqual(["visas"]);
  });

  /**
   * #742 — the term page counted and paged over entries the reader may not
   * see. The ROWS were always safe: `findPublishedEntrySummaries` applies the
   * public visibility itself. What was computed over the unfiltered set was
   * the `total`, the `skip`/`take` window, and the facet badge — so a page of
   * twenty could return twelve rows above a total that said twenty.
   *
   * Three symptoms, three cases, because a single test stops at its first
   * failing line and would then have proved only whichever came first.
   */
  describe("#742 — a restricted entry reaches none of the public term surfaces", () => {
    it("the corpus is real — both entries are published under the same term", async () => {
      const { visas } = await seed();
      expect(
        await prisma.entry.count({
          where: { status: "PUBLISHED", deletedAt: null, terms: { some: { termId: visas.id } } },
        }),
        "the fixture holds nothing the public should be denied",
      ).toBe(2);
    });

    it("the page total counts only what the page may return", async () => {
      await seed();
      const page = (
        await app.inject({ method: "GET", url: "/taxonomies/blog_category/terms/visas" })
      ).json();
      expect(page.total).toBe(1);
    });

    it("the facet badge on the tree counts only what the page may return", async () => {
      await seed();
      const tree = (await app.inject({ method: "GET", url: "/taxonomies/blog_category" })).json();
      expect(tree.terms[0].children[0].count).toBe(1);
    });

    it("the page WINDOW is cut over the rows the reader may have", async () => {
      const { pub } = await seed();
      // The restricted entry is the newest, so it sorts first. Cut over the
      // unfiltered set, page 1 of size 1 holds it alone — and the summary read
      // then drops it, handing the caller an empty page above a total of two.
      const first = (
        await app.inject({
          method: "GET",
          url: "/taxonomies/blog_category/terms/visas?page=1&pageSize=1",
        })
      ).json();
      expect(first.entries.map((e: { slug: string }) => e.slug)).toEqual([pub.slug]);
    });
  });

  it("404s an unknown/inactive taxonomy or term", async () => {
    await seed();
    expect((await app.inject({ method: "GET", url: "/taxonomies/nope" })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/taxonomies/blog_category/terms/hidden" }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/taxonomies/blog_category/terms/ghost" }))
        .statusCode,
    ).toBe(404);
    await prisma.taxonomy.update({ where: { key: "blog_category" }, data: { isActive: false } });
    expect((await app.inject({ method: "GET", url: "/taxonomies/blog_category" })).statusCode).toBe(
      404,
    );
  });
});
