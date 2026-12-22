import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Round 2 of #13, taxonomies, terms and the caches that show them. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const cache = await import("../../src/lib/cache/content-page-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  cookie = (await asAdmin(app)).cookie;
});

const unique = () => Math.random().toString(36).slice(2, 10);
const call = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, payload });
const pub = (url: string) => app.inject({ method: "GET", url });

async function makeTaxonomy(key = "topic") {
  return prisma.taxonomy.create({ data: { key, name: key, hierarchical: true } });
}
async function makeTerm(
  taxonomyId: string,
  slug: string,
  parent?: { id: string; path: string; depth: number },
  extra: Record<string, unknown> = {},
) {
  // Through the endpoint, so the tree columns are the ones the API writes.
  const res = await call("POST", `/admin/taxonomies/${taxonomyId}/terms`, {
    name: slug,
    slug,
    ...(parent ? { parentId: parent.id } : {}),
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().term as { id: string; slug: string };
}
/** A routable type with a published entry classified under `termId`, its page cached. */
async function cachedPageUnder(termId: string) {
  const type = await prisma.contentType.create({
    data: { key: `article_${unique()}`, name: "Article", kind: "COLLECTION", isRoutable: true },
  });
  const entry = await prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "A",
      slug: "a",
      urlEncode: "a",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
  await prisma.entryTerm.create({ data: { entryId: entry.id, termId } });
  await getContentPage(type.key, "a", {});
  const gone = async () => {
    const page = await cache.getCachedPage(type.key, "a", "en");
    return page === null || page.stale === true;
  };
  expect(await gone(), "cached before the write").toBe(false);
  return { type, entry, gone };
}

describe("DELETE /admin/taxonomies/{id} — F-364: what still names it", () => {
  it("🔴 F-364: refused with the counts while a field names the key or an entry holds its terms", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "travel");
    const field = await call("POST", "/admin/content-fields", {
      key: "topics",
      label: "Topics",
      type: "TAXONOMY",
      config: { taxonomyKey: "topic" },
    });
    expect(field.statusCode, field.body).toBe(201);
    const type = await prisma.contentType.create({
      data: { key: `t_${unique()}`, name: "T", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, slug: "e", title: "E", data: {} },
    });
    await prisma.entryTerm.create({ data: { entryId: entry.id, termId: term.id } });

    const res = await call("DELETE", `/admin/taxonomies/${tax.id}`);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("taxonomy.in_use");
    expect(res.json().error.message).toContain("Fields naming it: 1");
    expect(res.json().error.message).toContain("Entries holding its terms: 1");
    expect(await prisma.taxonomy.count({ where: { id: tax.id } })).toBe(1);

    // Cleared, it goes.
    await prisma.entryTerm.deleteMany();
    await prisma.contentFieldDefinition.deleteMany();
    expect((await call("DELETE", `/admin/taxonomies/${tax.id}`)).statusCode).toBe(204);
  });
});

describe("PATCH/DELETE /admin/taxonomies/{id} — F-365: composed pages", () => {
  it("🔴 F-365: updating or deleting a vocabulary refreshes the pages that show its terms", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "travel");
    const { gone, type } = await cachedPageUnder(term.id);
    const upd = await call("PATCH", `/admin/taxonomies/${tax.id}`, { name: "Topics" });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(await gone(), "an update left the cached page as it was").toBe(true);

    await cache.bustPages([cache.pageKey(type.key, "a", "en")]);
    await getContentPage(type.key, "a", {});
    expect(await gone()).toBe(false);
    const del = await call("DELETE", `/admin/taxonomies/${tax.id}`);
    expect(del.statusCode, del.body).toBe(409); // still classified: see F-364
    await prisma.entryTerm.deleteMany();
    expect((await call("DELETE", `/admin/taxonomies/${tax.id}`)).statusCode).toBe(204);
    expect(await gone(), "a delete left the cached page as it was").toBe(true);
  });
});

