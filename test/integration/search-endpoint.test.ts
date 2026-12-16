import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T17.4 — the unified public GET /search: ranked entries + terms, snippets,
// type filter, pagination, security scope (draft/noindex/non-searchable/inactive
// excluded), empty-q 400, injection safety, ETag.

async function makeField(key: string, type: "TEXT" | "TEXTAREA" = "TEXT") {
  return prisma.contentFieldDefinition.create({ data: { key, label: key, type } });
}

async function seedWorld() {
  const body = await makeField("body", "TEXTAREA");
  // A searchable content type + a non-searchable one.
  const article = await prisma.contentType.create({
    data: {
      key: "article",
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
      searchable: true,
      fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
    },
  });
  const landing = await prisma.contentType.create({
    data: {
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
      searchable: false, // deliberately excluded from global search
      fields: { create: [{ fieldId: body.id, sortOrder: 0 }] },
    },
  });

  const entry = (
    typeId: string,
    slug: string,
    title: string,
    data: Prisma.InputJsonObject,
    opts: { published?: boolean; seo?: unknown } = {},
  ) =>
    prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title,
        slug,
        status: opts.published === false ? "DRAFT" : "PUBLISHED",
        publishedAt: opts.published === false ? null : new Date(),
        data,
        seo: opts.seo === undefined ? undefined : (opts.seo as object),
      },
    });

  await entry(article.id, "sapphire-guide", "Sapphire guide", { body: "all about it" }); // title match
  await entry(article.id, "deep-blue", "Deep blue", { body: "the sapphire shimmer" }); // body match
  await entry(
    article.id,
    "noindexed",
    "Sapphire secret",
    { body: "hidden" },
    { seo: { noindex: true } },
  );
  await entry(article.id, "drafted", "Sapphire draft", { body: "wip" }, { published: false });
  await entry(landing.id, "promo", "Sapphire promo", { body: "landing" }); // non-searchable type

  // A taxonomy with an active + an inactive term, and an inactive taxonomy.
  const tax = await prisma.taxonomy.create({ data: { key: "gems", name: "Gems" } });
  await prisma.term.create({
    data: { taxonomyId: tax.id, name: "Sapphire", slug: "sapphire", description: "a blue gem" },
  });
  await prisma.term.create({
    data: { taxonomyId: tax.id, name: "Sapphire retired", slug: "sapphire-old", isActive: false },
  });
  const inactiveTax = await prisma.taxonomy.create({
    data: { key: "old", name: "Old", isActive: false },
  });
  await prisma.term.create({
    data: { taxonomyId: inactiveTax.id, name: "Sapphire archive", slug: "sap-arch" },
  });
}

describe("GET /search (T17.4)", () => {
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
    await seedWorld();
  });

  const search = (qs: string) => app.inject({ method: "GET", url: `/search?${qs}` });

  it("AC1+AC2: ranked mix of entries + terms, title match outranks body, with snippet", async () => {
    const res = await search("q=sapphire");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const slugs = body.results.map((r: { slug: string }) => r.slug);

    // Present: title entry, body entry, and the active term.
    expect(slugs).toContain("sapphire-guide");
    expect(slugs).toContain("deep-blue");
    expect(slugs).toContain("sapphire"); // the term

    // Excluded by scope.
    expect(slugs).not.toContain("noindexed");
    expect(slugs).not.toContain("drafted");
    expect(slugs).not.toContain("promo"); // non-searchable type
    expect(slugs).not.toContain("sapphire-old"); // inactive term
    expect(slugs).not.toContain("sap-arch"); // inactive taxonomy

    // Each result carries kind/slug/title/url/snippet.
    const first = body.results[0];
    expect(first).toHaveProperty("kind");
    expect(first).toHaveProperty("url");
    expect(first.snippet).toContain("<mark>");

    // A title match (weight A) ranks above a pure body match.
    const gi = slugs.indexOf("sapphire-guide");
    const bi = slugs.indexOf("deep-blue");
    expect(gi).toBeLessThan(bi);
  });

  it("AC3: ?types restricts entries; terms still appear", async () => {
    const res = await search("q=sapphire&types=article");
    const body = res.json();
    const kinds = new Set(body.results.map((r: { kind: string }) => r.kind));
    expect(kinds.has("entry")).toBe(true);
    expect(kinds.has("term")).toBe(true); // terms unaffected by types

    // A types filter naming only a non-searchable/unknown type yields no entries,
    // but the term still matches.
    const res2 = await search("q=sapphire&types=landing");
    const body2 = res2.json();
    expect(body2.results.every((r: { kind: string }) => r.kind === "term")).toBe(true);
  });

  it("AC4: pagination pages a stable ranked ordering with a correct total", async () => {
    const p1 = (await search("q=sapphire&page=1&pageSize=1")).json();
    const p2 = (await search("q=sapphire&page=2&pageSize=1")).json();
    expect(p1.total).toBeGreaterThanOrEqual(3);
    expect(p1.results).toHaveLength(1);
    expect(p1.pageSize).toBe(1);
    // Different pages return different rows.
    expect(p1.results[0].slug).not.toBe(p2.results[0].slug);
  });

  it("AC6: empty/whitespace q → 400; a no-match q → 200 empty", async () => {
    expect((await search("q=")).statusCode).toBe(400);
    expect((await search("q=%20%20")).statusCode).toBe(400);
    const none = await search("q=zzznomatchword");
    expect(none.statusCode).toBe(200);
    expect(none.json().results).toHaveLength(0);
    expect(none.json().total).toBe(0);
  });

  it("AC5: an injection-y q is safe (no error, no rows, table intact)", async () => {
    const res = await search(`q=${encodeURIComponent("') DROP TABLE entries; --")}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toHaveLength(0);
    expect(await prisma.entry.count()).toBeGreaterThan(0);
  });

  it("AC7: response is cacheable + ETagged, sets no cookie", async () => {
    const res = await search("q=sapphire");
    expect(res.headers["cache-control"]).toContain("public");
    expect(res.headers["etag"]).toBeTruthy();
    expect(res.headers["set-cookie"]).toBeUndefined();

    // Conditional GET → 304.
    const again = await app.inject({
      method: "GET",
      url: "/search?q=sapphire",
      headers: { "if-none-match": res.headers["etag"] as string },
    });
    expect(again.statusCode).toBe(304);
  });
});
