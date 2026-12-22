import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const { ROBOTS_DISALLOW_KEY } = await import("../../src/services/seo/sitemap.service.js");
const { updateSettingForAdmin } = await import("../../src/services/settings/settings.service.js");
const { DEFAULT_SETTINGS_CAPABILITY } =
  await import("../../src/services/settings/setting-groups.js");
const { publishEntry, unpublishEntry, softDeleteEntry } =
  await import("../../src/repositories/content/entry.repository.js");
const { createTerm } = await import("../../src/repositories/taxonomy/taxonomy.repository.js");
const { rootAccess } = await import("../helpers/access.js");
const { setEntryParent } = await import("../../src/services/content/entry-move.service.js");
const { resolveCanonical } = await import("../../src/services/seo/canonical.service.js");

describe("sitemap, canonical and the plain page — F-417, F-418, F-419, F-422, F-622", () => {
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
    contentTypeId = (
      await prisma.contentType.create({
        data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
      })
    ).id;
  });

  const makeEntry = (slug: string, status: "PUBLISHED" | "DRAFT" = "PUBLISHED", locale = "en") =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        urlEncode: slug,
        locale,
        status,
        data: {},
        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      },
    });
  const settle = async () => {
    await shards.flushSitemapRegeneration();
    shards.resetSitemapRebuildStateForTests();
  };
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: path, headers });

  describe("F-417 — what changes the sitemap asks for a rebuild", () => {
    it("🔴 F-417: publish, unpublish and trash each leave a rebuild pending", async () => {
      const entry = await makeEntry("moves-around", "DRAFT");
      await settle();

      await publishEntry(entry.id);
      expect(shards.sitemapRegenerationPending(), "publish").toBe(true);
      await settle();

      await unpublishEntry(entry.id);
      expect(shards.sitemapRegenerationPending(), "unpublish").toBe(true);
      await settle();

      await softDeleteEntry(entry.id);
      expect(shards.sitemapRegenerationPending(), "trash").toBe(true);
    });

    it("🔴 F-417: a term write and a robots_disallow change each leave a rebuild pending", async () => {
      const taxonomy = await prisma.taxonomy.create({
        data: { key: "topics", name: "Topics" } as never,
      });
      await settle();
      await createTerm({ taxonomyId: taxonomy.id, name: "Shoes", slug: "shoes" });
      expect(shards.sitemapRegenerationPending(), "term").toBe(true);
      await settle();

      await prisma.setting.create({
        data: {
          key: ROBOTS_DISALLOW_KEY,
          group: "seo",
          label: "Disallow",
          type: "TEXT",
          value: "",
        },
      });
      await updateSettingForAdmin(
        ROBOTS_DISALLOW_KEY,
        { value: "/private" },
        new Set([DEFAULT_SETTINGS_CAPABILITY]),
      );
      expect(shards.sitemapRegenerationPending(), "robots_disallow").toBe(true);
    });
  });

  describe("F-418 — the first request on an empty store", () => {
    it("🔴 F-418: asking for one locale's part leaves an index that lists every locale", async () => {
      await makeEntry("english-page", "PUBLISHED", "en");
      await makeEntry("persian-page", "PUBLISHED", "fa");
      expect(await prisma.sitemapShard.count()).toBe(0);

      const part = await get("/seo/sitemap-en-0.xml");
      expect(part.statusCode).toBe(200);
      const index = await get("/seo/sitemap.xml");
      expect(index.body).toContain("sitemap-en-0.xml");
      expect(index.body).toContain("sitemap-fa-0.xml");
      expect((await get("/seo/sitemap-fa-0.xml")).statusCode).toBe(200);
    });
  });

  describe("F-419 — canonical and sitemap use the composed address", () => {
    async function composedChild() {
      await prisma.contentType.update({
        where: { id: contentTypeId },
        data: { config: { hierarchy: { enabled: true, maxDepth: 4, composedUrls: true } } },
      });
      const parent = await makeEntry("hub");
      const child = await makeEntry("piece");
      await setEntryParent(child.id, parent.id, rootAccess());
      return { parent, child };
    }

    it("🔴 F-419: the canonical of a child under a parent is the address its move redirects to", async () => {
      const { child } = await composedChild();
      const answer = await resolveCanonical(
        { path: "/hub/piece" },
        { userId: null, storefrontUrl: "https://shop.example" },
      );
      expect(answer.canonical.path).toBe("/hub/piece");
      expect(answer.canonical.url).toBe("https://shop.example/hub/piece");
    });

    it("🔴 F-419: the sitemap lists the composed address and not /piece", async () => {
      await composedChild();
      await shards.regenerateSitemap("https://shop.example");
      const xml = (await get("/seo/sitemap-en-0.xml")).body;
      expect(xml).toContain("<loc>https://shop.example/hub/piece</loc>");
      expect(xml).not.toContain("<loc>https://shop.example/piece</loc>");
    });
  });

  describe("F-422 — paths in <loc> and href are percent-encoded", () => {
    it("🔴 F-422: a Persian slug is encoded in the XML and the plain page", async () => {
      await makeEntry("\u06a9\u062a\u0627\u0628");
      await shards.regenerateSitemap("https://shop.example");
      const xml = (await get("/seo/sitemap-en-0.xml")).body;
      expect(xml).toContain("<loc>https://shop.example/%DA%A9%D8%AA%D8%A7%D8%A8</loc>");
      const page = (await get("/seo/sitemap.html")).body;
      expect(page).toContain('href="https://shop.example/%DA%A9%D8%AA%D8%A7%D8%A8"');
    });
  });

  describe("F-622 — the plain page's head", () => {
    it("🔴 F-622: the canonical is where it is served, and lang and dir follow the locale", async () => {
      await makeEntry("a-page");
      await shards.regenerateSitemap("https://shop.example");
      const en = (await get("/seo/sitemap.html", { "accept-language": "en" })).body;
      expect(en).toContain('<link rel="canonical" href="https://shop.example/seo/sitemap.html"/>');
      expect(en).toContain('<html lang="en" dir="ltr">');
      const fa = (await get("/seo/sitemap.html", { "accept-language": "fa" })).body;
      expect(fa).toContain('<html lang="fa" dir="rtl">');
    });
  });
});
