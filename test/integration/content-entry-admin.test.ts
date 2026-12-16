import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");

// T1.5 — admin entry authoring (e2e via app.inject).

describe("admin content entries", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let landingId: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminId = admin.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    // A "landing" type with a required headline + an optional self-reference.
    const type = await createContentType({ key: "landing", name: "Landing", kind: "COLLECTION" });
    landingId = type.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const related = await createContentField({
      key: "related",
      label: "Related",
      type: "REFERENCE",
      config: { refContentTypeKey: "landing" },
    });
    await attachField(type.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
    await attachField(type.id, {
      fieldId: related.id,
      sortOrder: 1,
      required: false,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const create = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/entries", headers: H(), payload });

  it("names the author beside the id, batched for the page (#545)", async () => {
    // The example the issue opens with: a blog post that says who published it
    // only as a cuid, so a panel needs one request per row and renders nothing.
    for (const title of ["One", "Two", "Three"]) {
      await create({
        contentTypeId: landingId,
        title,
        slug: title.toLowerCase(),
        data: { headline: "h" },
      });
    }
    const res = await app.inject({ method: "GET", url: "/admin/entries", headers: H() });
    expect(res.statusCode).toBe(200);
    for (const entry of res.json().entries) {
      expect(entry.authorId).toBe(adminId); // the id STAYS — additive
      expect(entry.author).toMatchObject({ id: adminId, deleted: false });
      expect(entry.author.displayName).not.toBe(entry.authorId);
      expect(entry.author.displayName).not.toBe("");
    }
  });

  it("an entry with no author reports null, not a tombstone (#545)", async () => {
    // Erasure DETACHES an entry's author (authorId -> null), unlike the audit
    // log which keeps its actor id. A detached entry has no author at all, and
    // saying "deleted account" would invent one.
    const made = (
      await create({
        contentTypeId: landingId,
        title: "Orphan",
        slug: "orphan",
        data: { headline: "h" },
      })
    ).json().entry;
    await prisma.entry.update({ where: { id: made.id }, data: { authorId: null } });

    const res = await app.inject({ method: "GET", url: `/admin/entries/${made.id}`, headers: H() });
    expect(res.json().entry.authorId).toBeNull();
    expect(res.json().entry.author).toBeNull();
  });

  // --- the list contract (#544 T544.3) --------------------------------------

  it("sorts by title, and page 2 continues page 1", async () => {
    for (const title of ["Delta", "Alpha", "Charlie", "Bravo"]) {
      await create({
        contentTypeId: landingId,
        title,
        slug: title.toLowerCase(),
        data: { headline: "h" },
      });
    }
    const url = (page: number) => `/admin/entries?sort=title&pageSize=2&page=${page}`;
    const p1 = await app.inject({ method: "GET", url: url(1), headers: H() });
    const p2 = await app.inject({ method: "GET", url: url(2), headers: H() });
    expect(p1.statusCode).toBe(200);
    const seen = [
      ...p1.json().entries.map((e: { title: string }) => e.title),
      ...p2.json().entries.map((e: { title: string }) => e.title),
    ];
    expect(seen).toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    expect(p1.json().total).toBe(4);
  });

  it("keeps the composite order it always had when nothing is asked for", async () => {
    // The repository ordered by sortOrder, then createdAt, then id. Adoption
    // reproduces that exactly — a client that has not changed sees no change.
    const a = (
      await create({ contentTypeId: landingId, title: "A", slug: "a", data: { headline: "h" } })
    ).json().entry;
    const b = (
      await create({ contentTypeId: landingId, title: "B", slug: "b", data: { headline: "h" } })
    ).json().entry;
    await prisma.entry.update({ where: { id: b.id }, data: { sortOrder: -1 } });

    const res = await app.inject({ method: "GET", url: "/admin/entries", headers: H() });
    // `b` sorts first on sortOrder despite being created second.
    expect(res.json().entries.map((e: { id: string }) => e.id)).toEqual([b.id, a.id]);
  });

  it("refuses a sort outside the allow-list", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/entries?sort=deletedAt",
      headers: H(),
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses `sort` combined with `q` rather than silently dropping one", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/admin/entries?q=home&sort=title",
      headers: H(),
    });
    expect(res.statusCode).toBe(400);
  });

  it("applies a date range in BOTH the plain and the `?q` branch", async () => {
    const old = (
      await create({
        contentTypeId: landingId,
        title: "Ancient",
        slug: "ancient",
        data: { headline: "h" },
      })
    ).json().entry;
    await prisma.entry.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-06-15T12:00:00Z") },
    });
    await create({
      contentTypeId: landingId,
      title: "Ancient too",
      slug: "ancient-2",
      data: { headline: "h" },
    });

    const plain = await app.inject({
      method: "GET",
      url: "/admin/entries?createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(plain.json().entries).toHaveLength(1);
    expect(plain.json().total).toBe(1);

    // The `?q` branch is raw SQL and used to drop predicates it was not given
    // explicitly — that is how the record-scope fragment was once lost. The
    // window must bound the search too.
    const searched = await app.inject({
      method: "GET",
      url: "/admin/entries?q=ancient&createdFrom=2020-01-01&createdTo=2021-01-01",
      headers: H(),
    });
    expect(searched.statusCode).toBe(200);
    expect(searched.json().total).toBe(1);
    expect(searched.json().entries.map((e: { id: string }) => e.id)).toEqual([old.id]);
  });

  it("401s without a token and 403s for a customer", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/entries" })).statusCode).toBe(401);
    const customer = await prisma.user.create({ data: { email: "c@example.com" } });
    const res = await app.inject({
      method: "GET",
      url: "/admin/entries",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customer.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("creates a DRAFT entry, normalizes the slug, and sets the author from the token", async () => {
    const res = await create({
      contentTypeId: landingId,
      title: "Home",
      slug: "Hello World",
      data: { headline: "Timeless" },
    });
    expect(res.statusCode).toBe(201);
    const entry = res.json().entry;
    expect(entry).toMatchObject({ status: "DRAFT", slug: "hello-world", authorId: adminId });
    expect(entry.data).toEqual({ headline: "Timeless", related: null });
  });

  it("validates SEO on write: persists a valid object, 422s an unknown/over-long field", async () => {
    const ok = await create({
      contentTypeId: landingId,
      title: "Home",
      slug: "seo-ok",
      data: { headline: "Timeless" },
      seo: { metaTitle: "Home · Demo Site", metaDescription: "Curated luxury", noindex: true },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().entry.seo).toMatchObject({ metaTitle: "Home · Demo Site", noindex: true });

    const badKey = await create({
      contentTypeId: landingId,
      title: "Bad",
      slug: "seo-bad",
      data: { headline: "x" },
      seo: { bogusField: "nope" },
    });
    expect(badKey.statusCode).toBe(422);
    expect(badKey.json().error.details.fields.bogusField).toMatch(/unknown/i);

    const tooLong = await create({
      contentTypeId: landingId,
      title: "Bad2",
      slug: "seo-bad2",
      data: { headline: "x" },
      seo: { metaTitle: "x".repeat(200) },
    });
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json().error.details.fields.metaTitle).toMatch(/at most/i);
  });

  it("rejects invalid data with 422 and a per-field error map, persisting nothing", async () => {
    const res = await create({
      contentTypeId: landingId,
      title: "Bad",
      slug: "bad",
      data: {}, // missing required headline
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields.headline).toMatch(/required/i);
    expect(await prisma.entry.count()).toBe(0);
  });

  it("refuses an author supplied in the body — the author is always the verified admin", async () => {
    const res = await create({
      contentTypeId: landingId,
      title: "Home",
      slug: "home",
      data: { headline: "x" },
      authorId: "someone-else",
    });
    // Until BUG-API-01 the stray `authorId` was stripped and the entry was
    // created as the admin, so an attempt to forge authorship looked like a
    // success. The author is still never taken from the body — the difference
    // is that the attempt is now reported.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details.fields).toHaveProperty("authorId");
    expect(await prisma.entry.findFirst({ where: { slug: "home" } })).toBeNull();
  });

  it("rejects a duplicate slug within the same type+locale (409)", async () => {
    await create({ contentTypeId: landingId, title: "A", slug: "home", data: { headline: "a" } });
    const dup = await create({
      contentTypeId: landingId,
      title: "B",
      slug: "home",
      data: { headline: "b" },
    });
    expect(dup.statusCode).toBe(409);
  });

  it("validates references: a missing target fails, a real one passes", async () => {
    const a = (
      await create({ contentTypeId: landingId, title: "A", slug: "a", data: { headline: "a" } })
    ).json().entry;

    const missing = await create({
      contentTypeId: landingId,
      title: "B",
      slug: "b",
      data: { headline: "b", related: "does-not-exist" },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.details.fields.related).toBeTruthy();

    const ok = await create({
      contentTypeId: landingId,
      title: "C",
      slug: "c",
      data: { headline: "c", related: a.id },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().entry.data.related).toBe(a.id);
  });

  it("publishes and unpublishes, flipping status and publishedAt", async () => {
    const id = (
      await create({ contentTypeId: landingId, title: "P", slug: "p", data: { headline: "p" } })
    ).json().entry.id;

    const published = await app.inject({
      method: "POST",
      url: `/admin/entries/${id}/publish`,
      headers: H(),
    });
    expect(published.json().entry).toMatchObject({ status: "PUBLISHED" });
    expect(published.json().entry.publishedAt).toBeTruthy();

    const back = await app.inject({
      method: "POST",
      url: `/admin/entries/${id}/unpublish`,
      headers: H(),
    });
    expect(back.json().entry).toMatchObject({ status: "DRAFT", publishedAt: null });
  });

  it("soft-deletes: gone from list/get, and re-deleting 404s", async () => {
    const id = (
      await create({ contentTypeId: landingId, title: "X", slug: "x", data: { headline: "x" } })
    ).json().entry.id;

    expect(
      (await app.inject({ method: "DELETE", url: `/admin/entries/${id}`, headers: H() }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: `/admin/entries/${id}`, headers: H() })).statusCode,
    ).toBe(404);
    const list = await app.inject({ method: "GET", url: "/admin/entries", headers: H() });
    expect(list.json().total).toBe(0);
  });

  it("lists with status filter, search, and pagination", async () => {
    for (let i = 0; i < 3; i++) {
      const id = (
        await create({
          contentTypeId: landingId,
          title: `Post ${i}`,
          slug: `p${i}`,
          data: { headline: `h${i}` },
          sortOrder: i,
        })
      ).json().entry.id;
      if (i === 0) {
        await app.inject({ method: "POST", url: `/admin/entries/${id}/publish`, headers: H() });
      }
    }

    const published = await app.inject({
      method: "GET",
      url: "/admin/entries?status=PUBLISHED",
      headers: H(),
    });
    expect(published.json().total).toBe(1);

    const page = await app.inject({
      method: "GET",
      url: "/admin/entries?page=1&pageSize=2",
      headers: H(),
    });
    expect(page.json().entries).toHaveLength(2);
    expect(page.json().pageSize).toBe(2);

    // FTS (M17): ?q now searches title + field/body text (not slug substrings).
    // "h2" lives only in Post 2's `data.headline`, so it uniquely matches p2.
    const search = await app.inject({
      method: "GET",
      url: "/admin/entries?q=h2",
      headers: H(),
    });
    expect(search.json().entries.map((e: { slug: string }) => e.slug)).toEqual(["p2"]);
  });
});
