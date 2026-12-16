import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.7 — public content list `?terms=` classification filter + entry.terms enrichment.

describe("public content list — taxonomy filter (T13.7)", () => {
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
    const cat = await prisma.taxonomy.create({ data: { key: "blog_category", name: "Category" } });
    const tag = await prisma.taxonomy.create({
      data: { key: "blog_tag", name: "Tag", hierarchical: false },
    });

    const guides = await prisma.term.create({
      data: { taxonomyId: cat.id, name: "Guides", slug: "guides", path: "/", depth: 0 },
    });
    const visas = await prisma.term.create({
      data: {
        taxonomyId: cat.id,
        parentId: guides.id,
        name: "Visas",
        slug: "visas",
        path: `/${guides.id}/`,
        depth: 1,
      },
    });
    const gear = await prisma.term.create({
      data: { taxonomyId: cat.id, name: "Gear", slug: "gear", path: "/", depth: 0, sortOrder: 1 },
    });
    const featured = await prisma.term.create({
      data: { taxonomyId: tag.id, name: "Featured", slug: "featured", path: "/", depth: 0 },
    });

    const mkEntry = (slug: string, status: "PUBLISHED" | "DRAFT", termIds: string[]) =>
      prisma.entry.create({
        data: {
          contentTypeId: ct.id,
          title: slug,
          slug,
          data: {},
          status,
          publishedAt: status === "PUBLISHED" ? new Date() : null,
          terms: { create: termIds.map((termId) => ({ termId })) },
        },
      });

    await mkEntry("work-visa", "PUBLISHED", [visas.id]);
    await mkEntry("packing", "PUBLISHED", [gear.id]);
    await mkEntry("featured-visa", "PUBLISHED", [visas.id, featured.id]);
    await mkEntry("draft-gear", "DRAFT", [gear.id]);
  }

  const list = (qs: string) =>
    app.inject({ method: "GET", url: `/content/blog-post${qs}` }).then((r) => {
      expect(r.statusCode).toBe(200);
      return r
        .json()
        .entries.map((e: { slug: string }) => e.slug)
        .sort();
    });

  it("OR (default): matches ANY listed term; drafts never appear", async () => {
    await seed();
    expect(await list("?terms=gear")).toEqual(["packing"]);
    expect(await list("?terms=gear,visas")).toEqual(["featured-visa", "packing", "work-visa"]);
  });

  it("a parent term alone matches nothing; includeSubtree pulls in its descendants", async () => {
    await seed();
    expect(await list("?terms=guides")).toEqual([]);
    expect(await list("?terms=guides&includeSubtree=true")).toEqual(["featured-visa", "work-visa"]);
  });

  it("AND requires ALL listed terms (across taxonomies)", async () => {
    await seed();
    expect(await list("?terms=visas,featured&termMode=and")).toEqual(["featured-visa"]);
    // OR over the same two → both visa entries
    expect(await list("?terms=visas,featured&termMode=or")).toEqual(["featured-visa", "work-visa"]);
  });

  it("an unknown slug yields nothing in AND, and is ignored in OR", async () => {
    await seed();
    expect(await list("?terms=ghost&termMode=and")).toEqual([]);
    expect(await list("?terms=ghost")).toEqual([]); // OR union empty → no matches
    expect(await list("?terms=ghost,gear")).toEqual(["packing"]); // OR drops the unknown
  });

  it("enriches every entry with its terms (taxonomy key + name + slug), no N+1", async () => {
    await seed();
    const res = await app.inject({ method: "GET", url: "/content/blog-post?terms=featured" });
    const entry = res.json().entries[0];
    expect(entry.slug).toBe("featured-visa");
    const terms = (entry.terms as { taxonomy: string; slug: string }[])
      .map((t) => `${t.taxonomy}:${t.slug}`)
      .sort();
    expect(terms).toEqual(["blog_category:visas", "blog_tag:featured"]);
  });

  it("exposes terms on the single-entry read too", async () => {
    await seed();
    const res = await app.inject({ method: "GET", url: "/content/blog-post/work-visa" });
    expect(res.statusCode).toBe(200);
    expect(res.json().terms).toEqual([{ taxonomy: "blog_category", name: "Visas", slug: "visas" }]);
  });
});
