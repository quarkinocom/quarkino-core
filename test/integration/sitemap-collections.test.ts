import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { catalogFixture } = await import("../fixtures/catalog.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const { updateEntry } = await import("../../src/repositories/content/entry.repository.js");

/**
 * The catalogue's collections in the sitemap.
 *
 * A collection is an entry of the routable `collection` type, so the one
 * entries contributor lists it (`content.entries`): under the type's path
 * pattern when it has one, at `/{slug}` when not, which is the address the
 * public canonical read (`GET /seo/canonical`) answers. A second contributor for the same
 * rows would list each URL twice. What this file pins is that the listing is
 * the public one: a draft, a deleted collection and one restricted to a role
 * are never listed, the coverage guard counts the type, and a change to a
 * collection asks for a rebuild like any entry.
 *
 * The curated rails (`/collections/:key`, the `Collection` model) are not
 * pages: they have no status and no address of their own, and a storefront
 * renders them inside a page. They are not listed.
 */

describe("the catalogue's collections in the sitemap", () => {
  let app: FastifyInstance;
  let typeId: string;
  const BASE = "https://shop.example";

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await catalogFixture();
    shards.resetSitemapRebuildStateForTests();
    typeId = (await prisma.contentType.findUniqueOrThrow({ where: { key: "collection" } })).id;
  });

  const collection = (
    slug: string,
    extra: { status?: "PUBLISHED" | "DRAFT"; deletedAt?: Date; visibleToRoleIds?: string[] } = {},
  ) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: slug,
        slug,
        locale: "en",
        status: extra.status ?? "PUBLISHED",
        publishedAt: extra.status === "DRAFT" ? null : new Date(),
        deletedAt: extra.deletedAt ?? null,
        visibleToRoleIds: extra.visibleToRoleIds ?? [],
        data: {},
      },
    });

  const listedPaths = async () => {
    const report = await shards.regenerateSitemap(BASE);
    const xml = (await app.inject({ method: "GET", url: "/seo/sitemap-en-0.xml" })).body;
    const paths = [...xml.matchAll(/<loc>https:\/\/shop\.example([^<]*)<\/loc>/g)].map((m) => m[1]);
    return { report, paths };
  };

  /** The address the public canonical read gives a collection by its type and slug. */
  const canonicalPathOf = async (slug: string) => {
    const response = await app.inject({
      method: "GET",
      url: `/seo/canonical?typeKey=collection&slug=${slug}`,
    });
    expect(response.statusCode, response.body).toBe(200);
    // The catalogue's own read of the same collection answers it too.
    const read = await app.inject({ method: "GET", url: `/catalog/collections/${slug}` });
    expect(read.statusCode, read.body).toBe(200);
    return (response.json() as { canonical: { path: string } }).canonical.path;
  };

  it("C1 a published collection is listed at the address its public read answers, under the type's pattern", async () => {
    await prisma.contentType.update({
      where: { id: typeId },
      data: { config: { pathPattern: "/collections/{slug}" } },
    });
    await collection("spring");

    const { report, paths } = await listedPaths();
    expect(await canonicalPathOf("spring")).toBe("/collections/spring");
    expect(paths).toContain("/collections/spring");
    expect(paths).not.toContain("/spring");
    // Listed once: the entries contributor is the only one that lists it.
    expect(paths.filter((p) => p === "/collections/spring")).toHaveLength(1);
    expect(report.uncoveredTypes).toEqual([]);
  });

  it("C2 without a pattern it is listed at /{slug}, still the public read's own address", async () => {
    await collection("autumn");
    const { paths } = await listedPaths();
    expect(await canonicalPathOf("autumn")).toBe("/autumn");
    expect(paths).toContain("/autumn");
  });

  it("C3 🔒 a draft, a deleted and a role-restricted collection are never listed", async () => {
    await prisma.contentType.update({
      where: { id: typeId },
      data: { config: { pathPattern: "/collections/{slug}" } },
    });
    const role = await prisma.role.create({ data: { key: "members", name: "Members" } });
    await collection("open");
    await collection("draft-one", { status: "DRAFT" });
    await collection("gone", { deletedAt: new Date() });
    await collection("members", { visibleToRoleIds: [role.id] });

    const { report, paths } = await listedPaths();
    expect(paths).toContain("/collections/open");
    for (const hidden of ["draft-one", "gone", "members"]) {
      expect(paths, hidden).not.toContain(`/collections/${hidden}`);
      expect(paths, hidden).not.toContain(`/${hidden}`);
    }
    expect(report.excludedByReason.entitlement ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("C4 the coverage guard counts the collection type as covered", async () => {
    await collection("covered");
    const { report } = await listedPaths();
    expect(report.uncoveredTypes).not.toContain("collection");
    expect(report.uncoveredTypes).toEqual([]);
  });

  it("C5 a change to a collection asks for a sitemap rebuild", async () => {
    const row = await collection("renamed");
    shards.resetSitemapRebuildStateForTests();
    expect(shards.sitemapRegenerationPending()).toBe(false);
    await updateEntry(row.id, { title: "Renamed" });
    expect(shards.sitemapRegenerationPending()).toBe(true);
  });
});
