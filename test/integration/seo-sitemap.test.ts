import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T8.5 — sitemap + robots data.

describe("sitemap + robots (T8.5)", () => {
  let app: FastifyInstance;
  let routableTypeId: string;
  let staticTypeId: string;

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
    const routable = await prisma.contentType.create({
      data: { key: "blog-post", name: "Blog post", kind: "COLLECTION", isRoutable: true },
    });
    routableTypeId = routable.id;
    // Not routable → never in the sitemap even when published.
    const staticType = await prisma.contentType.create({
      data: { key: "header", name: "Header", kind: "SINGLETON", isRoutable: false },
    });
    staticTypeId = staticType.id;
  });

  function entry(over: Record<string, unknown>) {
    return prisma.entry.create({
      data: {
        contentTypeId: routableTypeId,
        title: "T",
        slug: "s",
        status: "PUBLISHED",
        data: {},
        ...over,
      },
    });
  }

  it("lists published routable URLs and excludes draft, noindex, and non-routable", async () => {
    await entry({ slug: "published-one", status: "PUBLISHED" });
    await entry({ slug: "a-draft", status: "DRAFT" });
    await entry({ slug: "hidden", status: "PUBLISHED", seo: { noindex: true } });
    await entry({
      slug: "with-canonical",
      status: "PUBLISHED",
      seo: { canonicalPath: "/journal/x" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: staticTypeId,
        title: "H",
        slug: "header",
        status: "PUBLISHED",
        data: {},
      },
    });

    const res = await app.inject({ method: "GET", url: "/seo/sitemap" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    const locs = (res.json().urls as { loc: string; lastmod: string | null }[]).map((u) => u.loc);

    expect(locs).toContain("http://localhost:3000/published-one");
    expect(locs).toContain("http://localhost:3000/journal/x"); // canonicalPath wins
    expect(locs).not.toContain("http://localhost:3000/a-draft"); // draft
    expect(locs).not.toContain("http://localhost:3000/hidden"); // noindex
    expect(locs).not.toContain("http://localhost:3000/header"); // not routable
    // lastmod present.
    expect(res.json().urls[0].lastmod).toBeTruthy();
  });

  it("robots returns the disallow list + absolute sitemap URL (defaults when unset)", async () => {
    const res = await app.inject({ method: "GET", url: "/seo/robots" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // 🔴 This asserted `/sitemap.xml` — the value that 404s (#950). It was
    // written from the code rather than from what a crawler needs, so it pinned
    // the defect in place and turned the repair into a test failure. The
    // assertion that can tell right from wrong here is not a string at all: it
    // is fetching what this advertises, in `test/integration/sitemap.test.ts`.
    expect(body.sitemapUrl).toBe("http://localhost:3000/seo/sitemap.xml");
    expect(body.rules[0].userAgent).toBe("*");
    expect(body.rules[0].disallow).toContain("/admin");
    expect(body.rules[0].disallow).toContain("/checkout");
  });

  it("robots honours a configured disallow setting", async () => {
    await prisma.setting.create({
      data: {
        key: "robots_disallow",
        group: "seo",
        label: "Disallow",
        type: "TEXTAREA",
        value: "/private\n/beta",
      },
    });
    const body = (await app.inject({ method: "GET", url: "/seo/robots" })).json();
    expect(body.rules[0].disallow).toEqual(["/private", "/beta"]);
  });

  it("both endpoints are tokenless", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/seo/sitemap" })).headers["set-cookie"],
    ).toBeUndefined();
    expect(
      (await app.inject({ method: "GET", url: "/seo/robots" })).headers["set-cookie"],
    ).toBeUndefined();
  });
});
