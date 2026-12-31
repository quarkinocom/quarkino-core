import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The public taxonomy reads (T30.13) — the category tree a storefront renders
 * its facets from, and the term page behind every category URL.
 *
 * ## Two localization mechanisms, and only one of them is here
 *
 * A term's `name` is a translatable COLUMN: the base row holds one string and
 * `Translation` rows hold the rest, resolved per request with M28's
 * attribute-level fallback — requested locale, then the default locale, then the
 * base column, never blank. That is what AC 3's second half is about, and it is
 * the mechanism these tests drive.
 *
 * It is NOT the mechanism content entries use. An entry is a whole ROW per
 * locale and does not fall back at all (a locale nothing is published in is a
 * 404, not the English page). The two live one directory apart and behave
 * oppositely, which is why the untranslated term in S3 is asserted explicitly
 * rather than left to be inferred.
 *
 * ## Why the fixtures mint a fresh taxonomy key every time
 *
 * 🔴 Both endpoints cache in Redis — the tree by `(key, locale)` and the term
 * page by `(key, locale:slug:scope:page:size)` — and `resetDatabase` does not
 * flush either. Reusing one key would answer the next test from the previous
 * one's rows. Only an admin write busts these, which is
 * `test/integration/taxonomy-cache.test.ts`'s subject and not repeated here.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

