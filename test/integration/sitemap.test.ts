import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const shards = await import("../../src/services/seo/sitemap/shards.js");
const assemble = await import("../../src/services/seo/sitemap/assemble.js");
const registry = await import("../../src/services/seo/sitemap/registry.js");
const { defineSitemapContributor } = await import("../../src/services/seo/sitemap/define.js");
const { sitemapExclusion } = await import("../../src/services/seo/sitemap/exclusion.js");
const { ROBOTS_DISALLOW_KEY } = await import("../../src/services/seo/sitemap.service.js");
const { hreflangFor } = await import("../../src/services/seo/sitemap/contributors.js");
const { STOREFRONT_URL_KEY } = await import("../../src/services/settings/storefront-url.js");
const { updateSettingForAdmin } = await import("../../src/services/settings/settings.service.js");
const { DEFAULT_SETTINGS_CAPABILITY } =
  await import("../../src/services/settings/setting-groups.js");

/**
 * The sitemap (M47 T47.4a–c).
 *
 * Two assertions carry this file. The SECURITY one is that a restricted URL is
 * absent from BOTH formats, driven through one corpus — a sitemap listing a
 * members-only page discloses it permanently, to everyone, in a document we do
 * not control the caching of. The DESIGN one is the set comparison: the XML and
 * the HTML must contain the same URLs, and comparing the sets is what makes
 * "they can never disagree" a fact rather than a claim.
 */