describe("entry writes — F-367: the cached tree and term pages", () => {
  it("🔴 F-367: publishing and unpublishing an entry changes the cached count and list", async () => {
    const tax = await makeTaxonomy();
    const term = await makeTerm(tax.id, "travel");
    const type = await prisma.contentType.create({
      data: { key: `post_${unique()}`, name: "Post", kind: "COLLECTION", isRoutable: true },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, slug: "p", title: "P", data: {}, status: "DRAFT" },
    });
    await prisma.entryTerm.create({ data: { entryId: entry.id, termId: term.id } });

    const page = async () => (await pub("/taxonomies/topic/terms/travel")).json();
    expect((await page()).total).toBe(0);
    expect((await call("POST", `/admin/entries/${entry.id}/publish`)).statusCode).toBe(200);
    expect((await page()).total, "the cached term page was served after a publish").toBe(1);
    expect((await call("POST", `/admin/entries/${entry.id}/unpublish`)).statusCode).toBe(200);
    expect((await page()).total, "…and after an unpublish").toBe(0);
  });
});

describe("PATCH /admin/taxonomies/{id}/terms/{termId} — F-368: move and update are one write", () => {
  it("🔴 F-368: a 409 on the slug leaves the term under its old parent, with the tree uncached-stale-free", async () => {
    const tax = await makeTaxonomy();
    const a = await makeTerm(tax.id, "a");
    const b = await makeTerm(tax.id, "b");
    const other = await makeTerm(tax.id, "taken");
    expect(other.slug).toBe("taken");
    const res = await call("PATCH", `/admin/taxonomies/${tax.id}/terms/${b.id}`, {
      parentId: a.id,
      slug: "taken",
    });
    expect(res.statusCode, res.body).toBe(409);
    const stored = await prisma.term.findUniqueOrThrow({ where: { id: b.id } });
    expect(stored.parentId, "the term was moved by a request that failed").toBeNull();
    expect(stored.depth).toBe(0);
    expect(stored.slug).toBe("b");
  });
});

