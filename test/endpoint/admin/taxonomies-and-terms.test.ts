import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Admin taxonomies and the term tree beneath them (M30 T30.34, issue #603).
 *
 * The rule this file is built on: **the admin tree and the public tree are
 * different trees, and every claim about ordering or visibility has to be made
 * on the public one.** The admin read shows a deactivated term so an editor can
 * switch it back on; the public read drops it and every descendant of it, and
 * serves the result from a Redis key that an admin write has to bust. Asserting
 * the column would pass against a write that never reached the cache — which is
 * how #871 was found one bundle ago, on the sibling endpoint.
 *
 * Three rules are NOT re-tested here and are referenced from the scenario
 * documents instead, because they already have route-level coverage in
 * `test/integration/term-tree.test.ts`: the 1000-term width cap (with its
 * one-short-of-it control), the cycle refusal at depths 1/2/3 and from a middle
 * node, and the both-signs depth shift a reparent applies to a subtree. Two
 * tests of one rule disagree the day the rule moves.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID: INSTANCE } =
  await import("../../../src/services/organization/constants.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const shards = await import("../../../src/services/seo/sitemap/shards.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { MAX_TERM_DEPTH } = await import("../../../src/services/taxonomy/term-validation.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

type Headers = Record<string, string | undefined>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const post = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const patch = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "PATCH", url, headers, payload });
const put = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "PUT", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });

/** An admin whose capability set cannot reach taxonomies at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

interface Vocab {
  id: string;
  key: string;
  H: Headers;
}

async function makeTaxonomy(H: Headers, payload: Record<string, unknown> = {}): Promise<Vocab> {
  const key = (payload.key as string) ?? `cat-${unique()}`;
  const res = await post(H, "/admin/taxonomies", { key, name: "Categories", ...payload });
  expect(res.statusCode, `taxonomy create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { id: res.json().taxonomy.id as string, key, H };
}

async function makeTerm(
  v: Vocab,
  name: string,
  payload: Record<string, unknown> = {},
): Promise<{ id: string; slug: string; name: string }> {
  // A term slug is `^[a-z0-9-]+$`, so it is derived from the name in lower
  // case — a display name is capitalised and a slug is not.
  const slug =
    (payload.slug as string) ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${unique()}`;
  const res = await post(v.H, `/admin/taxonomies/${v.id}/terms`, { name, slug, ...payload });
  expect(res.statusCode, `term create failed: ${res.body.slice(0, 240)}`).toBe(201);
  return { id: res.json().term.id as string, slug, name };
}

/** The PUBLIC tree, flattened depth-first — the surface a reader experiences. */
async function publicNames(key: string, query = "", headers: Headers = {}): Promise<string[]> {
  const res = await app.inject({ method: "GET", url: `/taxonomies/${key}${query}`, headers });
  if (res.statusCode !== 200) return [`<${res.statusCode}>`];
  const walk = (nodes: { name: string; children: unknown[] }[]): string[] =>
    nodes.flatMap((n) => [n.name, ...walk(n.children as { name: string; children: unknown[] }[])]);
  return walk(res.json().terms);
}

const publicStatus = (key: string) =>
  app.inject({ method: "GET", url: `/taxonomies/${key}` }).then((r) => r.statusCode);

/** Every term of a taxonomy as `(name, sortOrder)` in the order the tree reads them. */
async function orderRows(taxonomyId: string) {
  return prisma.term.findMany({
    where: { taxonomyId },
    orderBy: [{ depth: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    select: { name: true, sortOrder: true, parentId: true, depth: true, path: true },
  });
}

// ---------------------------------------------------------------------------

describe("GET /admin/taxonomies/ — the vocabularies, without their vocabularies", () => {
  it("S1/S2 lists the records and carries no term tree on a row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const first = await makeTaxonomy(H, { name: "Alpha" });
    await makeTaxonomy(H, { name: "Beta", hierarchical: false });
    await makeTerm(first, "watches");

    const res = await get(H, "/admin/taxonomies");
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(2);
    const row = res.json().taxonomies.find((t: { id: string }) => t.id === first.id);
    expect(row).toMatchObject({ key: first.key, hierarchical: true, isActive: true });
    // The tree is the detail read's job — a thousand terms per row is the reason.
    expect(row.terms).toBeUndefined();
  });

  it("🔴 S9 keeps the trees or the flat ones, in the rows and in the total (#222)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const tree = await makeTaxonomy(H, { name: "Categories" });
    const flat = await makeTaxonomy(H, { name: "Tags", hierarchical: false });
    for (const [value, id] of [
      ["true", tree.id],
      ["false", flat.id],
    ]) {
      const body = (await get(H, `/admin/taxonomies?hierarchical=${value}`)).json();
      expect(body.taxonomies.map((row: { id: string }) => row.id)).toEqual([id]);
      expect(body.total).toBe(1);
    }
  });

  it("S3/S4 answers an empty instance and pages a full one", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const empty = await get(H, "/admin/taxonomies");
    expect(empty.statusCode).toBe(200);
    expect(empty.json().taxonomies).toEqual([]);
    expect(empty.json().total).toBe(0);

    for (const name of ["a", "b", "c"]) await makeTaxonomy(H, { name });
    const page2 = await get(H, "/admin/taxonomies?page=2&pageSize=2");
    expect(page2.json().taxonomies).toHaveLength(1);
    expect(page2.json().total).toBe(3);
  });

  it("S5 sorts by the contract's keys and refuses what it does not declare", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeTaxonomy(H, { key: `aaa-${unique()}` });
    const z = await makeTaxonomy(H, { key: `zzz-${unique()}` });

    const desc = await get(H, "/admin/taxonomies?sort=-key");
    expect(desc.json().taxonomies.map((t: { id: string }) => t.id)).toEqual([z.id, a.id]);

    // There is no `order` parameter at all — direction is the `-` prefix (#544).
    expectValidationError(await get(H, "/admin/taxonomies?sort=nope"), "sort");
    expectValidationError(await get(H, "/admin/taxonomies?order=asc"), "order");
  });

  it("S6/S7/S8 keeps a deactivated vocabulary visible to admins, and is closed to everyone else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    expect((await patch(H, `/admin/taxonomies/${v.id}`, { isActive: false })).statusCode).toBe(200);

    // Deactivated is a PUBLICATION state, not a deletion: the admin list is
    // where somebody goes to turn it back on.
    const res = await get(H, "/admin/taxonomies");
    expect(res.json().taxonomies.map((t: { id: string }) => t.id)).toContain(v.id);

    expectError(await get({}, "/admin/taxonomies"), 401);
    expectError(await get(GARBAGE, "/admin/taxonomies"), 401);
    expectError(await get(await otherAdmin(), "/admin/taxonomies"), 403);
  });
});

