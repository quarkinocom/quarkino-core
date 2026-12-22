import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * Everything the site tells a crawler (T30.102) — the sitemap index, its shards,
 * the human sitemap, the storefront's data endpoint, robots, the site JSON-LD
 * and the canonical.
 *
 * ## The scenario class is DISCLOSURE and AGREEMENT
 *
 * A sitemap that names a restricted URL discloses it permanently, to everyone,
 * because the document is fetched and cached by people nobody here controls.
 * And two formats that CAN disagree eventually will, about exactly that URL.
 *
 * So the two assertions this file exists for are: one corpus, both formats,
 * every restricted URL absent from each; and the two documents' URL sets equal,
 * parsed back out of what was actually SERVED.
 *
 * ## Why over HTTP, when `test/integration/sitemap.test.ts` already does this
 *
 * That file drives the same claims against the STORE — `sitemapUrlSets()` reads
 * the assembled set and renders it. This one fetches the index, parses the shard
 * addresses out of it, fetches each of those, and parses the URLs out of the
 * bodies that came back. The difference is not pedantry: a shard that exists in
 * the store and 404s over HTTP passes there and fails here, and "every shard the
 * index names is one the server actually serves" is an HTTP claim that cannot be
 * made anywhere else.
 *
 * Referenced rather than repeated, because two tests of one rule disagree the
 * day the rule changes:
 *
 * - the contributor registry, the duplicate-key refusal, and the detection of a
 *   routable type nothing covers — `sitemap.test.ts`;
 * - splitting at the protocol's 50,000 limit, which needs a stubbed contributor
 *   producing 50,001 URLs — `sitemap.test.ts`;
 * - the debounce: a hundred changes in the window produce ONE rebuild, counted
 *   by counting rebuilds — `sitemap.test.ts`, which can reach the counter;
 * - the canonical's redirect-following, its SQL/TypeScript parity, and its
 *   entitlement cases — `test/integration/seo-canonical.test.ts`.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;
