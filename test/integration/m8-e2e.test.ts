import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { sitemapIndexPath, sitemapUrlOn } = await import("../../src/services/seo/sitemap/paths.js");

// T8.6 — the full M8 SEO flow: an entry's resolved meta + OG image + JSON-LD on
// public read, its presence in the sitemap (noindex excluded), and the
// site-wide JSON-LD + robots from settings.

describe("M8 SEO full flow (T8.6)", () => {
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

  const get = (url: string) => app.inject({ method: "GET", url });

  it("carries SEO from settings + entry through read, sitemap, site JSON-LD, robots", async () => {
    // Site-wide defaults + brand identity.
    const logo = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/logo.png",
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "logo.png",
        checksum: "logo-sum",
        variants: { webp: { key: "media/logo/webp.webp", url: "raw", width: 200, height: 200 } },
      },
    });
    const og = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/og.png",
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "og.png",
        checksum: "og-sum",
        variants: { webp: { key: "media/og/webp.webp", url: "raw", width: 1200, height: 630 } },
      },
    });
    await prisma.setting.createMany({
      data: [
        {
          key: "site_title",
          group: "general",
          label: "Title",
          type: "TEXT",
          value: "Quarkino Demo",
        },
        {
          key: "seo_title_template",
          group: "seo",
          label: "T",
          type: "TEXT",
          value: "%s · Demo Site",
        },
        { key: "logo", group: "branding", label: "Logo", type: "IMAGE", value: logo.id },
        {
          key: "instagram_url",
          group: "social",
          label: "IG",
          type: "URL",
          value: "https://instagram.com/example",
        },
      ],
    });

    const blog = await prisma.contentType.create({
      data: { key: "blog-post", name: "Blog post", kind: "COLLECTION", isRoutable: true },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: blog.id,
        title: "On Provenance",
        slug: "on-provenance",
        status: "PUBLISHED",
        publishedAt: new Date("2026-08-01T00:00:00.000Z"),
        data: {},
        seo: { ogImage: og.id },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: blog.id,
        title: "Hidden",
        slug: "hidden",
        status: "PUBLISHED",
        data: {},
        seo: { noindex: true },
      },
    });

    // 1) Public read: title template applied, OG image resolved, Article JSON-LD.
    const seo = (await get("/content/blog-post/on-provenance")).json().seo;
    expect(seo.metaTitle).toBe("On Provenance · Demo Site");
    expect(seo.ogImageUrl).toBe(`http://localhost:4000/media/${og.id}/webp`);
    const article = (seo.jsonLd as Record<string, unknown>[]).find((n) => n["@type"] === "Article");
    expect(article).toMatchObject({ datePublished: "2026-08-01T00:00:00.000Z" });

    // 2) Sitemap: includes the published entry, excludes the noindex one.
    const locs = ((await get("/seo/sitemap")).json().urls as { loc: string }[]).map((u) => u.loc);
    expect(locs).toContain("http://localhost:3000/on-provenance");
    expect(locs).not.toContain("http://localhost:3000/hidden");

    // 3) Site JSON-LD: Organization from settings with resolved logo + sameAs.
    const [org, website] = (await get("/seo/site")).json().jsonLd;
    expect(org).toMatchObject({
      "@type": "Organization",
      name: "Quarkino Demo",
      logo: expect.stringContaining(`http://localhost:4000/media/${logo.id}`),
      sameAs: ["https://instagram.com/example"],
    });
    expect(website["@type"]).toBe("WebSite");

    // 4) Robots: default disallow + absolute sitemap URL.
    //
    // The second copy of the same stale spelling `seo-sitemap.test.ts` carried
    // (#950). Both were written from the code that built the string, not from
    // what a crawler would find at it, so both pinned a URL that 404s. The
    // sitemap lives under `/seo`, and `sitemapUrlOn()` is now the one place
    // that spells it.
    const robots = (await get("/seo/robots")).json();
    expect(robots.sitemapUrl).toBe(sitemapUrlOn("http://localhost:3000", sitemapIndexPath()));
    expect(robots.rules[0].disallow).toContain("/admin");
  });
});