describe("GET /admin/terms/ — the terms of every vocabulary", () => {
  interface Row {
    id: string;
    displayName: string;
    taxonomy: { key: string };
  }
  const terms = async (H: Headers, query = "") => {
    const res = await get(H, `/admin/terms${query}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    return res.json() as { terms: Row[]; total: number };
  };
  const ids = (body: { terms: Row[] }) => body.terms.map((row) => row.id);

  it("🔴 S1 finds a term in any vocabulary by a part of its name or slug, and says whose it is", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const categories = await makeTaxonomy(H, { name: "Categories" });
    const tags = await makeTaxonomy(H, { name: "Tags", hierarchical: false });
    const shoe = await makeTerm(categories, "Running shoes", { slug: "running-shoes" });
    const tag = await makeTerm(tags, "Shoe care", { slug: "care" });
    const bySlug = await makeTerm(tags, "Laces", { slug: "shoe-laces" });
    await makeTerm(categories, "Bags", { slug: "bags" });

    const found = await terms(H, "?q=shoe");
    expect(ids(found)).toEqual([bySlug.id, shoe.id, tag.id]);
    expect(found.total).toBe(3);
    expect(found.terms.map((row) => row.taxonomy.key)).toEqual([
      tags.key,
      categories.key,
      tags.key,
    ]);
    expect(ids(await terms(H, `?q=shoe&taxonomyId=${categories.id}`))).toEqual([shoe.id]);
    // What a saved choice is named by.
    expect(ids(await terms(H, `?ids=${tag.id}`))).toEqual([tag.id]);
    const page = await terms(H, "?q=shoe&page=2&pageSize=2");
    expect(ids(page)).toEqual([tag.id]);
    expect(page.total).toBe(3);
  });

  it("S2 names a term in the reader's language", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const term = await makeTerm(await makeTaxonomy(H), "Shoes", { slug: "shoes" });
    await prisma.translation.create({
      data: { entityType: "term", entityId: term.id, field: "name", locale: "fa", value: "کفش" },
    });
    expect((await terms({ ...H, "accept-language": "fa" })).terms).toMatchObject([
      { name: "Shoes", displayName: "کفش" },
    ]);
  });

  it("🔴 S3 `isActive` asks for the term's flag and its vocabulary's", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const live = await makeTaxonomy(H);
    const retired = await makeTaxonomy(H);
    const used = await makeTerm(live, "Used");
    const off = await makeTerm(live, "Off", { isActive: false });
    const orphan = await makeTerm(retired, "Orphan");
    await prisma.taxonomy.update({ where: { id: retired.id }, data: { isActive: false } });

    expect(ids(await terms(H, "?isActive=true"))).toEqual([used.id]);
    expect(ids(await terms(H, "?isActive=false"))).toEqual([off.id, orphan.id]);
    expect((await terms(H)).total).toBe(3);
  });

  it("S4/S5 refuses what the list does not take, and who may not read vocabularies", async () => {
    const { cookie } = await asAdmin(app);
    expectValidationError(await get({ cookie }, "/admin/terms?sort=depth"), "sort");
    expectValidationError(await get({ cookie }, "/admin/terms?order=asc"), "order");
    expectError(await get({}, "/admin/terms"), 401);
    expectError(await get(await otherAdmin(), "/admin/terms"), 403);
  });
});

describe("POST /admin/taxonomies/ — the key is the only field that cannot be corrected later", () => {
  it("S1/S2 creates a hierarchical and a flat vocabulary and reads both back", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeKey = `art-${unique()}`;
    await post(H, "/admin/content-types", { key: typeKey, name: "Article", kind: "COLLECTION" });

    const a = await makeTaxonomy(H, { name: "Categories", description: "Editorial" });
    await expectPersisted(
      "taxonomy",
      { id: a.id },
      {
        key: a.key,
        hierarchical: true,
        isActive: true,
        description: "Editorial",
      },
    );

    const b = await makeTaxonomy(H, {
      name: "Tags",
      hierarchical: false,
      contentTypeKeys: [typeKey],
    });
    await expectPersisted(
      "taxonomy",
      { id: b.id },
      {
        hierarchical: false,
        contentTypeKeys: [typeKey],
      },
    );
  });

  it("S3 refuses a duplicate key and leaves one row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    expectError(await post(H, "/admin/taxonomies", { key: v.key, name: "Rival" }), 409, "CONFLICT");
    await expectRowCount("taxonomy", { key: v.key }, 1);
  });

  it("S4/S5/S6 refuses a malformed key, an unknown content type and a missing name", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    expectValidationError(
      await post(H, "/admin/taxonomies", { key: "Has Spaces", name: "X" }),
      "key",
    );
    expectValidationError(await post(H, "/admin/taxonomies", { key: `k-${unique()}` }), "name");

    // A typo here would produce a vocabulary that silently applies to nothing.
    const unknown = await post(H, "/admin/taxonomies", {
      key: `k-${unique()}`,
      name: "X",
      contentTypeKeys: ["no-such-type"],
    });
    expectError(unknown, 400);
    await expectRowCount("taxonomy", {}, 0);
  });

  it("S7/S8 is closed to anonymous, garbage and wrong-capability callers", async () => {
    const body = { key: `k-${unique()}`, name: "X" };

    expectError(await post({}, "/admin/taxonomies", body), 401);
    expectError(await post(GARBAGE, "/admin/taxonomies", body), 401);
    expectError(await post(await otherAdmin(), "/admin/taxonomies", body), 403);
    await expectRowCount("taxonomy", {}, 0);
  });

  it("S9 audits the create", async () => {
    const { cookie } = await asAdmin(app);
    const v = await makeTaxonomy({ cookie });
    await expectPersisted("auditLog", { action: "taxonomy.create", targetId: v.id }, {});
  });

  it("S11 takes a path pattern for the vocabulary's term pages, refuses one without {slug}, and defaults to none", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const own = await makeTaxonomy(H, { pathPattern: "/brand/{slug}" });
    await expectPersisted("taxonomy", { id: own.id }, { pathPattern: "/brand/{slug}" });
    const plain = await post(H, "/admin/taxonomies", { key: `k-${unique()}`, name: "Plain" });
    expect(plain.json().taxonomy.pathPattern).toBeNull();

    const refused = await post(H, "/admin/taxonomies", {
      key: `k-${unique()}`,
      name: "X",
      pathPattern: "/brand/",
    });
    expect(expectFieldValidationError(refused, "pathPattern").key).toBe(
      "settings.term_path_needs_slug",
    );
    await expectRowCount("taxonomy", {}, 2);
  });
});

describe("GET /admin/taxonomies/{id} — the editor's tree, which is not the reader's", () => {
  it("S1/S2 assembles the nested tree, and answers an empty vocabulary with an empty array", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "watches");
    await makeTerm(v, "diving", { parentId: parent.id });
    await makeTerm(v, "bags");

    const res = await get(H, `/admin/taxonomies/${v.id}`);
    expect(res.statusCode).toBe(200);
    const roots = res.json().taxonomy.terms as { name: string; children: { name: string }[] }[];
    expect(roots.map((t) => t.name).sort()).toEqual(["bags", "watches"]);
    expect(roots.find((t) => t.name === "watches")!.children.map((c) => c.name)).toEqual([
      "diving",
    ]);

    const bare = await makeTaxonomy(H);
    expect((await get(H, `/admin/taxonomies/${bare.id}`)).json().taxonomy.terms).toEqual([]);
  });

  it("S3 shows a deactivated term that the public read hides along with its subtree", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "watches");
    await makeTerm(v, "diving", { parentId: parent.id });

    expect(
      (await patch(H, `/admin/taxonomies/${v.id}/terms/${parent.id}`, { isActive: false }))
        .statusCode,
    ).toBe(200);

    // Each assertion on its own is consistent with the wrong rule; together
    // they state the difference between the two trees.
    const admin = await get(H, `/admin/taxonomies/${v.id}`);
    expect(JSON.stringify(admin.json())).toContain("watches");
    expect(await publicNames(v.key)).toEqual([]);
  });

  it("S4/S5/S6 404s an unknown id and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    expectError(await get(H, `/admin/taxonomies/${MISSING}`), 404, "NOT_FOUND");
    expectError(await get({}, `/admin/taxonomies/${v.id}`), 401);
    expectError(await get(GARBAGE, `/admin/taxonomies/${v.id}`), 401);
    expectError(await get(await otherAdmin(), `/admin/taxonomies/${v.id}`), 403);
  });
});

describe("PATCH /admin/taxonomies/{id} — the key is refused, and the switch reaches the cache", () => {
  it("S1/S2 edits the name and replaces the content-type list", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const one = `t1-${unique()}`;
    const two = `t2-${unique()}`;
    for (const key of [one, two]) {
      await post(H, "/admin/content-types", { key, name: key, kind: "COLLECTION" });
    }
    const v = await makeTaxonomy(H, { contentTypeKeys: [one] });

    const res = await patch(H, `/admin/taxonomies/${v.id}`, {
      name: "Renamed",
      description: "Now with a description",
      contentTypeKeys: [two],
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "taxonomy",
      { id: v.id },
      {
        name: "Renamed",
        description: "Now with a description",
        key: v.key,
        // Replaced, not unioned.
        contentTypeKeys: [two],
      },
    );
  });

  it("S3 refuses a key change and leaves the row identical in every field", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H, { name: "Before" });
    const before = await prisma.taxonomy.findUniqueOrThrow({ where: { id: v.id } });

    expectError(
      await patch(H, `/admin/taxonomies/${v.id}`, { key: "renamed", name: "After" }),
      400,
    );

    // Refused, not refused-after-writing-the-rest: `name` was in the same body.
    const after = await prisma.taxonomy.findUniqueOrThrow({ where: { id: v.id } });
    expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null });
  });

  it("S4 refuses an unknown content type and changes nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H, { name: "Before" });

    expectError(
      await patch(H, `/admin/taxonomies/${v.id}`, { name: "After", contentTypeKeys: ["nope"] }),
      400,
    );
    await expectPersisted("taxonomy", { id: v.id }, { name: "Before", contentTypeKeys: [] });
  });

  it("S5/S6 deactivating takes the vocabulary off the public surface at once, and back", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    await makeTerm(v, "watches");
    // Warm the cache first, so the assertion is about the BUST and not about a
    // key that was never populated.
    expect(await publicStatus(v.key)).toBe(200);

    expect((await patch(H, `/admin/taxonomies/${v.id}`, { isActive: false })).statusCode).toBe(200);
    expect(await publicStatus(v.key)).toBe(404);

    expect((await patch(H, `/admin/taxonomies/${v.id}`, { isActive: true })).statusCode).toBe(200);
    expect(await publicStatus(v.key)).toBe(200);
  });

  it("S7 flattening keeps the nesting it has and forbids the next one", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "watches");
    const child = await makeTerm(v, "diving", { parentId: parent.id });

    expect((await patch(H, `/admin/taxonomies/${v.id}`, { hierarchical: false })).statusCode).toBe(
      200,
    );

    // Flattening on the fly would silently rewrite what every child MEANS.
    await expectPersisted("term", { id: child.id }, { parentId: parent.id, depth: 1 });
    const refused = await post(H, `/admin/taxonomies/${v.id}/terms`, {
      name: "quartz",
      slug: `quartz-${unique()}`,
      parentId: parent.id,
    });
    expectError(refused, 400, "BAD_REQUEST");
  });

  it("S8/S9/S10 404s an unknown id and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H, { name: "Before" });

    expectError(await patch(H, `/admin/taxonomies/${MISSING}`, { name: "X" }), 404, "NOT_FOUND");
    expectError(await patch({}, `/admin/taxonomies/${v.id}`, { name: "X" }), 401);
    expectError(await patch(GARBAGE, `/admin/taxonomies/${v.id}`, { name: "X" }), 401);
    expectError(await patch(await otherAdmin(), `/admin/taxonomies/${v.id}`, { name: "X" }), 403);
    await expectPersisted("taxonomy", { id: v.id }, { name: "Before" });
  });

  // Where a vocabulary's term pages live, over the instance's term_path_pattern.
  const termSearchPath = async (name: string): Promise<string | undefined> => {
    const res = await app.inject({ method: "GET", url: `/search?q=${name}` });
    const hit = res
      .json()
      .results.find((r: { kind: string; title: string }) => r.kind === "term" && r.title === name);
    return hit ? new URL(hit.url, "http://x.test").pathname : undefined;
  };
  const sitemapBody = async (): Promise<string> => {
    await shards.regenerateSitemap("https://shop.example");
    return (await app.inject({ method: "GET", url: "/seo/sitemap-site-0.xml" })).body;
  };

  it("S12 a vocabulary's own path pattern moves its term pages in search and the sitemap, and null hands them back", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const brands = await makeTaxonomy(H, { key: `brand-${unique()}` });
    const tags = await makeTaxonomy(H, { key: `tag-${unique()}` });
    const acme = await makeTerm(brands, "Acmewidget", { slug: `acme-${unique()}` });
    const blue = await makeTerm(tags, "Bluewidget", { slug: `blue-${unique()}` });
    shards.resetSitemapRebuildStateForTests();

    const res = await patch(H, `/admin/taxonomies/${brands.id}`, { pathPattern: "/brand/{slug}" });
    expect(res.statusCode).toBe(200);
    expect(res.json().taxonomy.pathPattern).toBe("/brand/{slug}");
    await expectPersisted("taxonomy", { id: brands.id }, { pathPattern: "/brand/{slug}" });
    // Every term page of the vocabulary moved, so the sitemap is rebuilt.
    expect(shards.sitemapRegenerationPending()).toBe(true);

    expect(await termSearchPath("Acmewidget")).toBe(`/brand/${acme.slug}`);
    // The other vocabulary keeps the instance's default pattern.
    expect(await termSearchPath("Bluewidget")).toBe(`/${tags.key}/${blue.slug}`);
    const xml = await sitemapBody();
    expect(xml).toContain(`<loc>https://shop.example/brand/${acme.slug}</loc>`);
    expect(xml).toContain(`<loc>https://shop.example/${tags.key}/${blue.slug}</loc>`);

    // `{key}` is the vocabulary's own key; null hands the pages back to the instance.
    await patch(H, `/admin/taxonomies/${brands.id}`, { pathPattern: "/c/{key}/{slug}" });
    expect(await termSearchPath("Acmewidget")).toBe(`/c/${brands.key}/${acme.slug}`);
    const cleared = await patch(H, `/admin/taxonomies/${brands.id}`, { pathPattern: null });
    expect(cleared.json().taxonomy.pathPattern).toBeNull();
    expect(await termSearchPath("Acmewidget")).toBe(`/${brands.key}/${acme.slug}`);
    expect(await sitemapBody()).toContain(
      `<loc>https://shop.example/${brands.key}/${acme.slug}</loc>`,
    );
  });

  it("S14 retiring a vocabulary asks for a sitemap rebuild that leaves its terms out, and restoring it puts them back", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const term = await makeTerm(v, "Retiredwidget");
    const loc = `<loc>https://shop.example/${v.key}/${term.slug}</loc>`;
    expect(await sitemapBody()).toContain(loc);

    shards.resetSitemapRebuildStateForTests();
    expect((await patch(H, `/admin/taxonomies/${v.id}`, { isActive: false })).statusCode).toBe(200);
    expect(shards.sitemapRegenerationPending()).toBe(true);
    expect(await sitemapBody()).not.toContain(loc);

    shards.resetSitemapRebuildStateForTests();
    expect((await patch(H, `/admin/taxonomies/${v.id}`, { isActive: true })).statusCode).toBe(200);
    expect(shards.sitemapRegenerationPending()).toBe(true);
    expect(await sitemapBody()).toContain(loc);

    // A name change moves no address and asks for nothing.
    shards.resetSitemapRebuildStateForTests();
    await patch(H, `/admin/taxonomies/${v.id}`, { name: "Renamed" });
    expect(shards.sitemapRegenerationPending()).toBe(false);
  });

  it("S13 refuses a pattern the instance setting would refuse, naming the rule, and changes nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H, { pathPattern: "/brand/{slug}" });

    const cases: [string, string][] = [
      ["brand/{slug}", "settings.term_path_not_a_pattern"],
      ["/a b/{slug}", "settings.term_path_not_a_pattern"],
      ["/brand/", "settings.term_path_needs_slug"],
      ["/{locale}/{slug}", "settings.term_path_unknown_placeholder"],
    ];
    for (const [value, key] of cases) {
      const res = await patch(H, `/admin/taxonomies/${v.id}`, {
        name: "After",
        pathPattern: value,
      });
      const envelope = expectFieldValidationError(res, "pathPattern");
      expect(envelope.key, value).toBe(key);
    }
    expectValidationError(
      await patch(H, `/admin/taxonomies/${v.id}`, { pathPattern: `/${"a".repeat(200)}/{slug}` }),
      "pathPattern",
    );
    await expectPersisted(
      "taxonomy",
      { id: v.id },
      { name: "Categories", pathPattern: "/brand/{slug}" },
    );
  });
});

