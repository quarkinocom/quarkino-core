import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");
const { slugUnder, addressText } = await import("../../src/services/seo/address-rules.js");

/**
 * #304: a changed path pattern leaves one redirect rule for the whole pattern.
 *
 * Every write goes through its own route and every old address is asked for over
 * HTTP, the way a visitor's saved link arrives: what is under test is that the
 * link still leads to the page, not that a row was written.
 */
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustRedirects();
  cookie = (await asAdmin(app)).cookie;
});

const send = async (method: "PATCH" | "DELETE" | "POST" | "GET", url: string, payload?: object) => {
  const res = await app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
};
/** Where an address leads: the path, or the status where it leads nowhere. */
const leadsTo = async (path: string) => {
  const res = await app.inject({ method: "GET", url: path });
  if (res.statusCode === 301) return res.headers.location;
  return res.statusCode;
};
const addressRules = () =>
  prisma.redirect.findMany({
    where: { matchKind: "address" },
    orderBy: { createdAt: "asc" },
    select: { id: true, sourcePath: true, target: true, provenance: true },
  });

async function type(key: string, config: object = {}) {
  return prisma.contentType.create({
    data: { key, name: key, kind: "COLLECTION", isRoutable: true, config },
  });
}
const entry = (contentTypeId: string, slug: string, over: object = {}) =>
  prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      urlEncode: slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
      ...over,
    },
  });
const setPattern = (id: string, pathPattern: string | null, over: object = {}) =>
  send("PATCH", `/admin/content-types/${id}`, { config: { pathPattern }, ...over });

async function vocabulary(key: string, slugs: string[], pathPattern: string | null = null) {
  const row = await prisma.taxonomy.create({ data: { key, name: key, pathPattern } });
  for (const slug of slugs) {
    const term = await prisma.term.create({
      data: { taxonomyId: row.id, name: slug, slug, path: slug },
    });
    await prisma.term.update({ where: { id: term.id }, data: { path: term.id } });
  }
  return row;
}