describe("the sitemap", () => {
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

  const makeEntry = (
    slug: string,
    over: { status?: "PUBLISHED" | "DRAFT"; locale?: string; seo?: unknown; group?: string } = {},
  ) =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        locale: over.locale ?? "en",
        status: over.status ?? "PUBLISHED",
        data: {},
        ...(over.seo ? { seo: over.seo as never } : {}),
        ...((over.status ?? "PUBLISHED") === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      },
    });

  const get = (path: string) => app.inject({ method: "GET", url: path });

  /** How many stored documents a request reads. The budget is ONE. */
  const countShardReads = async (run: () => Promise<unknown>): Promise<number> => {
    const spy = vi.spyOn(prisma.sitemapShard, "findUnique");
    try {
      await run();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  };

  // ---------------------------------------------------------------------------
  // T47.4a — the registry, and its boot guards.
  // ---------------------------------------------------------------------------

  it("lists a registered contributor's URLs with no change to the generator (AC1)", async () => {
    await makeEntry("hello-world");
    const assembled = await assemble.assembleSitemapUrls();
    expect(assembled.urls.map((u) => u.path)).toContain("/hello-world");
    // The static-routes contributor is in the same registry and needed no
    // special case anywhere.
    expect(assembled.urls.map((u) => u.path)).toContain("/");
  });

  it("refuses a duplicate contributor key or one with no source (AC2)", () => {
    const one = defineSitemapContributor({
      key: "test.one",
      label: "One",
      group: "Test",
      urls: () => Promise.resolve([]),
    });
    // A duplicate would silently make one of the two unreachable, and WHICH one
    // depends on import order.
    expect(() => registry.buildSitemapRegistryForTests([one, one])).toThrow(/Duplicate/);

    expect(() =>
      defineSitemapContributor({
        key: "test.two",
        label: "Two",
        group: "Test",
        urls: undefined as never,
      }),
    ).toThrow(/no source of URLs/);
    expect(() =>
      defineSitemapContributor({
        key: "NotDotted",
        label: "Bad",
        group: "Test",
        urls: () => Promise.resolve([]),
      }),
    ).toThrow(/dotted snake_case/);
    expect(() =>
      defineSitemapContributor({
        key: "test.three",
        label: "Three",
        group: "  ",
        urls: () => Promise.resolve([]),
      }),
    ).toThrow(/needs a group/);
  });

  it("detects a routable type whose published entries nothing covers (AC3)", async () => {
    await makeEntry("covered-piece");
    const assembled = await assemble.assembleSitemapUrls();
    const paths = new Set(assembled.urls.map((u) => u.path));

    // Everything is covered today, because routability is DATA and the entries
    // contributor follows it.
    expect(await registry.routableTypesWithoutContributor(paths)).toEqual([]);

    // Now simulate the silence the guard exists for: the assembled set no
    // longer contains this type's page. Nothing errors, nothing 500s — which is
    // exactly why a guard rather than a hope.
    const withoutIt = new Set([...paths].filter((p) => p !== "/covered-piece"));
    expect(await registry.routableTypesWithoutContributor(withoutIt)).toEqual(["article"]);
  });

  it("does not report a routable type that has nothing published yet (AC3)", async () => {
    // A type with no published entries is not a gap; reporting it would train
    // an operator to ignore this.
    const assembled = await assemble.assembleSitemapUrls();
    const paths = new Set(assembled.urls.map((u) => u.path));
    expect(await registry.routableTypesWithoutContributor(paths)).toEqual([]);
  });

  it("takes lastmod, changefreq and priority from the contributor (AC4)", async () => {
    await makeEntry("tuned", { seo: { changeFrequency: "daily", priority: 0.9 } });
    const assembled = await assemble.assembleSitemapUrls();
    const url = assembled.urls.find((u) => u.path === "/tuned")!;
    expect(url.changeFrequency).toBe("daily");
    expect(url.priority).toBe(0.9);
    expect(url.lastModified).toBeInstanceOf(Date);

    // …and the defaults where the entry says nothing, rather than a per-source
    // constant applied to everything.
    await makeEntry("untuned");
    const again = await assemble.assembleSitemapUrls();
    expect(again.urls.find((u) => u.path === "/untuned")!.changeFrequency).toBe("weekly");
  });

  // ---------------------------------------------------------------------------
  // D47.1 — materialised, and a miss builds ONE shard.
  // ---------------------------------------------------------------------------

  it("serves the sitemap from the materialised shard (AC6)", async () => {
    await makeEntry("stored-piece");
    await shards.regenerateSitemap("https://example.test");

    const stored = await prisma.sitemapShard.findMany({ where: { format: "xml" } });
    expect(stored.length).toBeGreaterThan(0);
    // Every shard together: URLs are split by locale, so asserting against
    // whichever one came back first would be asserting against an accident.
    expect(stored.map((sh) => sh.body).join("")).toContain("/stored-piece");

    const res = await get("/seo/sitemap.xml");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("xml");
  });

  it("builds the whole site once on a cold instance, so its index agrees with its parts (AC7, F-418)", async () => {
    await makeEntry("cold-piece");
    expect(await prisma.sitemapShard.count()).toBe(0);

    // A cold instance answers CORRECTLY rather than 404ing until a job has run.
    const shard = await shards.getSitemapShard("xml", "en", 0, "https://example.test");
    expect(shard).not.toBeNull();
    expect(shard!.body).toContain("/cold-piece");

    // And it stored the whole site (F-418). Storing only the asked part left an
    // index naming one locale next to a store that held one — a crawler told
    // the site had a single part, until the next write. An EMPTY store is the
    // only case that builds more than the one part: a warm store still answers
    // a miss with a miss.
    const stored = await prisma.sitemapShard.findMany();
    expect(stored.length).toBeGreaterThan(1);
    expect(stored.some((row) => row.format === "xml" && row.shardIndex === 0)).toBe(true);
  });

  it("404s a shard index that does not exist rather than inventing one", async () => {
    await makeEntry("a-piece");
    expect(await shards.getSitemapShard("xml", "en", 99, "https://example.test")).toBeNull();
    expect((await get("/seo/sitemap-en-99.xml")).statusCode).toBe(404);
  });

  it("regenerates ONCE for a hundred changes inside the window (AC8)", async () => {
    // Counted by counting REBUILDS, not by timing anything: a timing assertion
    // is a flake waiting for a slow machine.
    expect(shards.sitemapRebuildCount()).toBe(0);
    for (let i = 0; i < 100; i += 1) shards.requestSitemapRegeneration();

    // A hundred requests, one rebuild. Regenerating per change would spend the
    // site's capacity rebuilding the same document a hundred times.
    await shards.flushSitemapRegeneration();
    expect(shards.sitemapRebuildCount()).toBe(1);
  });

  it("asks for a regeneration when content is actually written (AC8)", async () => {
    // The wiring, separately from the debounce arithmetic: a debounce nothing
    // calls is a debounce that debounces nothing.
    const { createEntry, updateEntry } =
      await import("../../src/repositories/content/entry.repository.js");
    shards.resetSitemapRebuildStateForTests();

    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId,
      title: "Written",
      slug: "written-piece",
      urlEncode: "written-piece",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });
    await updateEntry(entry.id, { title: "Written again" });

    // Two writes, one PENDING rebuild — and it is pending because the writes
    // asked, not because the test did. Counting after a flush cannot say that:
    // `flushSitemapRegeneration()` rebuilds whether or not anything asked, so
    // the count below is 1 even for a write that asks for nothing (#1146).
    expect(shards.sitemapRegenerationPending()).toBe(true);
    await shards.flushSitemapRegeneration();
    expect(shards.sitemapRebuildCount()).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // T47.4b — splitting, locales, and the exclusion that matters most.
  // ---------------------------------------------------------------------------

  it("splits at the per-file limit and the index references every shard (AC1, AC7)", async () => {
    // 50,000 real entries is not a test; the splitting arithmetic is, and it is
    // the thing that can be wrong.
    const urls = Array.from({ length: 120_001 }, (_, i) => ({ path: `/p-${i}` }));
    const split = assemble.shardUrls(urls, assemble.MAX_URLS_PER_SHARD);
    expect(split).toHaveLength(3);
    expect(split[0]).toHaveLength(50_000);
    expect(split[1]).toHaveLength(50_000);
    expect(split[2]).toHaveLength(20_001);
    // No URL is lost or duplicated at a boundary.
    expect(split.flat()).toHaveLength(120_001);
    expect(new Set(split.flat().map((u) => u.path)).size).toBe(120_001);
  });

  it("gives every shard its own servable URL, listed in the index (AC7)", async () => {
    await makeEntry("indexed-piece");
    await shards.regenerateSitemap("https://example.test");

    const index = await shards.getSitemapIndex("https://example.test");
    expect(index).toContain("<sitemapindex");
    expect(index).toContain(shards.shardPath("en", 0));

    // Every shard the index names is one the server actually serves. An index
    // promising a file that 404s is worse than no index.
    const res = await get("/seo/sitemap-en-0.xml");
    expect(res.statusCode).toBe(200);
  });

  it("carries alternate-language links, in both directions (AC2)", async () => {
    const en = await makeEntry("about-us", { locale: "en" });
    await prisma.entry.create({
      data: {
        contentTypeId,
        title: "درباره ما",
        slug: "darbare-ma",
        locale: "fa",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
        translationGroupId: en.translationGroupId,
      },
    });

    const assembled = await assemble.assembleSitemapUrls();
    const english = assembled.urls.find((u) => u.path === "/about-us")!;
    const persian = assembled.urls.find((u) => u.path === "/darbare-ma")!;
    // 🔴 SELF is in the set, and it was not (#948). Google's rule is that every
    // page in an hreflang set lists all versions INCLUDING ITSELF and that the
    // set is reciprocal; a set whose members name only the others is "no return
    // tags", the documented failure mode a crawler discards. So the two sets are
    // now IDENTICAL rather than mirror images, which is the property to assert.
    const expected = { en: "/about-us", fa: "/darbare-ma", "x-default": "/about-us" };
    expect(english.alternates).toEqual(expected);
    expect(persian.alternates).toEqual(expected);
  });

  it("🔴 AC3 — a group of THREE is reciprocal, which a pairwise implementation is not", async () => {
    // Two locales cannot tell a correct implementation from one that pairs each
    // page with "the other one": both produce the right answer for a group of
    // two. Three is the smallest case that separates them.
    const en = await makeEntry("prices", { locale: "en" });
    for (const [locale, slug] of [
      ["fa", "gheymatha"],
      ["de", "preise"],
    ] as const) {
      await prisma.entry.create({
        data: {
          contentTypeId,
          title: slug,
          slug,
          locale,
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: {},
          translationGroupId: en.translationGroupId,
        },
      });
    }

    const assembled = await assemble.assembleSitemapUrls();
    const paths = ["/prices", "/gheymatha", "/preise"];
    const sets = paths.map((path) => assembled.urls.find((u) => u.path === path)!.alternates);
    const full = {
      en: "/prices",
      fa: "/gheymatha",
      de: "/preise",
      // §6.8 A: the default locale's sister is what a crawler serves a reader
      // whose language matches none of them.
      "x-default": "/prices",
    };
    for (const set of sets) expect(set).toEqual(full);
    // Reciprocity stated as the property rather than as three equalities: every
    // member names every member, from every side.
    for (const set of sets)
      expect(Object.keys(set!).sort()).toEqual(["de", "en", "fa", "x-default"]);
  });

  it("🔴 AC1/AC2 — sisters sharing a slug are ONE url with x-default, not two self-pointing ones", async () => {
    // `createTranslation` defaults a sister's slug to its source's, so this is
    // what every machine-translated sister gets. The path carries no locale and
    // the public read negotiates the language, so the two sisters are one URL:
    // listing it twice is a duplicate `<loc>` the protocol forbids, and
    // annotating one URL as both `en` and `fa` is the self-pointing set this
    // issue is about. The standard's answer for a negotiated URL is `x-default`
    // alone (#948).
    const en = await makeEntry("shared", { locale: "en" });
    await prisma.entry.create({
      data: {
        contentTypeId,
        title: "مشترک",
        slug: "shared",
        locale: "fa",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
        translationGroupId: en.translationGroupId,
      },
    });

    const assembled = await assemble.assembleSitemapUrls();
    const listed = assembled.urls.filter((u) => u.path === "/shared");
    expect(listed).toHaveLength(1);
    expect(listed[0]!.alternates).toEqual({ "x-default": "/shared" });
    // No per-language tag claims one URL is two languages.
    expect(Object.keys(listed[0]!.alternates!)).not.toContain("en");
    expect(Object.keys(listed[0]!.alternates!)).not.toContain("fa");
    // And it shards under the DEFAULT locale rather than under whichever sister
    // the query happened to return first — which is what made the old behaviour
    // depend on row order.
    expect(listed[0]!.locale).toBe("en");
  });

  it("🔴 AC2/AC3 #950 — everything the site ADVERTISES is fetched, and answers 200", async () => {
    // The assertion that would not have caught #950 is
    // `expect(sitemapUrl).toMatch(/^https?:\/\/.+\.xml$/)` — true of the broken
    // value and of the right one. A path is a contract between a producer and a
    // consumer that never share a file, so nothing typechecks it: the only test
    // worth having FOLLOWS the advertisement instead of describing it.
    await makeEntry("advertised");
    await shards.regenerateSitemap("https://example.test");

    // The origin is the STOREFRONT's and the documents are served by this API,
    // which is the one thing this test cannot prove — so it proves the half this
    // app owns, the PATH, and says so rather than pretending otherwise.
    const pathOf = (url: string) => new URL(url).pathname;

    const robots = (await get("/seo/robots")).json() as { sitemapUrl: string };
    const index = await get(pathOf(robots.sitemapUrl));
    expect(index.statusCode, `robots advertises ${robots.sitemapUrl}`).toBe(200);

    const locs = [...index.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    expect(locs.length).toBeGreaterThan(0);
    for (const loc of locs) {
      const shard = await get(pathOf(loc));
      expect(shard.statusCode, `the index advertises ${loc}`).toBe(200);
      expect(shard.body).toContain("<urlset");
    }
  });

  it("🔴 #861 AC4 — lastmod follows the EDIT, so a repaired publish date does not freeze the page", async () => {
    // `publishedAt` stopped moving on a re-publish (#861). That is only safe
    // because the sitemap's `lastmod` was never reading it: an editor fixing a
    // typo must still tell a crawler the page changed. Two columns, two
    // questions — and this is the assertion that says the repair did not take
    // the second one with it.
    const entry = await makeEntry("edited");
    const assembled = await assemble.assembleSitemapUrls();
    const before = assembled.urls.find((u) => u.path === "/edited")!.lastModified;

    await new Promise((resolve) => setTimeout(resolve, 25));
    await prisma.entry.update({ where: { id: entry.id }, data: { title: "edited again" } });

    const after = (await assemble.assembleSitemapUrls()).urls.find(
      (u) => u.path === "/edited",
    )!.lastModified;
    expect(after!.getTime()).toBeGreaterThan(before!.getTime());
  });

  it("🔴 AC4 — the ORIGINAL dedup still collapses a genuine duplicate in one locale", async () => {
    // The defect this task repairs is next to a rule that is right, and the
    // repair must not take it with it: two sources legitimately reaching the
    // same page must still be listed once, or a crawler sees a sitemap that
    // contradicts itself. Here the two sources are two content types whose
    // entries claim the same slug — the unique index is per (type, locale, slug),
    // so this is data the system permits and they are NOT locale sisters.
    const other = await prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    await makeEntry("overlap");
    await prisma.entry.create({
      data: {
        contentTypeId: other.id,
        title: "overlap",
        slug: "overlap",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

    const assembled = await assemble.assembleSitemapUrls();
    expect(assembled.urls.filter((u) => u.path === "/overlap")).toHaveLength(1);
  });

  it("a sister that is not published is not in anybody's hreflang set", async () => {
    // The set names URLs a crawler can fetch. A draft sister is not one, and
    // naming it is the broken alternate link this file already refuses to guess.
    const en = await makeEntry("launch", { locale: "en" });
    await prisma.entry.create({
      data: {
        contentTypeId,
        title: "پرتاب",
        slug: "partab",
        locale: "fa",
        status: "DRAFT",
        data: {},
        translationGroupId: en.translationGroupId,
      },
    });

    const assembled = await assemble.assembleSitemapUrls();
    expect(assembled.urls.map((u) => u.path)).not.toContain("/partab");
    // One published member: no relationship, so no set.
    expect(assembled.urls.find((u) => u.path === "/launch")!.alternates).toBeUndefined();
  });

  it("emits no alternate for a locale with no sister (AC6)", async () => {
    await makeEntry("lonely-page", { locale: "en" });
    const assembled = await assemble.assembleSitemapUrls();
    const url = assembled.urls.find((u) => u.path === "/lonely-page")!;
    // A broken alternate link is worse than an absent one, because a crawler
    // follows it.
    expect(url.alternates).toBeUndefined();

    await shards.regenerateSitemap("https://example.test");
    const shard = await prisma.sitemapShard.findFirst({ where: { format: "xml", locale: "en" } });
    expect(shard!.body).not.toContain("hreflang");
  });

  // ---------------------------------------------------------------------------
  // AC3 / AC8 — the SECURITY assertion. One corpus, both formats, per reason.
  // ---------------------------------------------------------------------------

  it("keeps an excluded URL out of BOTH formats, per reason (AC3, AC8)", async () => {
    await makeEntry("public-piece");
    await makeEntry("draft-piece", { status: "DRAFT" });
    await prisma.setting.create({
      data: {
        key: ROBOTS_DISALLOW_KEY,
        group: "seo",
        label: "Robots disallow",
        type: "TEXTAREA",
        value: "/private-area",
      },
    });
    await makeEntry("private-area");

    await shards.regenerateSitemap("https://example.test");
    // ALL the XML shards, concatenated: "absent from the XML" has to mean
    // absent from every one of them, or the assertion is satisfied by looking
    // at the wrong shard.
    const xml = (await prisma.sitemapShard.findMany({ where: { format: "xml" } }))
      .map((sh) => sh.body)
      .join("");
    const html = (await prisma.sitemapShard.findFirst({ where: { format: "html" } }))!.body;

    // ONE corpus, driven through BOTH formats. A sitemap naming a restricted
    // URL discloses it — permanently, to everyone.
    for (const [reason, path] of [
      ["unpublished", "/draft-piece"],
      ["robots_disallow", "/private-area"],
    ] as const) {
      expect(xml, `${reason} must be absent from the XML`).not.toContain(path);
      expect(html, `${reason} must be absent from the HTML`).not.toContain(path);
    }
    // …and the public one IS in both, or the test would pass by excluding
    // everything.
    expect(xml).toContain("/public-piece");
    expect(html).toContain("/public-piece");
  });

  it("has an entitlement hook that exists and excludes, ready for M48 (AC3)", async () => {
    // M48 T48.2 has not landed. The hook EXISTS and returns nothing rather than
    // being absent: an absent hook is one M48 has to remember to add, and
    // forgetting it is the disclosure this whole rule is about.
    expect(sitemapExclusion({ path: "/members", published: true }).excluded).toBe(false);
    const restricted = sitemapExclusion({
      path: "/members",
      published: true,
      entitlementRestricted: true,
    });
    expect(restricted.excluded).toBe(true);
    expect(restricted.reason).toBe("entitlement");
    // `undefined` means "nothing has an opinion", NOT "it is public".
    expect(
      sitemapExclusion({ path: "/members", published: true, entitlementRestricted: undefined })
        .excluded,
    ).toBe(false);
  });

  it("names which rule excluded a URL, so an operator can be told", async () => {
    expect(sitemapExclusion({ path: "/x", published: false }).reason).toBe("unpublished");
    expect(sitemapExclusion({ path: "/x", published: true, noindex: true }).reason).toBe("noindex");
    expect(sitemapExclusion({ path: "https://evil.example/x", published: true }).reason).toBe(
      "not_a_path",
    );
    expect(sitemapExclusion({ path: "/admin/things", published: true }, ["/admin"]).reason).toBe(
      "robots_disallow",
    );
  });

  // ---------------------------------------------------------------------------
  // T47.4c AC1 — the set comparison. One cheap test that guarantees the
  // milestone's own claim.
  // ---------------------------------------------------------------------------

  it("puts the SAME URL set in both formats, compared as sets (AC1)", async () => {
    for (let i = 0; i < 25; i += 1) await makeEntry(`piece-${i}`);
    await makeEntry("hidden", { status: "DRAFT" });

    const { xml, html } = await shards.sitemapUrlSets();
    // Not "both contain the public one" — the SETS are equal. That is what
    // makes "they can never disagree" true rather than a claim.
    expect([...xml].sort()).toEqual([...html].sort());
    expect(xml.has("/hidden")).toBe(false);
    expect(xml.size).toBeGreaterThan(25);
  });

  it("serves the HTML sitemap, grouped, from the same store (AC3)", async () => {
    await makeEntry("readable-piece");
    await shards.regenerateSitemap("https://example.test");

    const res = await get("/seo/sitemap.html");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("/readable-piece");
    // Grouped, because an ungrouped list of every URL is a wall nobody reads.
    expect(res.body).toContain("<h2>");
  });

  it("keeps the storefront's data endpoint on the same source (D47.4)", async () => {
    // `/seo/sitemap` has a client and its contract is unchanged. What changed is
    // that it now goes through the same assembly, so three formats cannot
    // disagree about what the site publishes.
    await makeEntry("shared-source");
    await makeEntry("also-hidden", { status: "DRAFT" });

    const res = await get("/seo/sitemap");
    expect(res.statusCode).toBe(200);
    const locs: string[] = res.json().urls.map((u: { loc: string }) => u.loc);
    expect(locs.some((loc) => loc.endsWith("/shared-source"))).toBe(true);
    expect(locs.some((loc) => loc.endsWith("/also-hidden"))).toBe(false);
    // The static route reaches it too — it did not before, because the endpoint
    // knew only one source.
    expect(locs.some((loc) => loc.endsWith("/"))).toBe(true);
  });

  it("🔴 rebuilds on the instance's OWN address, never a relative one (#1146)", async () => {
    await makeEntry("addressed-piece");

    // The production path, exactly: a content write asks for a regeneration and
    // passes no address, because nothing in a content write knows one. Every
    // other test in this file passes `https://example.test` by hand, which is
    // why this went unseen — the shards a real instance stores after its first
    // edit had `<loc>/addressed-piece</loc>`.
    await shards.flushSitemapRegeneration();

    const shard = await get("/seo/sitemap-en-0.xml");
    const locs = [...shard.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    expect(locs.length).toBeGreaterThan(0);
    // "This URL must begin with the protocol" — sitemaps.org. A crawler reading
    // a relative one gets nothing it can fetch, and records the failure against
    // the site.
    for (const loc of locs) expect(loc).toMatch(/^https?:\/\//);

    const human = await get("/seo/sitemap.html");
    expect(human.body).toContain('href="http');
    // The index is built at read time and was always absolute; asserted here so
    // the three documents are known to agree on the address.
    expect((await get("/seo/sitemap.xml")).body).toContain("<loc>http");
  });

  it("🔴 asks for a rebuild when the instance's address itself changes (#1146)", async () => {
    await makeEntry("moved-piece");
    await shards.flushSitemapRegeneration();
    expect(shards.sitemapRegenerationPending()).toBe(false);

    // The address is baked into every stored document, so changing it makes all
    // three wrong — and nothing else would rebuild them until the next content
    // write, which may be months away on a finished site.
    await prisma.setting.create({
      data: {
        key: STOREFRONT_URL_KEY,
        group: "seo",
        label: "Public storefront address",
        type: "URL",
        value: "http://localhost:3000",
      },
    });
    await updateSettingForAdmin(
      STOREFRONT_URL_KEY,
      { value: "https://moved.example" },
      new Set([DEFAULT_SETTINGS_CAPABILITY]),
    );
    expect(shards.sitemapRegenerationPending()).toBe(true);

    await shards.flushSitemapRegeneration();
    expect((await get("/seo/sitemap-en-0.xml")).body).toContain(
      "<loc>https://moved.example/moved-piece</loc>",
    );
  });

  // ---------------------------------------------------------------------------
  // #1139 — the JSON data endpoint, on the same store as the other two.
  // ---------------------------------------------------------------------------

  it("🔴 answers the JSON from the store, without walking the content tree (#1139)", async () => {
    for (let i = 0; i < 5; i += 1) await makeEntry(`read-${i}`);
    await shards.regenerateSitemap("https://example.test");

    const walks = assemble.sitemapAssemblyCount();
    const reads = vi.spyOn(prisma.sitemapShard, "findUnique");
    const entries = vi.spyOn(prisma.entry, "findMany");
    try {
      const res = await get("/seo/sitemap");
      expect(res.statusCode).toBe(200);
      expect(res.json().urls.length).toBeGreaterThan(5);
      // The budget, as a number: one indexed read, and no assembly at all. It
      // was one walk of every contributor per request — 594 ms p95, growing
      // with the site.
      expect(reads).toHaveBeenCalledTimes(1);
      expect(entries).not.toHaveBeenCalled();
      expect(assemble.sitemapAssemblyCount()).toBe(walks);
    } finally {
      reads.mockRestore();
      entries.mockRestore();
    }
  });

  it("🔴 costs the same on a site ten times the size (#1139)", async () => {
    // The shape of the defect was that the cost FOLLOWED the content. Counting
    // the reads at two sizes is what tells a stored read from a walk; a
    // duration cannot, on a machine this small.
    await makeEntry("small-one");
    await shards.regenerateSitemap("https://example.test");
    const small = await countShardReads(() => get("/seo/sitemap"));

    for (let i = 0; i < 30; i += 1) await makeEntry(`bigger-${i}`);
    await shards.regenerateSitemap("https://example.test");
    const large = await countShardReads(() => get("/seo/sitemap"));

    expect(large).toBe(small);
    expect((await get("/seo/sitemap")).json().total).toBeGreaterThan(30);
  });

  it("🔴 a published entry reaches the JSON on the SAME regeneration as the XML (#1139)", async () => {
    await makeEntry("already-there");
    await shards.regenerateSitemap("https://example.test");

    const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
    await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId,
      title: "Fresh",
      slug: "fresh-piece",
      urlEncode: "fresh-piece",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });

    const paths = async () =>
      ((await get("/seo/sitemap")).json().urls as { loc: string }[]).map((u) =>
        u.loc.replace(/^https?:\/\/[^/]+/, ""),
      );
    // Stored, so it is as stale as the XML is and no staler — the write asked
    // for a regeneration, and nothing has run it yet.
    expect(await paths()).not.toContain("/fresh-piece");
    expect((await get("/seo/sitemap-en-0.xml")).body).not.toContain("/fresh-piece");

    await shards.flushSitemapRegeneration();

    expect(await paths()).toContain("/fresh-piece");
    expect((await get("/seo/sitemap-en-0.xml")).body).toContain("/fresh-piece");
  });

  it("🔴 refuses to walk the tree for a document nobody has (#1139)", async () => {
    await makeEntry("stored-piece");
    await shards.regenerateSitemap("https://example.test");

    const walks = assemble.sitemapAssemblyCount();
    // A crawler guessing shard numbers, and a client paging past the end. Each
    // used to assemble the whole site to discover the document is not there.
    expect((await get("/seo/sitemap-en-99.xml")).statusCode).toBe(404);
    const past = (await get("/seo/sitemap?page=9")).json();
    expect(past.urls).toEqual([]);
    expect(past.total).toBeGreaterThan(0);
    expect(assemble.sitemapAssemblyCount()).toBe(walks);
  });

  it("builds the JSON once on a cold instance, and serves it stored after that (#1139)", async () => {
    await makeEntry("cold-piece");
    // Nothing stored at all: the one case that may assemble, as the XML's miss
    // path does, so a cold instance answers correctly instead of emptily.
    const before = assemble.sitemapAssemblyCount();
    const first = await get("/seo/sitemap");
    expect(first.statusCode).toBe(200);
    expect(assemble.sitemapAssemblyCount()).toBe(before + 1);

    const second = await get("/seo/sitemap");
    expect(second.json()).toEqual(first.json());
    expect(assemble.sitemapAssemblyCount()).toBe(before + 1);
  });

  it("reports what each contributor produced and what was excluded", async () => {
    await makeEntry("counted-piece");
    await makeEntry("counted-draft", { status: "DRAFT" });
    const report = await shards.regenerateSitemap("https://example.test");

    expect(report.urls).toBeGreaterThan(0);
    expect(report.perContributor.map((c) => c.key)).toContain("content.entries");
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("survives one broken contributor rather than losing the whole sitemap", async () => {
    // The sitemap being absent is worse for the site than the sitemap being
    // incomplete, so a throwing contributor is dropped and reported.
    await makeEntry("still-here");
    const broken = defineSitemapContributor({
      key: "test.broken",
      label: "Broken",
      group: "Test",
      urls: () => Promise.reject(new Error("boom")),
    });
    expect(broken.key).toBe("test.broken");

    const assembled = await assemble.assembleSitemapUrls();
    expect(assembled.urls.map((u) => u.path)).toContain("/still-here");
  });
});

/**
 * The hreflang rule on its own, because the integration cases above cannot
 * separate two of its clauses from the data that happens to satisfy them.
 *
 * 🔴 This exists because a sabotage revealed the gap rather than the other way
 * round: deleting the line that adds SELF to the set left every assertion in
 * this file green, since the sister list the contributor builds already
 * contains the page itself. An assertion that cannot fail when a clause is
 * removed is not testing that clause (#948).
 */
describe("hreflangFor — the rule, separated from the data", () => {
  it("emits no set for a page with no sister", () => {
    expect(hreflangFor([{ locale: "en", path: "/a" }], "en", "/a", "en")).toEqual({
      alternates: {},
      ambiguous: false,
    });
  });

  it("names SELF even when the caller's list leaves it out", () => {
    // The contributor's list happens to include the page itself. A caller's
    // need not, and the set is still required to be self-referential — this is
    // the clause the integration tests were blind to.
    const { alternates } = hreflangFor(
      [
        { locale: "fa", path: "/fa" },
        { locale: "de", path: "/de" },
      ],
      "en",
      "/en",
      "en",
    );
    expect(alternates.en).toBe("/en");
    expect(alternates).toEqual({ en: "/en", fa: "/fa", de: "/de", "x-default": "/en" });
  });

  it("falls back to a STABLE x-default when no sister is in the default locale", () => {
    // Lexicographic, not "the first row the query returned": a sitemap that
    // changes because rows came back in a different order makes every shard
    // look modified to a crawler on every build.
    const sisters = [
      { locale: "fa", path: "/zed" },
      { locale: "de", path: "/alpha" },
    ];
    const forwards = hreflangFor(sisters, "fa", "/zed", "en").alternates["x-default"];
    const backwards = hreflangFor([...sisters].reverse(), "fa", "/zed", "en").alternates[
      "x-default"
    ];
    expect(forwards).toBe("/alpha");
    expect(backwards).toBe("/alpha");
  });

  it("refuses to annotate a group where ANY path serves two locales", () => {
    // Not only the path being annotated. A third page with a path of its own
    // would otherwise name one locale for a URL that answers to two, and the
    // reciprocity it is asserted under fails from the other side.
    const { alternates, ambiguous } = hreflangFor(
      [
        { locale: "en", path: "/shared" },
        { locale: "fa", path: "/shared" },
        { locale: "de", path: "/eigen" },
      ],
      "de",
      "/eigen",
      "en",
    );
    expect(ambiguous).toBe(true);
    expect(alternates).toEqual({ "x-default": "/shared" });
  });
});