describe("DELETE /admin/taxonomies/{id} — the widest delete in the content surface", () => {
  it("S1/S2 takes the vocabulary and its whole tree once nothing is classified under it, and refuses before", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "watches");
    const child = await makeTerm(v, "diving", { parentId: parent.id });

    const typeId = (
      await post(H, "/admin/content-types", { key: `t-${unique()}`, name: "T", kind: "COLLECTION" })
    ).json().contentType.id as string;
    const entry = (
      await post(H, "/admin/entries", {
        contentTypeId: typeId,
        title: "E",
        slug: `e-${unique()}`,
        data: {},
      })
    ).json().entry;
    expect(
      (await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [child.id] })).statusCode,
    ).toBe(200);
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
    expect(await publicStatus(v.key)).toBe(200);

    // F-364: while an entry is classified under it, the vocabulary stays.
    expectError(await del(H, `/admin/taxonomies/${v.id}`), 409, "CONFLICT");
    await expectPersisted("taxonomy", { id: v.id }, {});
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
    expect((await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [] })).statusCode).toBe(
      200,
    );

    const res = await del(H, `/admin/taxonomies/${v.id}`);
    expect(res.statusCode).toBe(204);

    // The tree goes at every depth, and the entry is still there.
    await expectGone("taxonomy", { id: v.id });
    await expectRowCount("term", { id: { in: [parent.id, child.id] } }, 0);
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);
    await expectPersisted("entry", { id: entry.id }, {});
    // And the cached tree goes with it, rather than being served for an hour.
    expect(await publicStatus(v.key)).toBe(404);
  });

  it("S3/S4/S5/S6 404s a repeat and a ghost, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    expectError(await del({}, `/admin/taxonomies/${v.id}`), 401);
    expectError(await del(GARBAGE, `/admin/taxonomies/${v.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/taxonomies/${v.id}`), 403);
    await expectPersisted("taxonomy", { id: v.id }, {});

    expectError(await del(H, `/admin/taxonomies/${MISSING}`), 404, "NOT_FOUND");
    expect((await del(H, `/admin/taxonomies/${v.id}`)).statusCode).toBe(204);
    expectError(await del(H, `/admin/taxonomies/${v.id}`), 404, "NOT_FOUND");
  });
});