describe("a content type's pattern", () => {
  it("leaves one rule, and every old address answers 301 to its page's new one", async () => {
    const product = await type("product", { pathPattern: "/old/{slug}" });
    for (const slug of ["ring", "watch"]) await entry(product.id, slug);

    await setPattern(product.id, "/shop/{slug}");
    expect(await addressRules()).toEqual([
      expect.objectContaining({
        sourcePath: "/old/{type:product}",
        target: "/shop/{type:product}",
        provenance: "AUTOMATIC",
      }),
    ]);
    expect(await leadsTo("/old/ring")).toBe("/shop/ring");
    expect(await leadsTo("/Old/Watch/?utm_source=x")).toBe("/shop/watch");
    // A slug nobody ever had, and a deeper path, are the 404 they were.
    expect(await leadsTo("/old/nothing")).toBe(404);
    expect(await leadsTo("/old/ring/more")).toBe(404);
  });

  it("composing addresses from the tree leaves a rule, or none when asked; ending it leaves none", async () => {
    const tree = (composedUrls: boolean, over: object = {}) => ({
      config: { hierarchy: { enabled: true, maxDepth: 3, composedUrls } },
      ...over,
    });
    const page = await type("page");
    const parent = await entry(page.id, "about");
    const team = await entry(page.id, "team", { parentId: parent.id });
    await prisma.entry.update({
      where: { id: team.id },
      data: { path: `${parent.id}/${team.id}` },
    });

    await send("PATCH", `/admin/content-types/${page.id}`, tree(true));
    expect(await leadsTo("/team")).toBe("/about/team");
    await send("PATCH", `/admin/content-types/${page.id}`, tree(false));
    expect(await leadsTo("/about/team")).toBe(404);
    expect(await addressRules()).toEqual([]);

    await prisma.redirect.deleteMany({});
    await send(
      "PATCH",
      `/admin/content-types/${page.id}`,
      tree(true, { redirectOldAddresses: false }),
    );
    expect(await addressRules()).toEqual([]);
  });

  it("covers a type that leaves `/{slug}`, and catches no other address of the site", async () => {
    const product = await type("product");
    await entry(product.id, "ring");
    const page = await type("page");
    await entry(page.id, "about");
    // The same slug in both: the page still lives at `/contact`.
    await entry(page.id, "contact");
    await entry(product.id, "contact");

    await setPattern(product.id, "/shop/{slug}");
    expect(await leadsTo("/ring")).toBe("/shop/ring");
    expect(await leadsTo("/about")).toBe(404);
    expect(await leadsTo("/wp-login.php")).toBe(404);
    expect(await leadsTo("/contact")).toBe(404);
    const canonical = await app.inject({ method: "GET", url: "/seo/canonical?path=/contact" });
    expect(canonical.json()).toMatchObject({ redirected: false });
  });

  it("answers today's address in one step, however many patterns ago the link was made", async () => {
    const product = await type("product", { pathPattern: "/a/{slug}" });
    await entry(product.id, "ring");
    for (const step of ["/b/{slug}", "/c/{slug}", "/d/{slug}", "/e/{slug}", "/f/{slug}"]) {
      await setPattern(product.id, step);
    }
    for (const old of ["a", "b", "c", "d", "e"]) {
      expect(await leadsTo(`/${old}/ring`), old).toBe("/f/ring");
    }
    const rules = await addressRules();
    expect(rules).toHaveLength(5);
    expect(new Set(rules.map((rule) => rule.target))).toEqual(new Set(["/f/{type:product}"]));
  });

  it("changed back, the pattern in force has no rule and the other one leads to it", async () => {
    const product = await type("product", { pathPattern: "/a/{slug}" });
    await entry(product.id, "ring");
    await setPattern(product.id, "/b/{slug}");
    await setPattern(product.id, "/a/{slug}");
    expect((await addressRules()).map((rule) => rule.sourcePath)).toEqual(["/b/{type:product}"]);
    expect(await leadsTo("/b/ring")).toBe("/a/ring");
    expect(await leadsTo("/a/ring")).toBe(404);
  });

  it("a page renamed before and after the change is found through all three steps", async () => {
    const product = await type("product", { pathPattern: "/old/{slug}" });
    const ring = await entry(product.id, "ring");
    const rename = (slug: string) => send("PATCH", `/admin/entries/${ring.id}`, { slug });
    await rename("gold-ring");
    await setPattern(product.id, "/shop/{slug}");
    expect(await leadsTo("/old/ring")).toBe("/shop/gold-ring");
    await rename("gold-band");
    expect(await leadsTo("/old/ring")).toBe("/shop/gold-band");
    expect(await leadsTo("/old/gold-ring")).toBe("/shop/gold-band");
    expect(await leadsTo("/shop/gold-ring")).toBe("/shop/gold-band");
  });

  it("is off for whoever says so, and earlier rules still follow the type", async () => {
    const product = await type("product", { pathPattern: "/a/{slug}" });
    await entry(product.id, "ring");
    await setPattern(product.id, "/b/{slug}");
    await setPattern(product.id, "/c/{slug}", { redirectOldAddresses: false });
    expect(await leadsTo("/b/ring")).toBe(404);
    expect(await leadsTo("/a/ring")).toBe("/c/ring");
  });

  it("says nothing of a draft, and writes no rule for a type nobody published in", async () => {
    const product = await type("product", { pathPattern: "/a/{slug}" });
    await entry(product.id, "secret", { status: "DRAFT", publishedAt: null });
    await setPattern(product.id, "/b/{slug}");
    expect(await addressRules()).toEqual([]);
    await entry(product.id, "ring");
    await setPattern(product.id, "/c/{slug}");
    expect(await leadsTo("/b/ring")).toBe("/c/ring");
    expect(await leadsTo("/b/secret")).toBe(404);
  });

  it("a save that leaves the pattern alone, or a refused one, writes no rule", async () => {
    const product = await type("product", { pathPattern: "/a/{slug}" });
    await entry(product.id, "ring");
    await setPattern(product.id, "/a/{slug}");
    await send("PATCH", `/admin/content-types/${product.id}`, { name: "Things" });
    expect(await addressRules()).toEqual([]);
  });
});

