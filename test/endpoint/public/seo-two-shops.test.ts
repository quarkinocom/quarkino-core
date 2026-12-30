import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError } = await import("../../helpers/contract.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");
const shards = await import("../../../src/services/seo/sitemap/shards.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Two shops on one instance, each with its own address (F-420, F-421).
 *
 * A storefront names its shop with `x-storefront-key`. The canonical and the
 * site's identity already took that shop's address; the page and the name came
 * from the whole instance, so one shop's page had a canonical on the other's site.
 */

let app: FastifyInstance;
let typeId: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

const setting = (key: string, value: string) =>
  prisma.setting.create({ data: { key, value, group: "general", label: key, type: "TEXT" } });
const override = (organizationId: string, key: string, value: string) =>
  prisma.organizationSetting.create({ data: { organizationId, key, value } });
async function shop(key: string) {
  const { id } = await prisma.organization.create({ data: { key, name: key } });
  return { id, key: await keyOf(id) };
}
async function keyOf(organizationId: string) {
  const key = generateStorefrontKey();
  await prisma.storefrontKey.create({ data: { organizationId, key, label: "web" } });
  return key;
}
const page = (organizationId: string, slug: string, locale = "en", group?: string) =>
  prisma.entry.create({
    data: {
      organizationId,
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: slug,
      locale,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
      ...(group ? { translationGroupId: group } : {}),
    },
  });
const get = (url: string, key?: string) =>
  app.inject({ method: "GET", url, ...(key ? { headers: { "x-storefront-key": key } } : {}) });

beforeEach(async () => {
  await resetDatabase();
  typeId = (
    await prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION", isRoutable: true },
    })
  ).id;
  await setting("storefront_url", "https://main.example");
  await setting("site_title", "Main");
  await setting("contact_email", "hello@main.example");
});

describe("GET /seo/canonical — on a shop's storefront", () => {
  it("🔴 answers for its own page and not for another shop's, by path or by reference", async () => {
    const north = await shop("north");
    const south = await shop("south");
    await override(north.id, "storefront_url", "https://north.example");
    await override(south.id, "storefront_url", "https://south.example");
    await page(north.id, "north-lamps");
    await page(south.id, "south-lamps");

    const own = await get("/seo/canonical?path=/north-lamps", north.key);
    expect(own.json().canonical.url).toBe("https://north.example/north-lamps");
    const nothing = (await get("/seo/canonical?path=/no-such-page", north.key)).json();
    for (const question of ["path=/south-lamps", "typeKey=page&slug=south-lamps"]) {
      const other = await get(`/seo/canonical?${question}`, north.key);
      expectError(other, 404, "NOT_FOUND");
      expect(other.json()).toEqual(nothing);
    }
  });

  it("🔴 names no translation another shop owns", async () => {
    const north = await shop("north");
    const source = await page(north.id, "lamps");
    await page(north.id, "lampade", "it", source.translationGroupId);
    await page(ROOT_ORGANIZATION_ID, "lampen", "de", source.translationGroupId);
    const answer = await get("/seo/canonical?path=/lamps", north.key);
    expect(answer.json().alternates.map((one: { locale: string }) => one.locale)).toEqual(["it"]);
  });

  it("without a key, and with the instance's own on a one-shop instance, is as it was", async () => {
    await page(ROOT_ORGANIZATION_ID, "about");
    const plain = await get("/seo/canonical?path=/about");
    expect(plain.json().canonical.url).toBe("https://main.example/about");
    const keyed = await get("/seo/canonical?path=/about", await keyOf(ROOT_ORGANIZATION_ID));
    expect(keyed.json()).toEqual(plain.json());

    const north = await shop("north");
    await page(north.id, "north-lamps");
    const whole = await get("/seo/canonical?path=/north-lamps");
    expect(whole.statusCode, "no key reads the whole instance, as every public read").toBe(200);
  });
});

describe("GET /seo/site — on a shop's storefront", () => {
  const nodes = async (key?: string) => {
    const res = await get("/seo/site", key);
    expect(res.headers.vary).toMatch(/x-storefront-key/i);
    return res.json().jsonLd as Record<string, unknown>[];
  };

  it("🔴 says who that shop is, and the instance's answer where it set nothing", async () => {
    const north = await shop("north");
    await override(north.id, "storefront_url", "https://north.example");
    await override(north.id, "site_title", "North");
    const [organization, website] = await nodes(north.key);
    expect(organization).toMatchObject({
      name: "North",
      url: "https://north.example",
      contactPoint: [{ email: "hello@main.example" }],
    });
    expect(website).toMatchObject({ name: "North", url: "https://north.example" });
  });

  it("🔴 one shop's answer is never another's, whoever asked first", async () => {
    const shops = [];
    for (const key of ["north", "south"]) {
      const one = await shop(key);
      await override(one.id, "site_title", key);
      shops.push(one);
    }
    const nameFor = async (key?: string) => (await nodes(key))[0]!.name;
    for (let round = 0; round < 2; round += 1) {
      expect(await nameFor(shops[0]!.key)).toBe("north");
      expect(await nameFor()).toBe("Main");
      expect(await nameFor(shops[1]!.key)).toBe("south");
    }
  });

  it("without a key, and with the instance's own, is the instance's", async () => {
    const plain = await nodes();
    expect(plain[0]).toMatchObject({ name: "Main", url: "https://main.example" });
    expect(await nodes(await keyOf(ROOT_ORGANIZATION_ID))).toEqual(plain);
  });
});

