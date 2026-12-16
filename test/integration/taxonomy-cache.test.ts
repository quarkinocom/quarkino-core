import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// In-memory Redis stand-in supporting SCAN+DEL (the taxonomy cache busts by prefix).
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.7 — public taxonomy read caching (Redis) + ETag/304 + bust on admin write.

describe("public taxonomy cache (T13.7)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let taxId: string;
  let termId: string;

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
    fakeRedis.store.clear();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const tax = await prisma.taxonomy.create({ data: { key: "blog_category", name: "Category" } });
    taxId = tax.id;
    termId = (
      await prisma.term.create({
        data: { taxonomyId: taxId, name: "Guides", slug: "guides", path: "/", depth: 0 },
      })
    ).id;
  });

  const getTree = (headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: "/taxonomies/blog_category", headers });

  it("serves a second tree read from cache (stale until busted)", async () => {
    expect((await getTree()).json().terms[0].name).toBe("Guides");
    expect(fakeRedis.store.has("taxonomy:v1:blog_category:en")).toBe(true);

    // Mutate directly in the DB (bypasses the admin bust path) → still stale.
    await prisma.term.update({ where: { id: termId }, data: { name: "Changed" } });
    expect((await getTree()).json().terms[0].name).toBe("Guides");
  });

  it("caches term pages and busts every entry on an admin write", async () => {
    await getTree();
    await app.inject({ method: "GET", url: "/taxonomies/blog_category/terms/guides" });
    await app.inject({
      method: "GET",
      url: "/taxonomies/blog_category/terms/guides?includeSubtree=true",
    });
    expect(fakeRedis.store.has("taxonomy:v1:blog_category:en")).toBe(true);
    expect([...fakeRedis.store.keys()].some((k) => k.startsWith("term:v1:blog_category:"))).toBe(
      true,
    );

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${termId}`,
      headers: { cookie },
      payload: { name: "Handbooks" },
    });
    expect(patch.statusCode).toBe(200);

    // The whole taxonomy family (tree + all term pages) is gone.
    expect([...fakeRedis.store.keys()].filter((k) => k.includes("blog_category"))).toEqual([]);
    expect((await getTree()).json().terms[0].name).toBe("Handbooks");
  });

  it("supports ETag / 304, and the ETag changes when the taxonomy changes", async () => {
    const first = await getTree();
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    expect((await getTree({ "if-none-match": etag })).statusCode).toBe(304);

    await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${termId}`,
      headers: { cookie },
      payload: { name: "Atelier" },
    });
    const after = await getTree({ "if-none-match": etag });
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
  });
});