describe("POST /admin/taxonomies/{id}/terms — five guards before the write", () => {
  it("🔴 #1112 — a term image from another organisation's library is refused as a missing one is", async () => {
    // A term lives in a SHARED taxonomy; an image from one organisation's
    // library would be a company's file on everybody's term.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });

    expectError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, {
        name: "Theirs",
        slug: `theirs-${unique()}`,
        imageAssetId: await anAssetIn(b.id),
      }),
      400,
      "BAD_REQUEST",
    );
    const ours = await post(H, `/admin/taxonomies/${v.id}/terms`, {
      name: "Instance",
      slug: `instance-${unique()}`,
      imageAssetId: await anAssetIn(INSTANCE),
    });
    expect([ours.statusCode, ours.body]).toEqual([201, ours.body]);
  });

  it("S1/S2 creates a root and a child with the right depth and path", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    const root = await makeTerm(v, "watches");
    const rootRow = await expectPersisted<{ path: string }>(
      "term",
      { id: root.id },
      {
        depth: 0,
        parentId: null,
        isActive: true,
        taxonomyId: v.id,
      },
    );

    const child = await makeTerm(v, "diving", { parentId: root.id });
    const childRow = await expectPersisted<{ path: string }>(
      "term",
      { id: child.id },
      {
        depth: 1,
        parentId: root.id,
      },
    );
    // The materialized path is what every subtree query keys off, so it is
    // asserted as a relationship rather than as a string.
    expect(childRow.path.startsWith(rootRow.path)).toBe(true);
    expect(childRow.path).not.toBe(rootRow.path);
  });

  it("S3/S4 scopes slug uniqueness to one vocabulary", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeTaxonomy(H);
    const b = await makeTaxonomy(H);
    const slug = `shared-${unique()}`;

    expect((await post(H, `/admin/taxonomies/${a.id}/terms`, { name: "X", slug })).statusCode).toBe(
      201,
    );
    expectError(
      await post(H, `/admin/taxonomies/${a.id}/terms`, { name: "Y", slug }),
      409,
      "CONFLICT",
    );
    // Two vocabularies may both have a "leather" — uniqueness is per taxonomy.
    expect((await post(H, `/admin/taxonomies/${b.id}/terms`, { name: "X", slug })).statusCode).toBe(
      201,
    );
    await expectRowCount("term", { slug }, 2);
  });

  it("S5/S6/S7 refuses a foreign parent, a parent on a flat taxonomy and one over the depth bound", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const other = await makeTaxonomy(H);
    const flat = await makeTaxonomy(H, { hierarchical: false });
    const foreign = await makeTerm(other, "elsewhere");

    expectError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, {
        name: "X",
        slug: `x-${unique()}`,
        parentId: foreign.id,
      }),
      400,
      "BAD_REQUEST",
    );
    const flatRoot = await makeTerm(flat, "tag");
    expectError(
      await post(H, `/admin/taxonomies/${flat.id}/terms`, {
        name: "X",
        slug: `x-${unique()}`,
        parentId: flatRoot.id,
      }),
      400,
      "BAD_REQUEST",
    );

    // A chain to the bound, then one more.
    let parentId: string | undefined;
    for (let depth = 0; depth <= MAX_TERM_DEPTH; depth += 1) {
      const node = await makeTerm(v, `d${depth}`, parentId ? { parentId } : {});
      parentId = node.id;
    }
    const tooDeep = await post(H, `/admin/taxonomies/${v.id}/terms`, {
      name: "over",
      slug: `over-${unique()}`,
      parentId,
    });
    expect(expectError(tooDeep, 400, "BAD_REQUEST").message).toMatch(
      new RegExp(String(MAX_TERM_DEPTH + 1)),
    );
    await expectRowCount("term", { taxonomyId: v.id }, MAX_TERM_DEPTH + 1);
  });

  it("S9/S10 refuses two image sources, an unknown asset and a missing slug", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    expectError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, {
        name: "X",
        slug: `x-${unique()}`,
        iconSlug: "star",
        imageAssetId: MISSING,
      }),
      400,
      "BAD_REQUEST",
    );
    expectError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, {
        name: "X",
        slug: `x-${unique()}`,
        imageAssetId: MISSING,
      }),
      400,
      "BAD_REQUEST",
    );
    expectValidationError(await post(H, `/admin/taxonomies/${v.id}/terms`, { name: "X" }), "slug");
    // A slug is `^[a-z0-9-]+$`: the display name's capitalisation is not it.
    expectValidationError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, { name: "Watches", slug: "Watches" }),
      "slug",
    );
    await expectRowCount("term", { taxonomyId: v.id }, 0);
  });

  it("S11/S12/S13 404s an unknown vocabulary and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const body = { name: "X", slug: `x-${unique()}` };

    expectError(await post(H, `/admin/taxonomies/${MISSING}/terms`, body), 404, "NOT_FOUND");
    expectError(await post({}, `/admin/taxonomies/${v.id}/terms`, body), 401);
    expectError(await post(GARBAGE, `/admin/taxonomies/${v.id}/terms`, body), 401);
    expectError(await post(await otherAdmin(), `/admin/taxonomies/${v.id}/terms`, body), 403);
    await expectRowCount("term", { taxonomyId: v.id }, 0);
  });

  it("S14 appends each new term after its last sibling, per parent (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    await makeTerm(v, "b");
    await makeTerm(v, "c");
    // The counter is per parent, not per taxonomy: these two start again at 0.
    await makeTerm(v, "a1", { parentId: a.id });
    await makeTerm(v, "a2", { parentId: a.id });

    // Every term used to be written at 0 and the public tree fell back to
    // createdAt — right until the first reorder, after which the ties resolved
    // to an order nobody authored.
    const rows = await orderRows(v.id);
    expect(rows.filter((r) => r.parentId === null).map((r) => [r.name, r.sortOrder])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    expect(rows.filter((r) => r.parentId === a.id).map((r) => [r.name, r.sortOrder])).toEqual([
      ["a1", 0],
      ["a2", 1],
    ]);
    expect(await publicNames(v.key)).toEqual(["a", "a1", "a2", "b", "c"]);
  });

  it("S14b counts from the highest position, not from the number of siblings (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    await makeTerm(v, "b");
    await makeTerm(v, "c");

    // 🔴 The distinguishing case for `max + 1` against `count()`. After this
    // delete the survivors sit at 1 and 2 and there are two of them, so a count
    // would write the fourth term at 2 — beside `c`, which is exactly the tie
    // this task exists to end. The two arithmetics agree until something is
    // deleted, which is why a create-only test cannot tell them apart.
    expect((await del(H, `/admin/taxonomies/${v.id}/terms/${a.id}`)).statusCode).toBe(204);
    await makeTerm(v, "d");

    expect((await orderRows(v.id)).map((r) => [r.name, r.sortOrder])).toEqual([
      ["b", 1],
      ["c", 2],
      ["d", 3],
    ]);
    expect(await publicNames(v.key)).toEqual(["b", "c", "d"]);
  });

  it("S14c 🔴 six parallel creates produce six positions (#903 AC4, same helper)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "parent");

    // `max + 1` on its own is a check-then-act: every aggregate that runs before
    // the first insert commits sees the same maximum. Measured on the spec
    // surface, which has the identical shape: `[0,0,0,0,4,5]`. `nextSortOrder`
    // takes a `pg_advisory_xact_lock` on the sibling scope first — on the SCOPE
    // and not on a parent row, because a root term's parent is null and
    // `FOR UPDATE` on a row that does not exist locks nothing.
    const made = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        post(H, `/admin/taxonomies/${v.id}/terms`, {
          name: `c${n}`,
          slug: `c${n}-${unique()}`,
          parentId: parent.id,
        }),
      ),
    );
    expect(made.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201, 201]);

    const orders = (await orderRows(v.id))
      .filter((r) => r.parentId === parent.id)
      .map((r) => r.sortOrder);
    expect(new Set(orders).size, `positions collide: ${JSON.stringify(orders)}`).toBe(6);
  });

  it("S15 refuses a create body that supplies its own sortOrder (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    // The position is assigned here, moved by a reparent and authored by the
    // reorder — which is total. A fourth writer of the column is the one with
    // no check in front of it, so the property is gone from the schema and
    // `additionalProperties: false` does the refusing.
    expectValidationError(
      await post(H, `/admin/taxonomies/${v.id}/terms`, {
        name: "a",
        slug: `a-${unique()}`,
        sortOrder: 7,
      }),
      "sortOrder",
    );
    await expectRowCount("term", { taxonomyId: v.id }, 0);
  });
});