let app: FastifyInstance;
let addresses = 0;
let currentIp = "10.33.0.1";
const ip = () => `10.33.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;
const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, remoteAddress: currentIp, headers });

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

interface Seeded {
  key: string;
  taxonomyId: string;
  root: { id: string; slug: string; path: string; depth: number };
  alpha: { id: string; slug: string };
  bravo: { id: string; slug: string };
  retired: { id: string; slug: string; path: string; depth: number };
  contentTypeId: string;
}

async function seed(opts: { hierarchical?: boolean; isActive?: boolean } = {}): Promise<Seeded> {
  const key = `cat-${uid()}`;
  const taxonomy = await prisma.taxonomy.create({
    data: {
      key,
      name: "Categories",
      isActive: opts.isActive ?? true,
      hierarchical: opts.hierarchical ?? true,
    },
  });
  /**
   * 🔴 `path` and `depth` are MATERIALIZED, and the reads use them rather than
   * `parentId`: `ancestorsOf` parses the breadcrumb out of `path`, and
   * `descendantsOf` matches on its prefix. A fixture that set only `parentId`
   * builds a tree the product's own writer would never produce — the children
   * still nest correctly in the tree read, which walks `parentId`, so the
   * breadcrumb and `includeSubtree` come back empty and nothing says why. Both
   * columns are maintained here for the same reason `reparentTerm` maintains
   * them in the service.
   */
  const term = async (
    name: string,
    sortOrder: number,
    parent?: { id: string; path: string; depth: number },
    isActive = true,
  ) =>
    prisma.term.create({
      data: {
        taxonomyId: taxonomy.id,
        name,
        slug: `${name.toLowerCase()}-${uid()}`,
        sortOrder,
        parentId: parent?.id ?? null,
        path: parent ? `${parent.path}${parent.id}/` : "/",
        depth: parent ? parent.depth + 1 : 0,
        isActive,
      },
    });

  const root = await term("Laptops", 0);
  // Created in REVERSE of the persisted order, so a handler that returned
  // creation order would be visibly wrong (AC 3's first half).
  const bravo = await term("Bravo", 1, root);
  const alpha = await term("Alpha", 0, root);
  const retired = await term("Retired", 2, root, false);

  const contentType = await prisma.contentType.create({
    data: { key: `prod-${uid()}`, name: "Prod", kind: "COLLECTION", isRoutable: true },
  });
  return {
    key,
    taxonomyId: taxonomy.id,
    root,
    alpha,
    bravo,
    retired,
    contentTypeId: contentType.id,
  };
}

async function attachEntry(
  s: Seeded,
  termId: string,
  title: string,
  opts: { published?: boolean } = {},
) {
  const published = opts.published ?? true;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: s.contentTypeId,
      title,
      slug: `${title.toLowerCase().replace(/\W+/g, "-")}-${uid()}`,
      data: {},
      status: published ? "PUBLISHED" : "DRAFT",
      publishedAt: published ? new Date() : null,
    },
  });
  await prisma.entryTerm.create({ data: { entryId: entry.id, termId } });
  return entry;
}

const translate = (entityId: string, field: string, locale: string, value: string) =>
  prisma.translation.create({ data: { entityType: "term", entityId, field, locale, value } });

interface TermNode {
  name: string;
  slug: string;
  count: number;
  icon: unknown;
  children: TermNode[];
}

describe("GET /taxonomies/{key} — the vocabulary and its active tree", () => {
  it("🔴 S1 AC3 — children come back in the PERSISTED sort order, not the order they were written", async () => {
    // AC 3's first half. The fixture creates Bravo before Alpha and gives Alpha
    // the lower `sortOrder`, so creation order and sort order disagree and the
    // assertion can fail.
    const s = await seed();
    const res = await get(`/taxonomies/${s.key}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { key: string; terms: TermNode[]; hierarchical: boolean };

    expect(body.key).toBe(s.key);
    expect(body.terms.map((t) => t.slug)).toEqual([s.root.slug]);
    expect(body.terms[0]!.children.map((c) => c.name)).toEqual(["Alpha", "Bravo"]);
  });

  it("S2 happy — a flat vocabulary answers with roots and says it is not hierarchical", async () => {
    const key = `tag-${uid()}`;
    const taxonomy = await prisma.taxonomy.create({
      data: { key, name: "Tags", hierarchical: false },
    });
    for (const [i, name] of ["Sale", "New"].entries()) {
      await prisma.term.create({
        data: {
          taxonomyId: taxonomy.id,
          name,
          slug: `${name.toLowerCase()}-${uid()}`,
          sortOrder: i,
        },
      });
    }
    const body = (await get(`/taxonomies/${key}`)).json() as {
      hierarchical: boolean;
      terms: TermNode[];
    };
    expect(body.hierarchical).toBe(false);
    expect(body.terms.map((t) => t.name)).toEqual(["Sale", "New"]);
  });

  it("🔴 S3 AC3 — a translated term answers in the locale and an untranslated one keeps its base name", async () => {
    // AC 3's second half, and both halves in one test on purpose. A tree where
    // everything is translated proves the lookup; a tree where nothing is proves
    // nothing at all. The interesting row is the one that has no `fa` — M28's
    // attribute-level fallback says it must come back as its base string, never
    // blank and never missing.
    const s = await seed();
    await translate(s.bravo.id, "name", "fa", "براوو");

    const en = (await get(`/taxonomies/${s.key}`)).json() as { terms: TermNode[] };
    expect(en.terms[0]!.children.map((c) => c.name)).toEqual(["Alpha", "Bravo"]);

    const fa = (await get(`/taxonomies/${s.key}?locale=fa`)).json() as { terms: TermNode[] };
    expect(fa.terms[0]!.children.map((c) => c.name)).toEqual(["Alpha", "براوو"]);
    expect(
      fa.terms[0]!.children.map((c) => c.slug),
      "a translation changes the name, never the address",
    ).toEqual(en.terms[0]!.children.map((c) => c.slug));
  });

  it("S4 — the locale can also be asked for by header, and lands on the same tree", async () => {
    // `?locale=` and `Accept-Language` are one negotiation with the query first;
    // asserted because the two paths reach `resolveRequestLocale` differently
    // and a route that read only `request.query.locale` would pass S3 and fail
    // every browser.
    const s = await seed();
    await translate(s.bravo.id, "name", "fa", "براوو");
    const byHeader = (await get(`/taxonomies/${s.key}`, { "accept-language": "fa" })).json() as {
      terms: TermNode[];
    };
    expect(byHeader.terms[0]!.children.map((c) => c.name)).toEqual(["Alpha", "براوو"]);
  });

  it("a term's picture comes in every size, in the tree and on its page; a private one is not named", async () => {
    const s = await seed();
    const [shown, hidden] = [
      await aPictureIn(ROOT_ORGANIZATION_ID),
      await aPictureIn(ROOT_ORGANIZATION_ID, true),
    ];
    await prisma.term.update({ where: { id: s.alpha.id }, data: { imageAssetId: shown } });
    await prisma.term.update({ where: { id: s.bravo.id }, data: { imageAssetId: hidden } });

    const tree = (await get(`/taxonomies/${s.key}`)).json() as { terms: TermNode[] };
    const page = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}`)).json() as {
      children: TermNode[];
    };
    for (const nodes of [tree.terms[0]!.children, page.children]) {
      expect(nodes.map((node) => node.icon)).toEqual([pictureAnswer(shown), null]);
    }
    const own = (await get(`/taxonomies/${s.key}/terms/${s.alpha.slug}`)).json() as {
      term: TermNode;
    };
    expect(own.term.icon).toEqual(pictureAnswer(shown));
  });

  it("S5 — a disabled term is absent from the tree, with its subtree", async () => {
    const s = await seed();
    await prisma.term.create({
      data: {
        taxonomyId: s.taxonomyId,
        name: "Under retired",
        slug: `ur-${uid()}`,
        parentId: s.retired.id,
        path: `${s.retired.path}${s.retired.id}/`,
        depth: s.retired.depth + 1,
        sortOrder: 0,
      },
    });
    const body = await get(`/taxonomies/${s.key}`);
    expect(body.body).not.toContain("Retired");
    expect(body.body, "a live child of a disabled term must not be promoted").not.toContain(
      "Under retired",
    );
  });

  it("S6 — the facet count describes published entries, and an unpublished one does not count", async () => {
    const s = await seed();
    await attachEntry(s, s.alpha.id, "Live one");
    await attachEntry(s, s.alpha.id, "Draft one", { published: false });

    const body = (await get(`/taxonomies/${s.key}`)).json() as { terms: TermNode[] };
    const alpha = body.terms[0]!.children.find((c) => c.slug === s.alpha.slug)!;
    expect(alpha.count, "the badge counts what a reader can actually open").toBe(1);
  });

  it("S7 notfound — an unknown key and an INACTIVE taxonomy are the same 404", async () => {
    const hidden = await seed({ isActive: false });
    const unknown = await get(`/taxonomies/${uid()}`);
    const inactive = await get(`/taxonomies/${hidden.key}`);
    expectError(unknown, 404, "NOT_FOUND");
    expectError(inactive, 404, "NOT_FOUND");
    expect(inactive.json()).toEqual(unknown.json());
    expect(inactive.body).not.toContain("Laptops");
  });

  it("S8 — the tree revalidates, is shared-cacheable, and each locale is its own representation", async () => {
    const s = await seed();
    await translate(s.bravo.id, "name", "fa", "براوو");

    const en = await get(`/taxonomies/${s.key}`);
    const etag = String(en.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(en.headers["cache-control"]).toBe("public, max-age=300");
    expect((await get(`/taxonomies/${s.key}`, { "if-none-match": etag })).statusCode).toBe(304);

    const fa = await get(`/taxonomies/${s.key}?locale=fa`);
    expect(
      String(fa.headers.etag),
      "two languages cannot share one validator — that is how a cache serves the wrong one",
    ).not.toBe(etag);
  });

  it("🔴 S9 pii — a term node is exactly seven fields and carries no row ids", async () => {
    const s = await seed();
    const body = (await get(`/taxonomies/${s.key}`)).json() as { terms: TermNode[] };
    const seen: string[][] = [];
    const walk = (nodes: TermNode[]) => {
      for (const node of nodes) {
        seen.push(Object.keys(node).sort());
        walk(node.children);
      }
    };
    walk(body.terms);
    expect(seen.length).toBeGreaterThan(1);
    for (const keys of seen) {
      expect(keys).toEqual([
        "children",
        "count",
        "description",
        "icon",
        "metadata",
        "name",
        "slug",
      ]);
    }
    const serialised = JSON.stringify(body);
    for (const id of [s.taxonomyId, s.root.id, s.alpha.id]) expect(serialised).not.toContain(id);
    expectNoPii(body);
  });
});

describe("GET /taxonomies/{key}/terms/{slug} — a term page", () => {
  it("S1 happy — the term, its active children and its published entries", async () => {
    const s = await seed();
    await attachEntry(s, s.root.id, "Root entry");

    const res = await get(`/taxonomies/${s.key}/terms/${s.root.slug}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      taxonomyKey: string;
      term: TermNode;
      breadcrumb: { slug: string }[];
      children: TermNode[];
      entries: { title: string }[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(body.taxonomyKey).toBe(s.key);
    expect(body.term.slug).toBe(s.root.slug);
    expect(body.children.map((c) => c.name)).toEqual(["Alpha", "Bravo"]);
    expect(body.entries.map((e) => e.title)).toEqual(["Root entry"]);
    expect(body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
  });

  it("S2 happy — a leaf answers with its breadcrumb and no children", async () => {
    const s = await seed();
    await attachEntry(s, s.alpha.id, "Alpha entry");

    const body = (await get(`/taxonomies/${s.key}/terms/${s.alpha.slug}`)).json() as {
      term: TermNode;
      breadcrumb: { slug: string; name: string }[];
      children: TermNode[];
      entries: { title: string }[];
    };
    expect(body.term.slug).toBe(s.alpha.slug);
    expect(body.children).toEqual([]);
    expect(
      body.breadcrumb.map((b) => b.slug),
      "the trail climbs to the root and does not include the term itself",
    ).toEqual([s.root.slug]);
    expect(body.entries.map((e) => e.title)).toEqual(["Alpha entry"]);
  });

  it("🔴 S3 — `includeSubtree` widens the set to the descendants, and only the ACTIVE ones", async () => {
    // Two claims, and the second is the one that can quietly be wrong: a subtree
    // walk that collected every descendant would pull in entries filed under a
    // term an operator has switched off.
    const s = await seed();
    await attachEntry(s, s.root.id, "On the root");
    await attachEntry(s, s.alpha.id, "Under alpha");
    await attachEntry(s, s.retired.id, "Under retired");

    const own = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}`)).json() as {
      entries: { title: string }[];
      total: number;
    };
    expect(own.entries.map((e) => e.title)).toEqual(["On the root"]);

    const subtree = (
      await get(`/taxonomies/${s.key}/terms/${s.root.slug}?includeSubtree=true`)
    ).json() as { entries: { title: string }[]; total: number };
    expect(subtree.entries.map((e) => e.title).sort()).toEqual(["On the root", "Under alpha"]);
    expect(subtree.total).toBe(2);
  });

  it("S4 list — the page bounds, and a page past the end is empty against the true total", async () => {
    const s = await seed();
    for (const n of ["A", "B", "C"]) await attachEntry(s, s.root.id, `Entry ${n}`);

    const first = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}?page=1&pageSize=2`)).json();
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.entries).toHaveLength(2);

    const second = (
      await get(`/taxonomies/${s.key}/terms/${s.root.slug}?page=2&pageSize=2`)
    ).json();
    expect(second.entries).toHaveLength(1);
    expect(
      [...first.entries, ...second.entries].map((e: { title: string }) => e.title).sort(),
      "the two pages must partition the set",
    ).toEqual(["Entry A", "Entry B", "Entry C"]);

    const past = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}?page=9&pageSize=2`)).json();
    expect(past.entries).toEqual([]);
    expect(past.total).toBe(3);
  });

  it("S5 validation — the page bounds are refused by name", async () => {
    const s = await seed();
    const base = `/taxonomies/${s.key}/terms/${s.root.slug}`;
    expectValidationError(await get(`${base}?page=0`), "page");
    expectValidationError(await get(`${base}?pageSize=101`), "pageSize");
    expectValidationError(await get(`${base}?includeSubtree=maybe`), "includeSubtree");
    expectValidationError(await get(`${base}?nope=1`), "nope");
  });

  it("S6 notfound — an unknown taxonomy, an unknown term and a DISABLED term are all 404", async () => {
    const s = await seed();
    expectError(await get(`/taxonomies/${uid()}/terms/${s.root.slug}`), 404, "NOT_FOUND");
    expectError(await get(`/taxonomies/${s.key}/terms/${uid()}`), 404, "NOT_FOUND");

    const disabled = await get(`/taxonomies/${s.key}/terms/${s.retired.slug}`);
    expectError(disabled, 404, "NOT_FOUND");
    expect(disabled.body).not.toContain("Retired");
  });

  it("🔴 S7 AC3 — the page is localized too, term, children and breadcrumb together", async () => {
    // The tree and the page localize through the same helper but hydrate three
    // different lists, and a page that translated its children while leaving its
    // own heading in English would look like a translation bug in the frontend.
    const s = await seed();
    await translate(s.root.id, "name", "fa", "لپ‌تاپ");
    await translate(s.bravo.id, "name", "fa", "براوو");

    const page = (await get(`/taxonomies/${s.key}/terms/${s.alpha.slug}?locale=fa`)).json() as {
      term: TermNode;
      breadcrumb: { name: string }[];
    };
    expect(page.breadcrumb.map((b) => b.name)).toEqual(["لپ‌تاپ"]);
    expect(page.term.name, "Alpha has no fa translation and keeps its base name").toBe("Alpha");

    const root = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}?locale=fa`)).json() as {
      term: TermNode;
      children: TermNode[];
    };
    expect(root.term.name).toBe("لپ‌تاپ");
    expect(root.children.map((c) => c.name)).toEqual(["Alpha", "براوو"]);
  });

  it("S8 — a draft entry never appears, and the total agrees with the page", async () => {
    const s = await seed();
    await attachEntry(s, s.root.id, "Published one");
    await attachEntry(s, s.root.id, "Draft one", { published: false });

    const body = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}`)).json() as {
      entries: { title: string }[];
      total: number;
    };
    expect(body.entries.map((e) => e.title)).toEqual(["Published one"]);
    expect(
      body.total,
      "a total that counted the draft would answer how many things you cannot see",
    ).toBe(1);
  });

  it("S9 — the page revalidates, and each option is its own representation", async () => {
    const s = await seed();
    await attachEntry(s, s.alpha.id, "Under alpha");
    const base = `/taxonomies/${s.key}/terms/${s.root.slug}`;

    const plain = await get(base);
    const etag = String(plain.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(plain.headers["cache-control"]).toBe("public, max-age=300");
    expect((await get(base, { "if-none-match": etag })).statusCode).toBe(304);
    expect(String((await get(`${base}?includeSubtree=true`)).headers.etag)).not.toBe(etag);
  });

  it("🔴 S10 pii — an entry summary is exactly four fields", async () => {
    // The rows behind these carry `data`, `status`, `publishedAt` and their
    // content type. `publicTermPageResponseSchema` is what keeps them out, so
    // the assertion is over the KEY SET — a check for one named field would go
    // green the day a different one leaked.
    const s = await seed();
    await attachEntry(s, s.root.id, "Root entry");
    const body = (await get(`/taxonomies/${s.key}/terms/${s.root.slug}`)).json() as {
      entries: Record<string, unknown>[];
    };
    expect(body.entries).toHaveLength(1);
    for (const entry of body.entries) {
      expect(Object.keys(entry).sort()).toEqual(["id", "slug", "title", "type"]);
    }
    expectNoPii(body);
  });
});