describe("a vocabulary's pattern", () => {
  it("leaves one rule, and every old address answers 301 to its term's new one", async () => {
    const brand = await vocabulary("brand", ["acme", "globex"], "/brands/{slug}");
    await send("PATCH", `/admin/taxonomies/${brand.id}`, { pathPattern: "/makers/{slug}" });
    expect(await addressRules()).toHaveLength(1);
    expect(await leadsTo("/brands/acme")).toBe("/makers/acme");
    expect(await leadsTo("/brands/globex")).toBe("/makers/globex");
    expect(await leadsTo("/brands/nobody")).toBe(404);

    // Its own pattern taken away: the instance's, and both old ones lead there.
    await send("PATCH", `/admin/taxonomies/${brand.id}`, { pathPattern: null });
    expect(await leadsTo("/brands/acme")).toBe("/brand/acme");
    expect(await leadsTo("/makers/acme")).toBe("/brand/acme");
  });

  it("is off for whoever says so", async () => {
    const brand = await vocabulary("brand", ["acme"], "/brands/{slug}");
    await send("PATCH", `/admin/taxonomies/${brand.id}`, {
      pathPattern: "/makers/{slug}",
      redirectOldAddresses: false,
    });
    expect(await addressRules()).toEqual([]);
    expect(await leadsTo("/brands/acme")).toBe(404);
  });

  it("the instance's pattern moves every vocabulary without one of its own", async () => {
    await vocabulary("brand", ["acme"]);
    await vocabulary("colour", ["red"], "/colours/{slug}");
    await vocabulary("empty", []);
    await prisma.setting.create({
      data: {
        key: "term_path_pattern",
        group: "seo",
        label: "p",
        type: "TEXT",
        value: "/{key}/{slug}",
      },
    });
    await send("PATCH", "/admin/settings/term_path_pattern", { value: "/browse/{key}/{slug}" });
    expect((await addressRules()).map((rule) => rule.sourcePath)).toEqual([
      "/brand/{vocabulary:brand}",
    ]);
    expect(await leadsTo("/brand/acme")).toBe("/browse/brand/acme");
  });
});

describe("the rule is a redirect like any other", () => {
  const changed = async () => {
    const product = await type("product", { pathPattern: "/old/{slug}" });
    await entry(product.id, "ring");
    await setPattern(product.id, "/shop/{slug}");
    return (await addressRules())[0]!.id;
  };

  it("is listed by its kind with whose addresses it covers, paused, and deleted", async () => {
    const id = await changed();
    const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const list = await send("GET", "/admin/links/redirects?matchKind=address");
    expect(list.redirects).toEqual([
      expect.objectContaining({
        id,
        matchKind: "address",
        appliesTo: { kind: "type", key: "product", id: product.id, name: product.name },
      }),
    ]);
    await send("PATCH", `/admin/links/redirects/${id}`, { enabled: false });
    expect(await leadsTo("/old/ring")).toBe(404);
    await send("PATCH", `/admin/links/redirects/${id}`, { enabled: true, statusCode: 301 });
    expect(await leadsTo("/old/ring")).toBe("/shop/ring");
    await send("DELETE", `/admin/links/redirects/${id}`);
    expect(await leadsTo("/old/ring")).toBe(404);
  });

  it("🔴 names a vocabulary too, and only the key of one that is gone", async () => {
    const brand = await vocabulary("brand", ["acme"], "/old/{slug}");
    await send("PATCH", `/admin/taxonomies/${brand.id}`, { pathPattern: "/brand/{slug}" });
    const rule = (await addressRules())[0]!;
    const read = async () => (await send("GET", `/admin/links/redirects/${rule.id}`)).appliesTo;
    expect(await read()).toEqual({
      kind: "vocabulary",
      key: "brand",
      id: brand.id,
      name: brand.name,
    });
    await prisma.term.deleteMany({ where: { taxonomyId: brand.id } });
    await prisma.taxonomy.delete({ where: { id: brand.id } });
    expect(await read()).toEqual({ kind: "vocabulary", key: "brand", id: null, name: null });
  });

  it("its addresses are not typed over", async () => {
    const id = await changed();
    for (const payload of [
      { target: "/elsewhere" },
      { sourcePath: "/x" },
      { matchKind: "exact" },
    ]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/links/redirects/${id}`,
        headers: { cookie },
        payload,
      });
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
      expect(res.json().error.key).toBe("redirect.address_rule_follows_its_pattern");
    }
  });

  it("a rule an operator typed wins over it, exact or pattern", async () => {
    await changed();
    await send("POST", "/admin/links/redirects", { sourcePath: "/old/ring", target: "/sale" });
    expect(await leadsTo("/old/ring")).toBe("/sale");
  });
});

describe("reading a path under a pattern", () => {
  const brand = { kind: "vocabulary", key: "brand" } as const;
  it.each([
    ["/{key}/{slug}", "/brand/acme", "acme"],
    ["/c-{slug}/all", "/c-acme/all", "acme"],
    ["/{slug}/{slug}", "/acme/acme", "acme"],
    ["/{slug}/{slug}", "/acme/globex", null],
    ["/b.d/{slug}", "/bxd/acme", null],
    ["/{key}/{slug}", "/brand/acme/x", null],
  ])("%s reads %s as %s", (pattern, path, slug) => {
    expect(slugUnder(addressText(pattern, brand)!, brand, path)).toBe(slug);
  });
});
