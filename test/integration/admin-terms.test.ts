import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.3 — admin term CRUD + tree guards + path maintenance.

describe("admin term CRUD (T13.3)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let catId: string; // hierarchical
  let tagId: string; // flat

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
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    catId = (await prisma.taxonomy.create({ data: { key: "cat", name: "Cat" } })).id;
    tagId = (
      await prisma.taxonomy.create({ data: { key: "tag", name: "Tag", hierarchical: false } })
    ).id;
  });

  const H = () => ({ cookie });
  const post = (taxId: string, payload: object) =>
    app.inject({ method: "POST", url: `/admin/taxonomies/${taxId}/terms`, headers: H(), payload });

  it("creates a root + nested term with correct depth; rejects a foreign parent & over-depth", async () => {
    const root = await post(catId, { name: "Guides", slug: "guides" });
    expect(root.statusCode).toBe(201);
    expect(root.json().term.depth).toBe(0);
    const rootId = root.json().term.id;

    const child = await post(catId, { name: "Visas", slug: "visas", parentId: rootId });
    expect(child.statusCode).toBe(201);
    expect(child.json().term.depth).toBe(1);

    // a parent from another taxonomy → 400
    const other = await prisma.term.create({
      data: { taxonomyId: tagId, name: "x", slug: "x", path: "/", depth: 0 },
    });
    expect((await post(catId, { name: "Bad", slug: "bad", parentId: other.id })).statusCode).toBe(
      400,
    );

    // build to MAX depth then exceed
    let parentId = child.json().term.id;
    for (let d = 2; d <= 5; d += 1) {
      const r = await post(catId, { name: `L${d}`, slug: `l${d}`, parentId });
      expect(r.statusCode).toBe(201);
      parentId = r.json().term.id;
    }
    expect((await post(catId, { name: "Too", slug: "too", parentId })).statusCode).toBe(400);
  });

  it("a flat taxonomy forbids a parent (400)", async () => {
    const a = await post(tagId, { name: "News", slug: "news" });
    expect(a.statusCode).toBe(201);
    expect(
      (await post(tagId, { name: "Sub", slug: "sub", parentId: a.json().term.id })).statusCode,
    ).toBe(400);
  });

  it("enforces per-taxonomy slug uniqueness (409) and image rules", async () => {
    await post(catId, { name: "A", slug: "dup" });
    expect((await post(catId, { name: "B", slug: "dup" })).statusCode).toBe(409);

    // both image sources → 400; unknown asset → 400
    expect(
      (await post(catId, { name: "I", slug: "i", iconSlug: "star", imageAssetId: "a" })).statusCode,
    ).toBe(400);
    expect((await post(catId, { name: "I", slug: "i2", imageAssetId: "ghost" })).statusCode).toBe(
      400,
    );
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/i.png",
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "i.png",
        checksum: "c1",
      },
    });
    expect((await post(catId, { name: "I", slug: "i3", imageAssetId: asset.id })).statusCode).toBe(
      201,
    );
  });

  it("updates scalar fields, disables, and deletes (cascading subtree + assignments)", async () => {
    const parent = (await post(catId, { name: "P", slug: "p" })).json().term;
    const child = (await post(catId, { name: "C", slug: "c", parentId: parent.id })).json().term;
    // assign the child to an entry
    const ct = await prisma.contentType.create({
      data: { key: "bp", name: "BP", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: ct.id, title: "e", slug: "e", data: {}, status: "PUBLISHED" },
    });
    await prisma.entryTerm.create({ data: { entryId: entry.id, termId: child.id } });

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${catId}/terms/${child.id}`,
      headers: H(),
      payload: { name: "Child 2", isActive: false, metadata: { color: "red" } },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().term).toMatchObject({ name: "Child 2", isActive: false });

    const del = await app.inject({
      method: "DELETE",
      url: `/admin/taxonomies/${catId}/terms/${parent.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    expect(await prisma.term.findUnique({ where: { id: child.id } })).toBeNull();
    expect(await prisma.entryTerm.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it("404s a term outside the taxonomy; audits + guards RBAC", async () => {
    const foreign = await prisma.term.create({
      data: { taxonomyId: tagId, name: "F", slug: "f", path: "/", depth: 0 },
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/taxonomies/${catId}/terms/${foreign.id}`,
          headers: H(),
        })
      ).statusCode,
    ).toBe(404);

    const created = (await post(catId, { name: "Aud", slug: "aud" })).json().term;
    const actions = (await prisma.auditLog.findMany({ where: { targetType: "term" } })).map(
      (a) => a.action,
    );
    expect(actions).toContain("term.create");

    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const supCookie = `access_token=${app.jwt.sign({ userId: support.id })}`;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/taxonomies/${catId}/terms/${created.id}`,
          headers: { cookie: supCookie },
        })
      ).statusCode,
    ).toBe(403);
  });
});