describe("PATCH /admin/taxonomies/{id}/terms/{termId} — a row edit and a tree move share a handler", () => {
  it("S1/S2 edits scalars, and a deactivation splits the two trees", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const parent = await makeTerm(v, "watches");
    await makeTerm(v, "diving", { parentId: parent.id });
    const before = await prisma.term.findUniqueOrThrow({ where: { id: parent.id } });

    const res = await patch(H, `/admin/taxonomies/${v.id}/terms/${parent.id}`, {
      name: "Timepieces",
      description: "Wrist and pocket",
    });
    expect(res.statusCode).toBe(200);
    const after = await expectPersisted<{ path: string; depth: number }>(
      "term",
      { id: parent.id },
      {
        name: "Timepieces",
        description: "Wrist and pocket",
      },
    );
    // A scalar edit is not a move: path and depth are untouched.
    expect(after.path).toBe(before.path);
    expect(after.depth).toBe(before.depth);

    expect(
      (await patch(H, `/admin/taxonomies/${v.id}/terms/${parent.id}`, { isActive: false }))
        .statusCode,
    ).toBe(200);
    // The whole branch goes, not just the node — the child's parent is inactive.
    expect(await publicNames(v.key)).toEqual([]);
    expect(JSON.stringify((await get(H, `/admin/taxonomies/${v.id}`)).json())).toContain(
      "Timepieces",
    );
  });

  it("S3 refuses a slug already taken inside the same vocabulary", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const first = await makeTerm(v, "watches");
    const second = await makeTerm(v, "bags");

    expectError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/${second.id}`, { slug: first.slug }),
      409,
      "CONFLICT",
    );
    await expectPersisted("term", { id: second.id }, { slug: second.slug });
  });

  it("S4 moves a subtree and rebuilds every descendant's path and depth", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const home = await makeTerm(v, "home");
    const away = await makeTerm(v, "away");
    const mid = await makeTerm(v, "mid", { parentId: home.id });
    const leaf = await makeTerm(v, "leaf", { parentId: mid.id });

    const res = await patch(H, `/admin/taxonomies/${v.id}/terms/${mid.id}`, { parentId: away.id });
    expect(res.statusCode).toBe(200);

    const awayRow = await prisma.term.findUniqueOrThrow({ where: { id: away.id } });
    const midRow = await expectPersisted<{ path: string; depth: number }>(
      "term",
      { id: mid.id },
      {
        parentId: away.id,
        depth: 1,
      },
    );
    const leafRow = await expectPersisted<{ path: string; depth: number }>(
      "term",
      { id: leaf.id },
      {
        parentId: mid.id,
        depth: 2,
      },
    );
    // path and depth are asserted TOGETHER — the point is that they agree.
    expect(midRow.path.startsWith(awayRow.path)).toBe(true);
    expect(leafRow.path.startsWith(midRow.path)).toBe(true);
    expect(await publicNames(v.key)).toEqual(["home", "away", "mid", "leaf"]);
  });

  it("S4b puts a moved term at the END of its new siblings, not at its old index (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const home = await makeTerm(v, "home");
    const away = await makeTerm(v, "away");
    await makeTerm(v, "h1", { parentId: home.id });
    await makeTerm(v, "h2", { parentId: home.id });
    const h3 = await makeTerm(v, "h3", { parentId: home.id });
    const a1 = await makeTerm(v, "a1", { parentId: away.id });

    // The issue's second reproduction. `h3` is at 2 under "home"; "away" has one
    // child at 0. The move used to carry the 2 across, which is harmless here
    // and is a tie the moment "away" grows a third child — the same degenerate
    // state a create used to produce, re-created by a move.
    expect(
      (await patch(H, `/admin/taxonomies/${v.id}/terms/${h3.id}`, { parentId: away.id }))
        .statusCode,
    ).toBe(200);

    await expectPersisted("term", { id: a1.id }, { sortOrder: 0 });
    await expectPersisted("term", { id: h3.id }, { parentId: away.id, sortOrder: 1 });
    // Asserted through the reader's surface too, because the ordering only
    // matters where somebody sees it.
    expect(await publicNames(v.key)).toEqual(["home", "h1", "h2", "away", "a1", "h3"]);
  });

  it("S4c moves a subtree without disturbing the order INSIDE it (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const home = await makeTerm(v, "home");
    const away = await makeTerm(v, "away");
    await makeTerm(v, "a1", { parentId: away.id });
    const mid = await makeTerm(v, "mid", { parentId: home.id });
    const first = await makeTerm(v, "first", { parentId: mid.id });
    const second = await makeTerm(v, "second", { parentId: mid.id });

    // Only the moved term joins a new sibling set. Its children are still each
    // other's siblings and their order was authored, so re-appending them would
    // be a second bug wearing the first one's fix.
    expect(
      (await patch(H, `/admin/taxonomies/${v.id}/terms/${mid.id}`, { parentId: away.id }))
        .statusCode,
    ).toBe(200);

    await expectPersisted("term", { id: mid.id }, { parentId: away.id, sortOrder: 1 });
    await expectPersisted("term", { id: first.id }, { sortOrder: 0 });
    await expectPersisted("term", { id: second.id }, { sortOrder: 1 });
    expect(await publicNames(v.key)).toEqual(["home", "away", "a1", "mid", "first", "second"]);
  });

  it("S5 refuses a move into the term's own descendant and leaves the tree alone", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const root = await makeTerm(v, "root");
    const child = await makeTerm(v, "child", { parentId: root.id });
    const before = await orderRows(v.id);

    expectError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/${root.id}`, { parentId: child.id }),
      400,
      "BAD_REQUEST",
    );
    expect(await orderRows(v.id)).toEqual(before);
  });

  it("S6 refuses a move whose SUBTREE would not fit, although the term itself would", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);

    // A spine down to the bound, and a two-deep branch parked at the root.
    let spine: string | undefined;
    for (let depth = 0; depth < MAX_TERM_DEPTH; depth += 1) {
      const node = await makeTerm(v, `s${depth}`, spine ? { parentId: spine } : {});
      spine = node.id;
    }
    const movable = await makeTerm(v, "movable");
    await makeTerm(v, "movable-child", { parentId: movable.id });
    const before = await orderRows(v.id);

    // `movable` alone would fit under the spine's tip; its child would not.
    const res = await patch(H, `/admin/taxonomies/${v.id}/terms/${movable.id}`, {
      parentId: spine,
    });
    expect(expectError(res, 400, "BAD_REQUEST").message).toMatch(
      new RegExp(String(MAX_TERM_DEPTH + 1)),
    );
    expect(await orderRows(v.id)).toEqual(before);
  });

  it("S7/S8 refuses a parent in another vocabulary and a merged icon+image result", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const other = await makeTaxonomy(H);
    const term = await makeTerm(v, "watches", { iconSlug: "star" });
    const foreign = await makeTerm(other, "elsewhere");

    expectError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/${term.id}`, { parentId: foreign.id }),
      400,
      "BAD_REQUEST",
    );
    // The MERGED result is what is checked: the icon is already stored, so
    // sending only the asset is still both.
    expectError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/${term.id}`, { imageAssetId: MISSING }),
      400,
      "BAD_REQUEST",
    );
    await expectPersisted("term", { id: term.id }, { iconSlug: "star", imageAssetId: null });
  });

  it("S9/S10/S11/S12 scopes the path, 404s ghosts, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeTaxonomy(H);
    const b = await makeTaxonomy(H);
    const term = await makeTerm(a, "watches");

    // The taxonomy in the path is a scope, not decoration.
    expectError(
      await patch(H, `/admin/taxonomies/${b.id}/terms/${term.id}`, { name: "X" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await patch(H, `/admin/taxonomies/${a.id}/terms/${MISSING}`, { name: "X" }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await patch(H, `/admin/taxonomies/${MISSING}/terms/${term.id}`, { name: "X" }),
      404,
      "NOT_FOUND",
    );

    expectError(await patch({}, `/admin/taxonomies/${a.id}/terms/${term.id}`, { name: "X" }), 401);
    expectError(
      await patch(GARBAGE, `/admin/taxonomies/${a.id}/terms/${term.id}`, { name: "X" }),
      401,
    );
    expectError(
      await patch(await otherAdmin(), `/admin/taxonomies/${a.id}/terms/${term.id}`, { name: "X" }),
      403,
    );
    await expectPersisted("term", { id: term.id }, { name: "watches" });
  });
});

