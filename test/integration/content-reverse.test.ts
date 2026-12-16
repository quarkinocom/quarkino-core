import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T14.2 — public reverse-resolution ("articles by this author").

describe("public reverse relations (T14.2)", () => {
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
    vi.clearAllMocks();
  });

  /** author (with a reverse relation) + blog-post type; 3 published + 1 draft article. */
  async function seed() {
    const authorType = await prisma.contentType.create({
      data: {
        key: "author",
        name: "Author",
        kind: "COLLECTION",
        config: {
          reverseRelations: [{ key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author" }],
        },
      },
    });
    const postType = await prisma.contentType.create({
      data: { key: "blog-post", name: "Blog post", kind: "COLLECTION" },
    });
    const author = await prisma.entry.create({
      data: {
        contentTypeId: authorType.id,
        title: "Jane",
        slug: "jane",
        data: {},
        status: "PUBLISHED",
        publishedAt: new Date("2026-01-01"),
      },
    });

    const mkArticle = async (slug: string, when: string | null) => {
      const article = await prisma.entry.create({
        data: {
          contentTypeId: postType.id,
          title: slug,
          slug,
          data: { author: author.id },
          status: when ? "PUBLISHED" : "DRAFT",
          publishedAt: when ? new Date(when) : null,
        },
      });
      await prisma.entryReference.create({
        data: { fromEntryId: article.id, toEntryId: author.id, fieldKey: "author", sortOrder: 0 },
      });
      return article;
    };
    await mkArticle("a1", "2026-02-01");
    await mkArticle("a2", "2026-02-02");
    await mkArticle("a3", "2026-02-03");
    await mkArticle("draft", null); // referrer but not published → never listed
    return { author };
  }

  const rev = (url: string) => app.inject({ method: "GET", url });

  it("lists only published referrers, newest-first, with a total", async () => {
    await seed();
    const res = await rev("/content/author/jane/reverse/articles");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.relationKey).toBe("articles");
    expect(body.total).toBe(3);
    expect(body.entries.map((e: { slug: string }) => e.slug)).toEqual(["a3", "a2", "a1"]);
    expect(body.entries[0]).toMatchObject({ type: "blog-post", slug: "a3", title: "a3" });
  });

  it("paginates and echoes page/pageSize/total", async () => {
    await seed();
    const p1 = (await rev("/content/author/jane/reverse/articles?page=1&pageSize=2")).json();
    expect(p1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(p1.entries.map((e: { slug: string }) => e.slug)).toEqual(["a3", "a2"]);
    const p2 = (await rev("/content/author/jane/reverse/articles?page=2&pageSize=2")).json();
    expect(p2.entries.map((e: { slug: string }) => e.slug)).toEqual(["a1"]);
  });

  it("404s an undeclared relation key", async () => {
    await seed();
    expect((await rev("/content/author/jane/reverse/ghost")).statusCode).toBe(404);
  });

  it("404s the reverse view of a draft or unknown target (no draft leak)", async () => {
    const { author } = await seed();
    await prisma.entry.update({ where: { id: author.id }, data: { status: "DRAFT" } });
    expect((await rev("/content/author/jane/reverse/articles")).statusCode).toBe(404);
    expect((await rev("/content/author/nobody/reverse/articles")).statusCode).toBe(404);
  });
});