describe("PATCH /admin/taxonomies/{id}/terms/{termId} — F-369: moves lock the tree they judge", () => {
  it("🔴 F-369: a move waits for the taxonomy row and judges the tree as it is then", async () => {
    const tax = await makeTaxonomy();
    const a = await makeTerm(tax.id, "a");
    const b = await makeTerm(tax.id, "b");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Another move, in flight: it holds the taxonomy row after making `b` a child of `a`.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "taxonomies" WHERE "id" = ${tax.id} FOR UPDATE`;
        await tx.term.update({
          where: { id: b.id },
          data: { parentId: a.id, path: `/${a.id}/`, depth: 1 },
        });
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    // `a` under `b` is a circle only once the other move has landed. Judged on rows
    // read before the lock, it is accepted; judged after, it is refused.
    const pending = call("PATCH", `/admin/taxonomies/${tax.id}/terms/${a.id}`, { parentId: b.id });
    await new Promise((r) => setTimeout(r, 400));
    expect(
      (await prisma.term.findUniqueOrThrow({ where: { id: a.id } })).parentId,
      "the move wrote while another move held the taxonomy",
    ).toBeNull();
    release();
    await holder;
    const res = await pending;
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.key).toBe("term.move_into_descendant");
  });
});

describe("GET /taxonomies/{key}/terms/{slug} — F-370: an inactive ancestor", () => {
  it("🔴 F-370: a term under an inactive ancestor is absent, and the subtree stops at it", async () => {
    const tax = await makeTaxonomy();
    const root = await makeTerm(tax.id, "root");
    const mid = await makeTerm(tax.id, "mid", root);
    const leaf = await makeTerm(tax.id, "leaf", mid);
    const sibling = await makeTerm(tax.id, "sibling", root);
    expect(sibling.slug).toBe("sibling");
    expect((await pub("/taxonomies/topic/terms/leaf")).statusCode).toBe(200);
    await call("PATCH", `/admin/taxonomies/${tax.id}/terms/${mid.id}`, { isActive: false });

    expect(
      (await pub("/taxonomies/topic/terms/leaf")).statusCode,
      "the leaf under a retired term",
    ).toBe(404);
    expect((await pub("/taxonomies/topic/terms/mid")).statusCode).toBe(404);

    // The subtree of the root leaves out everything below the retired term.
    const type = await prisma.contentType.create({
      data: { key: `post_${unique()}`, name: "Post", kind: "COLLECTION", isRoutable: true },
    });
    for (const [slug, term] of [
      ["on-leaf", leaf],
      ["on-sibling", sibling],
    ] as const) {
      const entry = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          slug,
          title: slug,
          data: {},
          status: "PUBLISHED",
          publishedAt: new Date(),
        },
      });
      await prisma.entryTerm.create({ data: { entryId: entry.id, termId: term.id } });
    }
    const page = (await pub("/taxonomies/topic/terms/root?includeSubtree=true")).json();
    expect(page.entries.map((e: { slug: string }) => e.slug)).toEqual(["on-sibling"]);
  });
});

describe("term writes — F-371: composed pages follow translations and cascades", () => {
  it("🔴 F-371: a translation, and every descendant a delete takes along, refresh the pages", async () => {
    const tax = await makeTaxonomy();
    const parent = await makeTerm(tax.id, "parent");
    const child = await makeTerm(tax.id, "child", parent);
    const { gone, type } = await cachedPageUnder(child.id);
    const tr = await call("PUT", `/admin/taxonomies/${tax.id}/terms/${child.id}/translations/fa`, {
      name: "فرزند",
    });
    expect(tr.statusCode, tr.body).toBe(200);
    expect(await gone(), "a translation left the cached page as it was").toBe(true);

    await cache.bustPages([cache.pageKey(type.key, "a", "en")]);
    await getContentPage(type.key, "a", {});
    expect(await gone()).toBe(false);
    const del = await call("DELETE", `/admin/taxonomies/${tax.id}/terms/${parent.id}`);
    expect(del.statusCode, del.body).toBe(204);
    expect(await gone(), "the page of a descendant's entry still shows it").toBe(true);
  });
});

describe("POST/PATCH/PUT .../terms — F-611: the answer's children", () => {
  it("🔴 F-611: update and translate answer the term's real children", async () => {
    const tax = await makeTaxonomy();
    const parent = await makeTerm(tax.id, "parent");
    await makeTerm(tax.id, "kid-one", parent);
    await makeTerm(tax.id, "kid-two", parent);
    const upd = await call("PATCH", `/admin/taxonomies/${tax.id}/terms/${parent.id}`, {
      name: "Parent!",
    });
    expect(upd.json().term.children.map((c: { slug: string }) => c.slug)).toEqual([
      "kid-one",
      "kid-two",
    ]);
    const tr = await call("PUT", `/admin/taxonomies/${tax.id}/terms/${parent.id}/translations/fa`, {
      name: "والد",
    });
    expect(tr.json().term.children).toHaveLength(2);
    const created = await makeTerm(tax.id, "fresh");
    const fresh = await call("GET", `/admin/taxonomies/${tax.id}`);
    expect(fresh.statusCode).toBe(200);
    expect(created.slug).toBe("fresh");
  });
});

describe("PUT /admin/entries/{id} — F-610: the refusal of foreign terms is localised", () => {
  it("F-610 (holds already, pinned): a term of another taxonomy is refused in the reader's language", async () => {
    const one = await makeTaxonomy("one");
    const two = await makeTaxonomy("two");
    const stranger = await makeTerm(two.id, "stranger");
    expect(one.key).toBe("one");
    const field = await call("POST", "/admin/content-fields", {
      key: "topics",
      label: "Topics",
      type: "TAXONOMY",
      config: { taxonomyKey: "one" },
    });
    const type = await call("POST", "/admin/content-types", {
      key: `art_${unique()}`,
      name: "Art",
      kind: "COLLECTION",
    });
    await call("POST", `/admin/content-types/${type.json().contentType.id}/fields`, {
      fieldId: field.json().field.id,
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie, "accept-language": "fa" },
      payload: {
        contentTypeId: type.json().contentType.id,
        title: "T",
        slug: "t",
        data: { topics: [stranger.id] },
      },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields[stranger.id]).toContain("one");
    expect(res.json().error.details.fields[stranger.id]).toMatch(/[\u0600-\u06FF]/);
  });
});
