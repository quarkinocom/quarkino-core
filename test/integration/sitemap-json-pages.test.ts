import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The JSON sitemap's paging, at a boundary a test can afford (#1139).
 *
 * The page size is the protocol's 50,000, and fifty thousand real entries is
 * not a test. So the constant is replaced — here, and only here — with 2. The
 * arithmetic that can be wrong is the same at 2 as at 50,000: a URL lost or
 * doubled at a boundary, a `total` that counts one page instead of the set, a
 * last page that answers 404 instead of emptily. Unlike the pure split test in
 * `sitemap.test.ts`, this one runs through the real store and the real route.
 *
 * `shardUrls` is replaced beside the constant because its default argument was
 * bound to the original when its module was evaluated.
 */
vi.mock("../../src/services/seo/sitemap/assemble.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/services/seo/sitemap/assemble.js")>();
  return {
    ...original,
    MAX_URLS_PER_SHARD: 2,
    shardUrls: <T>(urls: readonly T[], size = 2) => original.shardUrls(urls, size),
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const assemble = await import("../../src/services/seo/sitemap/assemble.js");

describe("the JSON sitemap, paged at the protocol's cap (#1139)", () => {
  let app: FastifyInstance;
  let contentTypeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    shards.resetSitemapRebuildStateForTests();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    contentTypeId = type.id;
  });

  const makeEntry = (slug: string) =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: {},
        publishedAt: new Date(),
      },
    });

  interface Page {
    urls: { loc: string; lastmod: string | null }[];
    total: number;
    page: number;
    pageSize: number;
  }

  const page = async (n?: number): Promise<Page> => {
    const res = await app.inject({
      method: "GET",
      url: n === undefined ? "/seo/sitemap" : `/seo/sitemap?page=${n}`,
    });
    expect(res.statusCode).toBe(200);
    return res.json() as Page;
  };

  it("🔴 splits the set into pages of the cap, losing and doubling nothing at a boundary", async () => {
    for (const slug of ["a-one", "b-two", "c-three", "d-four"]) await makeEntry(slug);
    await shards.regenerateSitemap("https://example.test");
    const published = (await assemble.assembleSitemapUrls()).urls.length;
    expect(published).toBeGreaterThan(2); // the split is real, not a single page

    const first = await page();
    expect(first.page).toBe(1);
    expect(first.pageSize).toBe(2);
    expect(first.total).toBe(published);

    const collected: string[] = [];
    for (let n = 1; n <= Math.ceil(published / first.pageSize); n += 1) {
      const current = await page(n);
      expect(current.urls.length, "no page exceeds the cap").toBeLessThanOrEqual(current.pageSize);
      expect(current.total, "every page states the size of the whole set").toBe(published);
      expect(current.page).toBe(n);
      collected.push(...current.urls.map((u) => u.loc));
    }
    expect(collected).toHaveLength(published);
    expect(new Set(collected).size, "no URL is on two pages").toBe(published);
    for (const loc of collected) expect(loc).toMatch(/^https?:\/\//);
  });

  it("🔴 answers past the end with an empty page, and does not walk the site to learn it", async () => {
    await makeEntry("only-piece");
    await shards.regenerateSitemap("https://example.test");
    const published = (await assemble.assembleSitemapUrls()).urls.length;

    const walks = assemble.sitemapAssemblyCount();
    const past = await page(9);
    expect(past.urls).toEqual([]);
    expect(past.total, "how many there are is still answered").toBe(published);
    expect(past.page).toBe(9);
    // A guessed page number is answered from what is stored. Assembling to
    // discover the page is not there would make every probe a full walk.
    expect(assemble.sitemapAssemblyCount()).toBe(walks);
  });

  it("refuses a page that is not one: zero, negative, and not a number", async () => {
    await makeEntry("validated-piece");
    await shards.regenerateSitemap("https://example.test");

    for (const query of ["page=0", "page=-1", "page=abc", "page=1&pageSize=5", "since=x"]) {
      const res = await app.inject({ method: "GET", url: `/seo/sitemap?${query}` });
      expect(res.statusCode, query).toBe(400);
    }
  });
});