describe("DELETE /admin/taxonomies/{id}/terms/{termId} — cascade is a decision, not a default", () => {
  it("S1/S2/S3 takes the whole subtree and its classifications, and leaves the ancestors and the entry", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const grandparent = await makeTerm(v, "goods");
    const parent = await makeTerm(v, "watches", { parentId: grandparent.id });
    const child = await makeTerm(v, "diving", { parentId: parent.id });

    const typeId = (
      await post(H, "/admin/content-types", { key: `t-${unique()}`, name: "T", kind: "COLLECTION" })
    ).json().contentType.id as string;
    const entry = (
      await post(H, "/admin/entries", {
        contentTypeId: typeId,
        title: "E",
        slug: `e-${unique()}`,
        data: {},
      })
    ).json().entry;
    expect(
      (await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [child.id] })).statusCode,
    ).toBe(200);
    expect(await publicNames(v.key)).toEqual(["goods", "watches", "diving"]);

    expect((await del(H, `/admin/taxonomies/${v.id}/terms/${parent.id}`)).statusCode).toBe(204);

    await expectGone("term", { id: parent.id });
    await expectGone("term", { id: child.id });
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);
    // An entry loses a classification, not its existence; and a delete goes
    // DOWN the path, never up.
    await expectPersisted("entry", { id: entry.id }, {});
    await expectPersisted("term", { id: grandparent.id }, {});
    expect(await publicNames(v.key)).toEqual(["goods"]);
  });

  it("S4/S5/S6/S7/S8 404s a repeat, a foreign scope and a ghost, and is closed to the rest", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeTaxonomy(H);
    const b = await makeTaxonomy(H);
    const term = await makeTerm(a, "watches");

    expectError(await del(H, `/admin/taxonomies/${b.id}/terms/${term.id}`), 404, "NOT_FOUND");
    await expectPersisted("term", { id: term.id }, {});
    expectError(await del(H, `/admin/taxonomies/${a.id}/terms/${MISSING}`), 404, "NOT_FOUND");

    expectError(await del({}, `/admin/taxonomies/${a.id}/terms/${term.id}`), 401);
    expectError(await del(GARBAGE, `/admin/taxonomies/${a.id}/terms/${term.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/taxonomies/${a.id}/terms/${term.id}`), 403);
    await expectPersisted("term", { id: term.id }, {});

    expect((await del(H, `/admin/taxonomies/${a.id}/terms/${term.id}`)).statusCode).toBe(204);
    expectError(await del(H, `/admin/taxonomies/${a.id}/terms/${term.id}`), 404, "NOT_FOUND");
  });
});

