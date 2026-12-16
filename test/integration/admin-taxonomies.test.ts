import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.2 — admin taxonomy CRUD.

describe("admin taxonomy CRUD (T13.2)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  const create = (payload: object) =>
    app.inject({ method: "POST", url: "/admin/taxonomies", headers: H(), payload });

  it("creates a taxonomy (201), rejects a duplicate key (409) and a malformed key (400)", async () => {
    const res = await create({ key: "blog_category", name: "Blog category" });
    expect(res.statusCode).toBe(201);
    expect(res.json().taxonomy).toMatchObject({ key: "blog_category", hierarchical: true });

    expect((await create({ key: "blog_category", name: "Dup" })).statusCode).toBe(409);
    expect((await create({ key: "Bad Key", name: "Bad" })).statusCode).toBe(400);
  });

  it("rejects unknown contentTypeKeys (400); accepts real ones", async () => {
    expect((await create({ key: "t1", name: "T", contentTypeKeys: ["ghost"] })).statusCode).toBe(
      400,
    );
    await prisma.contentType.create({
      data: { key: "blog-post", name: "Blog", kind: "COLLECTION" },
    });
    const ok = await create({ key: "t2", name: "T", contentTypeKeys: ["blog-post"] });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().taxonomy.contentTypeKeys).toEqual(["blog-post"]);
  });

  it("returns a taxonomy with its assembled term tree", async () => {
    const tax = await prisma.taxonomy.create({ data: { key: "cat", name: "Cat" } });
    const parent = await prisma.term.create({
      data: { taxonomyId: tax.id, name: "P", slug: "p", path: "/", depth: 0, sortOrder: 0 },
    });
    await prisma.term.create({
      data: {
        taxonomyId: tax.id,
        parentId: parent.id,
        name: "C",
        slug: "c",
        path: `/${parent.id}/`,
        depth: 1,
        sortOrder: 0,
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/taxonomies/${tax.id}`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    const tree = res.json().taxonomy.terms;
    expect(tree).toHaveLength(1);
    expect(tree[0].children[0].name).toBe("C");
  });

  it("lists, updates (key immutable), and deletes (cascading terms)", async () => {
    await create({ key: "footer_tag", name: "Footer tag" });
    const list = await app.inject({ method: "GET", url: "/admin/taxonomies", headers: H() });
    expect(list.json().taxonomies).toHaveLength(1);

    const tax = await prisma.taxonomy.findUniqueOrThrow({ where: { key: "footer_tag" } });
    await prisma.term.create({
      data: { taxonomyId: tax.id, name: "T", slug: "t", path: "/", depth: 0 },
    });

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${tax.id}`,
      headers: H(),
      payload: { name: "Tags", hierarchical: false, isActive: false },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().taxonomy).toMatchObject({
      name: "Tags",
      hierarchical: false,
      isActive: false,
      key: "footer_tag",
    });

    const del = await app.inject({
      method: "DELETE",
      url: `/admin/taxonomies/${tax.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    expect(await prisma.taxonomy.count()).toBe(0);
    expect(await prisma.term.count()).toBe(0);
  });

  it("404s an unknown taxonomy; audits mutations", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/admin/taxonomies/nope", headers: H() })).statusCode,
    ).toBe(404);

    const created = (await create({ key: "audited", name: "A" })).json().taxonomy;
    await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${created.id}`,
      headers: H(),
      payload: { name: "A2" },
    });
    await app.inject({ method: "DELETE", url: `/admin/taxonomies/${created.id}`, headers: H() });
    const actions = (await prisma.auditLog.findMany({ where: { targetType: "taxonomy" } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(["taxonomy.create", "taxonomy.update", "taxonomy.delete"]),
    );
  });

  it("guards the surface: 401 unauthenticated, 403 for a non-taxonomy admin (SUPPORT)", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/taxonomies" })).statusCode).toBe(401);
    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const cookie = `access_token=${app.jwt.sign({ userId: support.id })}`;
    expect(
      (await app.inject({ method: "GET", url: "/admin/taxonomies", headers: { cookie } }))
        .statusCode,
    ).toBe(403);
  });
});