describe("GET /seo/sitemap — each storefront its own (F-420)", () => {
  const paths = async (key?: string) =>
    ((await get("/seo/sitemap", key)).json().urls as { loc: string }[])
      .map((url) => url.loc)
      .sort();

  it("🔴 lists a shop's pages at its own address, and in no other shop's sitemap", async () => {
    const north = await shop("north");
    const south = await shop("south");
    await override(north.id, "storefront_url", "https://north.example");
    const northern = await page(north.id, "north-lamps");
    await page(south.id, "south-lamps", "it", northern.translationGroupId);
    await page(ROOT_ORGANIZATION_ID, "about");

    expect(await paths(north.key)).toEqual([
      "https://north.example/",
      "https://north.example/north-lamps",
    ]);
    // South has no address of its own: it is read at the instance's, and stays in its sitemap.
    expect(await paths(south.key)).toEqual([
      "https://main.example/",
      "https://main.example/south-lamps",
    ]);
    expect(await paths()).toEqual([
      "https://main.example/",
      "https://main.example/about",
      "https://main.example/south-lamps",
    ]);
    const xml = (await get("/seo/sitemap-en-0.xml", north.key)).body;
    expect(xml).toContain("<loc>https://north.example/north-lamps</loc>");
    expect(xml, "a translation another shop owns is not an alternate").not.toContain("south-lamps");
    expect((await get("/seo/sitemap.xml", north.key)).body).toContain(
      "https://north.example/seo/sitemap-en-0.xml",
    );
    expect((await get("/seo/sitemap.html", north.key)).body).not.toContain("about");
  });

  it("🔴 an address set later moves the pages out of the instance's, and a new page reaches both kinds", async () => {
    const north = await shop("north");
    await page(north.id, "north-lamps");
    await page(ROOT_ORGANIZATION_ID, "about");
    expect(await paths()).toContain("https://main.example/north-lamps");
    await paths(north.key);

    await override(north.id, "storefront_url", "https://north.example");
    await page(north.id, "north-chairs");
    await shards.flushSitemapRegeneration();
    expect(await paths()).toEqual(["https://main.example/", "https://main.example/about"]);
    expect(await paths(north.key)).toEqual([
      "https://north.example/",
      "https://north.example/north-chairs",
      "https://north.example/north-lamps",
    ]);
  });

  it("with one organisation, its key and no key answer alike", async () => {
    await page(ROOT_ORGANIZATION_ID, "about");
    expect(await paths(await keyOf(ROOT_ORGANIZATION_ID))).toEqual(await paths());
  });

  it("a stored document is served without walking the content again", async () => {
    const north = await shop("north");
    await paths(north.key);
    const { sitemapAssemblyCount } = await import("../../../src/services/seo/sitemap/assemble.js");
    const before = sitemapAssemblyCount();
    await paths(north.key);
    expect((await get("/seo/sitemap-en-7.xml", north.key)).statusCode).toBe(404);
    expect(sitemapAssemblyCount()).toBe(before);
  });
});

describe("GET /seo/robots — each storefront its own (F-420)", () => {
  it("🔴 names the shop's sitemap and its own rules, the instance's where it set none", async () => {
    await setting("robots_disallow", "/admin");
    const north = await shop("north");
    await override(north.id, "storefront_url", "https://north.example");
    const robots = async (key?: string) => (await get("/seo/robots", key)).json();

    expect(await robots(north.key)).toMatchObject({
      sitemapUrl: "https://north.example/seo/sitemap.xml",
      rules: [{ disallow: ["/admin"] }],
    });
    await override(north.id, "robots_disallow", "/north-draft");
    await page(north.id, "north-draft");
    expect((await robots(north.key)).rules[0].disallow).toEqual(["/north-draft"]);
    const urls = (await get("/seo/sitemap", north.key)).json().urls as { loc: string }[];
    expect(urls.map((url) => url.loc)).not.toContain("https://north.example/north-draft");
    expect(await robots()).toMatchObject({
      sitemapUrl: "https://main.example/seo/sitemap.xml",
      rules: [{ disallow: ["/admin"] }],
    });
  });
});