let addresses = 0;
let currentIp = "10.35.0.1";
const ip = () => `10.35.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;
const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, opts: { cookie?: string } = {}) =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: currentIp,
    ...(opts.cookie ? { headers: { cookie: opts.cookie } } : {}),
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  currentIp = ip();
});

// ---------------------------------------------------------------------------
// One corpus. Every scenario below drives THIS set, which is what makes
// "absent from both formats" a claim about one world rather than two.
// ---------------------------------------------------------------------------

interface Corpus {
  typeKey: string;
  contentTypeId: string;
  /** Paths that must appear in every format. */
  published: string[];
  /** Paths that must appear in none, with the rule that should have removed each. */
  restricted: { path: string; reason: string }[];
}

async function seedCorpus(): Promise<Corpus> {
  const type = await prisma.contentType.create({
    data: { key: `page-${uid()}`, name: "Page", kind: "COLLECTION", isRoutable: true },
  });
  const mk = (slug: string, extra: Prisma.EntryUncheckedCreateInput | object = {}) =>
    prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
        ...(extra as object),
      } as Prisma.EntryUncheckedCreateInput,
    });

  await mk("open-page");
  await mk("second-open-page");
  await mk("members-only", { data: { requires_entitlement: "content.read" } });
  await mk("staff-only", { visibleToRoleIds: ["some-role-id"] });
  await mk("hidden-from-index", { seo: { noindex: true } });
  await mk("not-published-yet", { status: "DRAFT", publishedAt: null });
  await mk("admin-area");

  // The instance's robots rules, which the sitemap must not contradict.
  await prisma.setting.upsert({
    where: { key: "robots_disallow" },
    update: { value: "/admin-area" },
    create: {
      key: "robots_disallow",
      label: "Robots disallow",
      group: "seo",
      type: "TEXT",
      value: "/admin-area",
    },
  });

  return {
    typeKey: type.key,
    contentTypeId: type.id,
    published: ["/", "/open-page", "/second-open-page"],
    restricted: [
      { path: "/members-only", reason: "entitlement" },
      { path: "/staff-only", reason: "entitlement (per-entry role restriction)" },
      { path: "/hidden-from-index", reason: "noindex" },
      { path: "/not-published-yet", reason: "unpublished" },
      { path: "/admin-area", reason: "robots_disallow" },
    ],
  };
}

/** The shard addresses the index promises. */
function shardAddresses(indexBody: string): string[] {
  return [...indexBody.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
}

const toPath = (absolute: string) => absolute.replace(/^https?:\/\/[^/]+/, "");

/**
 * Every URL the SERVED xml documents contain, by walking the index.
 *
 * Deliberately not `sitemapUrlSets()`: that reads the store. This reads what a
 * crawler would receive, which is the only version of the claim worth making at
 * this level.
 */
async function servedXmlUrls(): Promise<Set<string>> {
  const index = await get("/seo/sitemap.xml");
  expect(index.statusCode).toBe(200);
  const out = new Set<string>();
  for (const address of shardAddresses(index.body)) {
    const shard = await get(toPath(address));
    expect(shard.statusCode, `the index promised ${address} and the server refused it`).toBe(200);
    for (const match of shard.body.matchAll(/<loc>([^<]+)<\/loc>/g)) out.add(match[1]!);
  }
  return out;
}

/**
 * Every URL the SERVED html document lists.
 *
 * `<li><a href>` rather than every `href`, and the distinction is a real one:
 * the page carries a `<link rel="canonical">` pointing at ITSELF, which is page
 * chrome and not a listed URL. Comparing every `href` would make the two sets
 * differ by that one entry for ever, which reads as a defect and is not one.
 */
async function servedHtmlUrls(): Promise<Set<string>> {
  const doc = await get("/seo/sitemap.html");
  expect(doc.statusCode).toBe(200);
  return new Set([...doc.body.matchAll(/<li><a href="([^"]+)"/g)].map((m) => m[1]!));
}

describe("GET /seo/sitemap.xml — the index, and every shard it promises", () => {
  it("🔴 S1 AC6 — every shard the index names is one the server actually serves", async () => {
    // The claim that can only be made here. An index that promises a file which
    // 404s is worse than no index: a crawler treats the whole sitemap as broken,
    // and nothing inside the API can notice, because the store has the shard.
    await seedCorpus();
    const index = await get("/seo/sitemap.xml");
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toContain("application/xml");

    const addresses = shardAddresses(index.body);
    expect(addresses.length, "an index naming nothing would pass every loop below").toBeGreaterThan(
      0,
    );
    for (const address of addresses) {
      const shard = await get(toPath(address));
      expect(shard.statusCode, `${address} was promised and refused`).toBe(200);
      expect(shard.headers["content-type"]).toContain("application/xml");
      expect(shard.body).toContain("<urlset");
    }
  });

  it("🔴 S2 AC4 — a cold instance answers correctly instead of 404ing until a job has run", async () => {
    // The shard store is empty on a fresh deployment and after any wipe. The
    // index must build what it needs rather than describing an empty site.
    await seedCorpus();
    await prisma.sitemapShard.deleteMany({});
    expect(await prisma.sitemapShard.count()).toBe(0);

    const index = await get("/seo/sitemap.xml");
    expect(index.statusCode).toBe(200);
    expect(shardAddresses(index.body).length).toBeGreaterThan(0);
    expect(
      await prisma.sitemapShard.count(),
      "the index materialised what it served, so the next request is a stored read",
    ).toBeGreaterThan(0);
  });

  it("S3 — the index is XML, tokenless, and names a lastmod per shard", async () => {
    await seedCorpus();
    const index = await get("/seo/sitemap.xml");
    expect(index.body).toContain("<sitemapindex");
    expect(index.body.match(/<lastmod>/g)?.length).toBe(shardAddresses(index.body).length);
    expect(index.headers["set-cookie"]).toBeUndefined();
  });

  it("S4 — an instance with nothing published still answers with a well-formed index", async () => {
    // The empty set. A sitemap that 500s on a brand-new instance is the first
    // thing an operator meets, and the home page is always there.
    const index = await get("/seo/sitemap.xml");
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain("<sitemapindex");
    const urls = await servedXmlUrls();
    expect([...urls].map(toPath)).toContain("/");
  });
});

describe("GET /seo/sitemap-{locale}-{index}.xml — one shard", () => {
  it("S1 happy — a shard lists its locale's URLs with lastmod, changefreq and priority", async () => {
    await seedCorpus();
    const index = await get("/seo/sitemap.xml");
    const first = toPath(shardAddresses(index.body)[0]!);
    const shard = await get(first);
    expect(shard.statusCode).toBe(200);
    expect(shard.body).toContain("<loc>");
    expect(shard.body).toContain("<changefreq>");
    expect(shard.body).toMatch(/<priority>\d\.\d<\/priority>/);
  });

  it("🔴 S2 AC4 — a MISS on an empty store builds the whole site once, so the index and its parts agree (F-418)", async () => {
    await seedCorpus();
    await prisma.sitemapShard.deleteMany({});

    const shard = await get("/seo/sitemap-site-0.xml");
    expect(shard.statusCode).toBe(200);
    expect(shard.body).toContain("<loc>");

    const stored = await prisma.sitemapShard.findMany({ select: { format: true, locale: true } });
    expect(stored, "an empty store is rebuilt whole, not one part of it (F-418)").toContainEqual({
      format: "xml",
      locale: "site",
    });
    expect(stored.length).toBeGreaterThan(1);
  });

  it("S3 notfound — an index past the end, an unknown locale, and a non-numeric index", async () => {
    await seedCorpus();
    for (const url of [
      "/seo/sitemap-site-99.xml",
      "/seo/sitemap-zz-0.xml",
      "/seo/sitemap-site-abc.xml",
      "/seo/sitemap-site--1.xml",
    ]) {
      const res = await get(url);
      expect(res.statusCode, `${url} answered ${res.statusCode}`).toBe(404);
      expect(res.headers["content-type"]).not.toContain("application/xml");
    }
  });

  it("S4 validation — an over-long locale or index is refused rather than looked up", async () => {
    await seedCorpus();
    const long = "a".repeat(40);
    expect((await get(`/seo/sitemap-${long}-0.xml`)).statusCode).toBe(400);
    expect((await get(`/seo/sitemap-site-${"9".repeat(20)}.xml`)).statusCode).toBe(400);
  });
});

describe("GET /seo/sitemap.html — the sitemap for a person", () => {
  it("S1 happy — an HTML document, grouped, listing the same kind of URLs", async () => {
    await seedCorpus();
    const doc = await get("/seo/sitemap.html");
    expect(doc.statusCode).toBe(200);
    expect(doc.headers["content-type"]).toContain("text/html");
    expect(doc.body).toContain("<h1>Sitemap</h1>");
    expect(doc.body).toContain("<section>");
    expect((await servedHtmlUrls()).size).toBeGreaterThan(1);
  });

  it("🔴 S2 AC2 — the XML and the HTML contain the SAME URL set, parsed out of what was served", async () => {
    // Compared as SETS, and parsed back out of the RENDERED documents rather
    // than taken from the assembled array — comparing two derivations of one
    // array is trivially equal and proves nothing. What can really go wrong is
    // a RENDERER quietly filtering, and only this catches it.
    await seedCorpus();
    const xml = await servedXmlUrls();
    const html = await servedHtmlUrls();

    expect(xml.size, "two empty sets are trivially equal").toBeGreaterThan(1);
    expect([...html].sort()).toEqual([...xml].sort());
  });

  it("S3 — the page is a valid document with its own canonical, and lists no restricted URL", async () => {
    const corpus = await seedCorpus();
    const doc = await get("/seo/sitemap.html");
    expect(doc.body).toContain("<!doctype html>");
    expect(doc.body).toContain('<link rel="canonical"');
    for (const { path } of corpus.restricted) {
      expect(doc.body, `${path} is listed in the human sitemap`).not.toContain(`"${path}"`);
    }
  });
});

describe("GET /seo/sitemap — the data endpoint the storefront reads", () => {
  it("🔴 S1 AC1 — one corpus, and every restricted URL is absent from ALL THREE surfaces", async () => {
    // AC 1. The predicate is meant to be one function that both formats call, so
    // the assertion drives ONE corpus through the XML, the HTML and the JSON and
    // asserts absence in each. A second implementation of the rule fails this by
    // existing — which is the whole reason the rule is one function.
    const corpus = await seedCorpus();

    const xml = new Set([...(await servedXmlUrls())].map(toPath));
    const html = new Set([...(await servedHtmlUrls())].map(toPath));
    const json = new Set(
      ((await get("/seo/sitemap")).json().urls as { loc: string }[]).map((u) => toPath(u.loc)),
    );

    for (const path of corpus.published) {
      for (const [name, set] of [
        ["xml", xml],
        ["html", html],
        ["json", json],
      ] as const) {
        expect([...set], `${path} is missing from the ${name} sitemap`).toContain(path);
      }
    }
    for (const { path, reason } of corpus.restricted) {
      for (const [name, set] of [
        ["xml", xml],
        ["html", html],
        ["json", json],
      ] as const) {
        expect([...set], `${path} (${reason}) leaked into the ${name} sitemap`).not.toContain(path);
      }
    }
  });

  it("🔴 S2 AC3 — the entitlement hook exists AND excludes, by both mechanisms", async () => {
    // AC 3 was written while M48 had not landed and asks only that the hook
    // exist. It has landed, and the hook is filled from two independent
    // declarations — an entry's `requires_entitlement` and the older per-entry
    // role restriction. Both are asserted, because they are two code paths into
    // one field and only one of them existed when the rule was written.
    const type = await prisma.contentType.create({
      data: { key: `page-${uid()}`, name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    const mk = (slug: string, extra: object) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: slug,
          slug,
          data: {},
          status: "PUBLISHED",
          publishedAt: new Date(),
          ...extra,
        } as Prisma.EntryUncheckedCreateInput,
      });
    await mk("plain", {});
    await mk("by-entitlement", { data: { requires_entitlement: "content.read" } });
    await mk("by-role", { visibleToRoleIds: ["a-role-id"] });

    const urls = new Set([...(await servedXmlUrls())].map(toPath));
    expect([...urls], "the control must be present or the two absences prove nothing").toContain(
      "/plain",
    );
    expect([...urls]).not.toContain("/by-entitlement");
    expect([...urls]).not.toContain("/by-role");
  });

  it("🔴 S3 AC7 — a locale with no sister emits no alternate; two sisters emit one each", async () => {
    // A broken alternate is worse than an absent one, because a crawler follows
    // it. Both halves in one test: an entry with no sister must carry NO
    // `xhtml:link`, and a real pair must carry one in each direction.
    const type = await prisma.contentType.create({
      data: { key: `page-${uid()}`, name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    const lonely = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Alone",
        slug: "alone",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
    const en = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "About",
        slug: "about-us",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "درباره ما",
        slug: "darbare-ma",
        locale: "fa",
        translationGroupId: en.translationGroupId,
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
    void lonely;

    const index = await get("/seo/sitemap.xml");
    const bodies = new Map<string, string>();
    for (const address of shardAddresses(index.body)) {
      const path = toPath(address);
      bodies.set(path, (await get(path)).body);
    }
    const all = [...bodies.values()].join("\n");

    expect(all).toContain('hreflang="fa" href="http://localhost:3000/darbare-ma"');
    expect(all).toContain('hreflang="en" href="http://localhost:3000/about-us"');

    // The lonely entry's own <url> block carries no alternate at all.
    const block = all.match(/<url>(?:(?!<\/url>)[\s\S])*\/alone<\/loc>[\s\S]*?<\/url>/);
    expect(block, "the lonely entry must be in the sitemap for this to mean anything").toBeTruthy();
    expect(block![0]).not.toContain("xhtml:link");
  });

  it("🔴 S4 — two sisters sharing ONE slug lose a page and gain a self-referential alternate", async () => {
    // 🔴 ASSERTED AS IT BEHAVES — #948.
    //
    // The slug is unique per (type, locale), so two locales may share one, and
    // `canonicalPathOf` has no locale component — both become `/nike-air`. The
    // assembled set is de-duplicated by PATH before it is split by locale, so
    // one of the two pages vanishes; and the alternate rule tests that the
    // sister's LOCALE differs, never that its PATH does, so the survivor
    // declares itself its own translation.
    //
    // When #948 is fixed, both expectations below invert: two URLs, and no
    // alternate whose href equals its own loc.
    const type = await prisma.contentType.create({
      data: { key: `page-${uid()}`, name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    const en = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Nike Air",
        slug: "nike-air",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "نایک ایر",
        slug: "nike-air",
        locale: "fa",
        translationGroupId: en.translationGroupId,
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });

    const urls = [...(await servedXmlUrls())].map(toPath);
    expect(
      urls.filter((u) => u === "/nike-air"),
      "one of the two published pages is absent from the sitemap entirely",
    ).toHaveLength(1);

    const index = await get("/seo/sitemap.xml");
    const all = (
      await Promise.all(shardAddresses(index.body).map(async (a) => (await get(toPath(a))).body))
    ).join("\n");
    expect(all, "the surviving URL declares its own address as its other language").toContain(
      'href="http://localhost:3000/nike-air"/>',
    );
  });

  it("S5 — the data endpoint is JSON, shared-cacheable and tokenless", async () => {
    await seedCorpus();
    const res = await get("/seo/sitemap");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.headers["set-cookie"]).toBeUndefined();
    const body = res.json() as {
      urls: { loc: string; lastmod: string | null }[];
      total: number;
      page: number;
      pageSize: number;
    };
    for (const url of body.urls) {
      expect(Object.keys(url).sort()).toEqual(["lastmod", "loc"]);
      expect(url.loc).toMatch(/^https?:\/\//);
    }
    // Paged at the protocol's own cap since #1139, and every page says how
    // many there are: a storefront rendering its sitemap.xml from this has to
    // know whether it has the whole set.
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(50_000);
    expect(body.total).toBe(body.urls.length);
    expectNoPii(body);
  });
});

describe("GET /seo/robots — what the site tells a crawler to skip", () => {
  it("S1 happy — the default rules and an absolute sitemap address", async () => {
    const res = await get("/seo/robots");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    const body = res.json() as {
      rules: { userAgent: string; allow: string[]; disallow: string[] }[];
      sitemapUrl: string;
    };
    expect(body.rules[0]!.userAgent).toBe("*");
    expect(body.rules[0]!.disallow).toContain("/admin");
    expect(body.sitemapUrl).toMatch(/^https?:\/\/.+\.xml$/);
  });

  it("🔴 S2 happy — it reflects the CURRENT settings rather than a build-time constant", async () => {
    // A second, genuinely different configuration. The failure this guards
    // against is a list frozen at boot: an operator changes the setting, the
    // endpoint keeps answering with the defaults, and nothing says so.
    const before = (await get("/seo/robots")).json().rules[0]!.disallow as string[];
    expect(before).toContain("/checkout");

    await prisma.setting.upsert({
      where: { key: "robots_disallow" },
      update: { value: "/private-area\n/staging" },
      create: {
        key: "robots_disallow",
        label: "Robots disallow",
        group: "seo",
        type: "TEXT",
        value: "/private-area\n/staging",
      },
    });

    const after = (await get("/seo/robots")).json().rules[0]!.disallow as string[];
    expect(after.sort()).toEqual(["/private-area", "/staging"]);
    expect(after, "the defaults must not survive an explicit setting").not.toContain("/checkout");
  });

  it("🔴 S3 — a path robots disallows is absent from the sitemap", async () => {
    // The site contradicting itself, and the sitemap is the half a crawler
    // believes. One setting, two surfaces, and the exclusion predicate is what
    // keeps them in step.
    const corpus = await seedCorpus();
    const disallowed = (await get("/seo/robots")).json().rules[0]!.disallow as string[];
    expect(disallowed).toContain("/admin-area");

    const urls = [...(await servedXmlUrls())].map(toPath);
    expect(urls).toContain("/open-page");
    expect(urls, "the sitemap lists a path robots tells crawlers not to visit").not.toContain(
      "/admin-area",
    );
    void corpus;
  });

  it("S4 — tokenless, and it carries no credential material", async () => {
    const res = await get("/seo/robots");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expectNoPii(res.json());
  });
});

describe("GET /seo/site — the site's structured data", () => {
  it("S1 happy — an Organization and a WebSite, from settings", async () => {
    const res = await get("/seo/site");
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    const types = (res.json().jsonLd as { "@type": string }[]).map((n) => n["@type"]);
    expect(types).toEqual(["Organization", "WebSite"]);
  });

  it("S2 — every node declares its context and an absolute url", async () => {
    const nodes = (await get("/seo/site")).json().jsonLd as Record<string, string>[];
    for (const node of nodes) {
      expect(node["@context"]).toBe("https://schema.org");
      expect(node.url).toMatch(/^https?:\/\//);
    }
  });

  it("S3 pii — public structured data carries nothing operator-only", async () => {
    expectNoPii((await get("/seo/site")).json());
    expect((await get("/seo/site")).headers["set-cookie"]).toBeUndefined();
  });
});

describe("GET /seo/canonical — one address for one page", () => {
  it("S1 happy — a path and an entry address answer the same canonical", async () => {
    const corpus = await seedCorpus();
    const byPath = await get("/seo/canonical?path=/open-page");
    expect(byPath.statusCode).toBe(200);
    expect(byPath.json()).toMatchObject({
      requestedPath: "/open-page",
      redirected: false,
      canonical: { locale: "en", path: "/open-page" },
    });

    const bySlug = await get(`/seo/canonical?typeKey=${corpus.typeKey}&slug=open-page`);
    expect(bySlug.statusCode).toBe(200);
    expect(
      bySlug.json().canonical,
      "two ways of naming one page must not produce two canonicals",
    ).toEqual(byPath.json().canonical);
  });

  it("🔴 S2 — a restricted entry answers exactly as a path that does not exist", async () => {
    // The disclosure question. A 403 here would confirm the page is there, and
    // the whole point of the gate is that a reader without the entitlement
    // cannot tell the difference.
    await seedCorpus();
    const restricted = await get("/seo/canonical?path=/members-only");
    const nothing = await get("/seo/canonical?path=/no-such-page-at-all");
    expectError(restricted, 404, "NOT_FOUND");
    expectError(nothing, 404, "NOT_FOUND");
    expect(restricted.json()).toEqual(nothing.json());

    const draft = await get("/seo/canonical?path=/not-published-yet");
    expectError(draft, 404, "NOT_FOUND");
    expect(draft.json()).toEqual(nothing.json());
  });

  it("S3 validation — a question that names nothing, or two things, is refused", async () => {
    await seedCorpus();
    expectError(await get("/seo/canonical"), 422, "VALIDATION_FAILED");
    expectValidationError(await get("/seo/canonical?path=/open-page&nope=1"), "nope");
    expectValidationError(await get("/seo/canonical?path=/open-page&locale=e"), "locale");
  });

  it("🔴 S4 — unlike its neighbours, this answer is never shared-cached", async () => {
    // Its neighbours are `public, max-age=3600`. This one depends on WHO is
    // asking — a restricted entry is a 404 for one reader and an answer for
    // another, and the alternates list only the locales that reader may see. A
    // shared cache in front of it would serve one member's answer to everybody.
    //
    // Note the guest response is `no-store` TOO, not merely the authenticated
    // one. That is what makes the absence of `Vary: Cookie` harmless here and
    // not on the content router (#928): a response that is never stored cannot
    // be matched against the wrong caller.
    await seedCorpus();
    const guest = await get("/seo/canonical?path=/open-page");
    const member = await get("/seo/canonical?path=/open-page", {
      cookie: (await asUser(app)).cookie,
    });
    expect(guest.headers["cache-control"]).toBe("private, no-store");
    expect(member.headers["cache-control"]).toBe("private, no-store");
  });

  it("S5 pii — the answer carries no credential material for either caller", async () => {
    await seedCorpus();
    const admin = await asAdmin(app);
    expectNoPii((await get("/seo/canonical?path=/open-page")).json());
    expectNoPii((await get("/seo/canonical?path=/open-page", { cookie: admin.cookie })).json());
  });
});
