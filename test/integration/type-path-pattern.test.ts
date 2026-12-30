import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const { resolveCanonical } = await import("../../src/services/seo/canonical.service.js");
const { routableTypesWithoutContributor } =
  await import("../../src/services/seo/sitemap/registry.js");
const { normalizeContentTypeConfig, readContentTypeConfig } =
  await import("../../src/models/content/content-relations.config.js");

/**
 * A content type's path pattern (`config.pathPattern`): where its entries live
 * on the storefront. The canonical, the sitemap and the path-to-entry
 * resolution all read it through the entry's composed address, so they name one
 * URL: a collection type with `/collections/{slug}` is listed in the sitemap
 * there, and nowhere else.
 */

describe("a content type's path pattern", () => {
  let app: FastifyInstance;
  let typeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    shards.resetSitemapRebuildStateForTests();
    typeId = (
      await prisma.contentType.create({
        data: { key: "collection", name: "Collection", kind: "COLLECTION", isRoutable: true },
      })
    ).id;
  });

  const makeEntry = (slug: string) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: slug,
        slug,
        urlEncode: slug,
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
  const setPattern = (pathPattern: string) =>
    prisma.contentType.update({ where: { id: typeId }, data: { config: { pathPattern } } });
  const get = (path: string) => app.inject({ method: "GET", url: path });

  it("P1 the write takes a pattern ending in its slug, and refuses one that could not lead back", () => {
    expect(normalizeContentTypeConfig({ pathPattern: "/collections/{slug}" }).pathPattern).toBe(
      "/collections/{slug}",
    );
    expect(normalizeContentTypeConfig({ pathPattern: "/{key}/{slug}" }).pathPattern).toBe(
      "/{key}/{slug}",
    );
    const refusal = (config: unknown): unknown => {
      try {
        normalizeContentTypeConfig(config);
      } catch (error) {
        return (error as { fields?: unknown }).fields;
      }
      return "accepted";
    };
    for (const [pattern, key] of [
      ["collections/{slug}", "config.path_pattern_not_a_pattern"],
      ["/c/{slug}?x", "config.path_pattern_not_a_pattern"],
      ["/c/{locale}/{slug}", "config.path_pattern_unknown_placeholder"],
      ["/{slug}/page", "config.path_pattern_slug_last"],
      ["/{slug}/{slug}", "config.path_pattern_slug_last"],
      ["/collections", "config.path_pattern_slug_last"],
    ] as const) {
      expect(refusal({ pathPattern: pattern }), pattern).toEqual({ "config.pathPattern": key });
    }
    expect(
      refusal({
        hierarchy: { enabled: true, maxDepth: 3, composedUrls: true },
        pathPattern: "/c/{slug}",
      }),
    ).toEqual({ "config.pathPattern": "config.path_pattern_with_composed_urls" });
    // A stored pattern that is no longer usable reads as none.
    expect(readContentTypeConfig({ pathPattern: "/{slug}/x" }).pathPattern).toBeUndefined();
  });

  // The admin write itself is S4d in test/endpoint/admin/content-types.test.ts.

  it("P3 the canonical, the path resolution and the sitemap all name the patterned address, and only it", async () => {
    await setPattern("/collections/{slug}");
    await makeEntry("spring");

    const answer = await resolveCanonical(
      { path: "/collections/spring" },
      { userId: null, storefrontUrl: "https://shop.example", storefront: null },
    );
    expect(answer.canonical.path).toBe("/collections/spring");
    expect(answer.canonical.url).toBe("https://shop.example/collections/spring");

    await shards.regenerateSitemap("https://shop.example");
    const xml = (await get("/seo/sitemap-en-0.xml")).body;
    expect(xml).toContain("<loc>https://shop.example/collections/spring</loc>");
    expect(xml).not.toContain("<loc>https://shop.example/spring</loc>");

    // The coverage guard asks the same question, so the type is covered.
    expect(await routableTypesWithoutContributor(new Set(["/collections/spring"]))).toEqual([]);
  });

  it("P4 the type's key may be part of the address, and no pattern keeps /{slug}", async () => {
    await makeEntry("plain");
    const plain = await resolveCanonical(
      { path: "/plain" },
      { userId: null, storefrontUrl: "", storefront: null },
    );
    expect(plain.canonical.path).toBe("/plain");

    await setPattern("/{key}/{slug}");
    const keyed = await resolveCanonical(
      { path: "/collection/plain" },
      { userId: null, storefrontUrl: "", storefront: null },
    );
    expect(keyed.canonical.path).toBe("/collection/plain");
  });
});