describe("PATCH /admin/taxonomies/{id}/terms/reorder — scoped and atomic, and not total", () => {
  it("S1 renumbers the roots and the public tree shows it at once", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    const b = await makeTerm(v, "b");
    const c = await makeTerm(v, "c");
    // Warm the cache before the write, so this is about the bust.
    expect(await publicNames(v.key)).toEqual(["a", "b", "c"]);

    const res = await patch(H, `/admin/taxonomies/${v.id}/terms/reorder`, {
      orderedTermIds: [c.id, b.id, a.id],
    });
    expect(res.statusCode).toBe(200);
    expect((await orderRows(v.id)).map((r) => [r.name, r.sortOrder])).toEqual([
      ["c", 0],
      ["b", 1],
      ["a", 2],
    ]);
    expect(await publicNames(v.key)).toEqual(["c", "b", "a"]);
  });

  it("S2 moves one parent's children and leaves the other parent alone", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const home = await makeTerm(v, "home");
    const away = await makeTerm(v, "away");
    const h1 = await makeTerm(v, "h1", { parentId: home.id });
    const h2 = await makeTerm(v, "h2", { parentId: home.id });
    const a1 = await makeTerm(v, "a1", { parentId: away.id });
    const a2 = await makeTerm(v, "a2", { parentId: away.id });

    const res = await patch(H, `/admin/taxonomies/${v.id}/terms/reorder`, {
      parentId: home.id,
      orderedTermIds: [h2.id, h1.id],
    });
    expect(res.statusCode).toBe(200);
    expect(await publicNames(v.key)).toEqual(["home", "h2", "h1", "away", "a1", "a2"]);
    // The other parent's children were never in the request and never moved.
    // They hold 0 and 1 because the create appends per parent (#881); they used
    // to hold 0 and 0, which made this assertion true for the wrong reason —
    // two rows that tie cannot show that a write left them alone.
    await expectPersisted("term", { id: a1.id }, { sortOrder: 0 });
    await expectPersisted("term", { id: a2.id }, { sortOrder: 1 });
  });

  it("S3/S4/S5/S6 refuses every id that is not a sibling under the named parent, before any write", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const other = await makeTaxonomy(H);
    const home = await makeTerm(v, "home");
    const away = await makeTerm(v, "away");
    const h1 = await makeTerm(v, "h1", { parentId: home.id });
    const a1 = await makeTerm(v, "a1", { parentId: away.id });
    const foreign = await makeTerm(other, "elsewhere");
    const url = `/admin/taxonomies/${v.id}/terms/reorder`;
    const before = await orderRows(v.id);

    // Another parent's child, a child in a ROOT list, an unknown id, another
    // taxonomy's term, and an unknown parent (whose sibling set is empty).
    for (const body of [
      { parentId: home.id, orderedTermIds: [h1.id, a1.id] },
      { orderedTermIds: [home.id, h1.id] },
      { parentId: home.id, orderedTermIds: [MISSING] },
      { parentId: home.id, orderedTermIds: [foreign.id] },
      { parentId: MISSING, orderedTermIds: [h1.id] },
    ]) {
      expectError(await patch(H, url, body), 400, "BAD_REQUEST");
    }
    expect(await orderRows(v.id)).toEqual(before);
  });

  it("S7/S8 refuses an empty list and an unknown vocabulary", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");

    expectValidationError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/reorder`, { orderedTermIds: [] }),
      "orderedTermIds",
    );
    expectError(
      await patch(H, `/admin/taxonomies/${MISSING}/terms/reorder`, { orderedTermIds: [a.id] }),
      404,
      "NOT_FOUND",
    );
  });

  it("S9 keeps `reorder` and `{termId}` apart — the static segment is not shadowed", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    const b = await makeTerm(v, "b");

    // Both patterns match `PATCH …/terms/reorder`. The router prefers the
    // static segment — a property of the router, not of this file, and the
    // repository already carries a route-ordering test because this class of
    // shadowing has bitten it before.
    const reorder = await patch(H, `/admin/taxonomies/${v.id}/terms/reorder`, {
      orderedTermIds: [b.id, a.id],
    });
    expect(reorder.statusCode).toBe(200);
    expect(reorder.json().taxonomy).toBeDefined();

    // A TERM body on the reorder path is rejected by the reorder schema, which
    // is how we know which handler answered.
    expectValidationError(
      await patch(H, `/admin/taxonomies/${v.id}/terms/reorder`, { name: "renamed" }),
      "orderedTermIds",
    );
    const rename = await patch(H, `/admin/taxonomies/${v.id}/terms/${a.id}`, { name: "renamed" });
    expect(rename.statusCode).toBe(200);
    await expectPersisted("term", { id: a.id }, { name: "renamed" });
  });

  it("S10/S11 is closed to anonymous, garbage and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    const b = await makeTerm(v, "b");
    const url = `/admin/taxonomies/${v.id}/terms/reorder`;
    const body = { orderedTermIds: [b.id, a.id] };
    const before = await orderRows(v.id);

    expectError(await patch({}, url, body), 401);
    expectError(await patch(GARBAGE, url, body), 401);
    expectError(await patch(await otherAdmin(), url, body), 403);
    expect(await orderRows(v.id)).toEqual(before);
  });

  it("S12 refuses a SUBSET of the siblings rather than leaving two of them tied (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    const b = await makeTerm(v, "b");
    const c = await makeTerm(v, "c");
    const url = `/admin/taxonomies/${v.id}/terms/reorder`;
    await patch(H, url, { orderedTermIds: [c.id, b.id, a.id] });

    // It used to answer 200 and leave a:0 c:0 b:1, so the public tree read
    // a, c, b — `c` silently moved from last to middle, and nothing said so.
    expectError(await patch(H, url, { orderedTermIds: [a.id, b.id] }), 400, "BAD_REQUEST");
    expect(await publicNames(v.key)).toEqual(["c", "b", "a"]);
  });

  it("S13 refuses a DUPLICATED id rather than reordering differently from the request (#881)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const a = await makeTerm(v, "a");
    const b = await makeTerm(v, "b");
    await makeTerm(v, "c");
    const url = `/admin/taxonomies/${v.id}/terms/reorder`;

    // It used to answer 200, and "a first" put a second.
    expectError(await patch(H, url, { orderedTermIds: [a.id, a.id, b.id] }), 400, "BAD_REQUEST");
    // The level is untouched, which is the half a status code alone cannot show.
    expect(await publicNames(v.key)).toEqual(["a", "b", "c"]);
  });
});

describe("PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale} — the round-trip is not in the response", () => {
  it("S1/S2/S3 stores both fields and the public tree serves them for that locale only", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const term = await makeTerm(v, "Watches");
    // Warm both locale caches before the write, so this is about the bust.
    expect(await publicNames(v.key)).toEqual(["Watches"]);
    expect(await publicNames(v.key, "?locale=fa")).toEqual(["Watches"]);

    const res = await put(H, `/admin/taxonomies/${v.id}/terms/${term.id}/translations/fa`, {
      name: "ساعت‌ها",
      description: "توضیح",
    });
    expect(res.statusCode).toBe(200);
    // 🔴 The response echoes the BASE term, not the translation. A test that
    // read it back from here would conclude nothing was written.
    expect(res.json().term.name).toBe("Watches");

    await expectPersisted(
      "translation",
      { entityId: term.id, field: "name", locale: "fa" },
      {
        value: "ساعت‌ها",
      },
    );
    await expectPersisted(
      "translation",
      { entityId: term.id, field: "description", locale: "fa" },
      {
        value: "توضیح",
      },
    );
    expect(await publicNames(v.key, "?locale=fa")).toEqual(["ساعت‌ها"]);
    // The base value is not overwritten, and its cache entry is separate.
    expect(await publicNames(v.key)).toEqual(["Watches"]);
  });

  it("S4 serves the localized term on the term PAGE too, the second cached surface", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const term = await makeTerm(v, "Watches");
    await put(H, `/admin/taxonomies/${v.id}/terms/${term.id}/translations/fa`, { name: "ساعت‌ها" });

    const page = await app.inject({
      method: "GET",
      url: `/taxonomies/${v.key}/terms/${term.slug}?locale=fa`,
    });
    expect(page.statusCode).toBe(200);
    expect(page.json().term.name).toBe("ساعت‌ها");
  });

  it("S5 falls back to the base value for a term nobody translated", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const done = await makeTerm(v, "Watches");
    await makeTerm(v, "Bags");
    await put(H, `/admin/taxonomies/${v.id}/terms/${done.id}/translations/fa`, { name: "ساعت‌ها" });

    // A half-translated vocabulary still renders — the M28 rule.
    expect((await publicNames(v.key, "?locale=fa")).sort()).toEqual(["Bags", "ساعت‌ها"].sort());
  });

  it("S6 writes one field without disturbing the other", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const term = await makeTerm(v, "Watches");
    const url = `/admin/taxonomies/${v.id}/terms/${term.id}/translations/fa`;

    await put(H, url, { name: "ساعت‌ها" });
    await put(H, url, { description: "توضیح" });
    await expectPersisted(
      "translation",
      { entityId: term.id, field: "name", locale: "fa" },
      {
        value: "ساعت‌ها",
      },
    );
    await expectRowCount("translation", { entityId: term.id, locale: "fa" }, 2);
  });

  it("S7/S8 refuses a locale the instance does not offer, and no-ops an empty body", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const v = await makeTaxonomy(H);
    const term = await makeTerm(v, "Watches");
    const base = `/admin/taxonomies/${v.id}/terms/${term.id}/translations`;

    const de = await put(H, `${base}/de`, { name: "Uhren" });
    expect(expectError(de, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty("locale");
    await expectRowCount("translation", { entityId: term.id }, 0);

    // Both fields are optional, so this is a 200 that stores nothing. Recorded
    // rather than filed: "clear the translation" has no other route today, and
    // inventing one from an empty body would be a surprising way to offer it.
    expect((await put(H, `${base}/fa`, {})).statusCode).toBe(200);
    await expectRowCount("translation", { entityId: term.id }, 0);
  });

  it("S9/S10/S11/S12 scopes the path, 404s ghosts, and is closed to the rest", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeTaxonomy(H);
    const b = await makeTaxonomy(H);
    const term = await makeTerm(a, "Watches");
    const url = `/admin/taxonomies/${a.id}/terms/${term.id}/translations/fa`;
    const body = { name: "ساعت‌ها" };

    expectError(
      await put(H, `/admin/taxonomies/${b.id}/terms/${term.id}/translations/fa`, body),
      404,
      "NOT_FOUND",
    );
    expectError(
      await put(H, `/admin/taxonomies/${a.id}/terms/${MISSING}/translations/fa`, body),
      404,
      "NOT_FOUND",
    );
    expectError(
      await put(H, `/admin/taxonomies/${MISSING}/terms/${term.id}/translations/fa`, body),
      404,
      "NOT_FOUND",
    );

    expectError(await put({}, url, body), 401);
    expectError(await put(GARBAGE, url, body), 401);
    expectError(await put(await otherAdmin(), url, body), 403);
    await expectRowCount("translation", { entityId: term.id }, 0);

    expectNoPii((await put(H, url, body)).json());
  });
});

describe("POST /admin/taxonomies/ — a vocabulary and its terms are the instance's to change (F-041)", () => {
  // A vocabulary and a term have no organisation: one row serves every
  // organisation of the instance. The rule is the one the content fields have:
  // acting in the root organisation, or holding the permission with `:all_orgs`.

  const unique = () => Math.random().toString(36).slice(2, 10);
  async function tenant(scope: "" | "@all_orgs" = "") {
    const { asOperatorIn } = await import("../../helpers/actors.js");
    const key = `org${unique()}`;
    const organization = await prisma.organization.create({ data: { key, name: "Tenant" } });
    return asOperatorIn(app, organization, [`taxonomy:manage${scope}` as "content:manage"]);
  }

  async function seeded() {
    const H: Headers = { cookie: (await asAdmin(app)).cookie };
    const vocab = await makeTaxonomy(H);
    const first = await makeTerm(vocab, "Shoes");
    const second = await makeTerm(vocab, "Boots");
    return { H, vocab, first, second };
  }

  type Seed = Awaited<ReturnType<typeof seeded>>;
  const ROUTES: ReadonlyArray<
    readonly [string, (headers: Headers, s: Seed) => ReturnType<typeof post>]
  > = [
    [
      "POST /admin/taxonomies",
      (h) => post(h, "/admin/taxonomies", { key: `t-${unique()}`, name: "Theirs" }),
    ],
    [
      "PATCH /admin/taxonomies/{id}",
      (h, s) => patch(h, `/admin/taxonomies/${s.vocab.id}`, { name: "Renamed" }),
    ],
    ["DELETE /admin/taxonomies/{id}", (h, s) => del(h, `/admin/taxonomies/${s.vocab.id}`)],
    [
      "POST /admin/taxonomies/{id}/terms",
      (h, s) =>
        post(h, `/admin/taxonomies/${s.vocab.id}/terms`, { name: "New", slug: `n-${unique()}` }),
    ],
    [
      "PATCH /admin/taxonomies/{id}/terms/{termId}",
      (h, s) =>
        patch(h, `/admin/taxonomies/${s.vocab.id}/terms/${s.first.id}`, { name: "Renamed" }),
    ],
    [
      "DELETE /admin/taxonomies/{id}/terms/{termId}",
      (h, s) => del(h, `/admin/taxonomies/${s.vocab.id}/terms/${s.first.id}`),
    ],
    [
      "PATCH /admin/taxonomies/{id}/terms/reorder",
      (h, s) =>
        patch(h, `/admin/taxonomies/${s.vocab.id}/terms/reorder`, {
          orderedTermIds: [s.second.id, s.first.id],
        }),
    ],
    [
      "PUT /admin/taxonomies/{id}/terms/{termId}/translations/{locale}",
      (h, s) =>
        put(h, `/admin/taxonomies/${s.vocab.id}/terms/${s.first.id}/translations/fa`, {
          name: "کفش",
        }),
    ],
  ];
  const rows = async () => ({
    taxonomies: await prisma.taxonomy.findMany({ orderBy: { key: "asc" } }),
    terms: await prisma.term.findMany({ orderBy: { slug: "asc" } }),
  });

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const s = await seeded();
      const before = await rows();
      const operator = await tenant();
      const res = await call(operator.headers, s);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe(
        "taxonomy.vocabularies_are_the_instances",
      );
      expect(await rows()).toEqual(before);
    },
  );

  it.each(ROUTES)(
    "lets the instance's operator on %s: acting in the root",
    async (_route, call) => {
      const s = await seeded();
      const res = await call(s.H, s);
      expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
    },
  );

  it("lets a tenant's operator holding the permission `:all_orgs` rename one", async () => {
    const s = await seeded();
    const supervisor = await tenant("@all_orgs");
    const res = await ROUTES[1]![1](supervisor.headers, s);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("taxonomy", { id: s.vocab.id }, { name: "Renamed" });
  });
});
