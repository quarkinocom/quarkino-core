import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.4 — term reorder + reparent (subtree materialized-path rebuild).

describe("admin term reorder + reparent (T13.4)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let taxId: string;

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
    taxId = (await prisma.taxonomy.create({ data: { key: "cat", name: "Cat" } })).id;
  });

  const H = () => ({ cookie });
  // 🔴 `sortOrder` is no longer an accepted create input (#881): the position is
  // assigned by the append and authored by the reorder, so a body carrying one
  // is refused by `additionalProperties: false`. These terms get 0,1,2 from the
  // order they are made in, which is what the old third argument was saying.
  const mkTerm = (name: string, slug: string, parentId: string | null) =>
    app
      .inject({
        method: "POST",
        url: `/admin/taxonomies/${taxId}/terms`,
        headers: H(),
        payload: { name, slug, parentId },
      })
      .then((r) => r.json().term);

  it("reorders root siblings", async () => {
    const a = await mkTerm("A", "a", null);
    const b = await mkTerm("B", "b", null);
    const c = await mkTerm("C", "c", null);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/reorder`,
      headers: H(),
      payload: { orderedTermIds: [c.id, a.id, b.id] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().taxonomy.terms.map((t: { name: string }) => t.name)).toEqual(["C", "A", "B"]);
  });

  it("rejects a reorder list with a foreign-parent id (400, atomic)", async () => {
    const a = await mkTerm("A", "a", null);
    const b = await mkTerm("B", "b", null);
    const p = await mkTerm("P", "p", null);
    const nested = await mkTerm("N", "n", p.id);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/reorder`,
      headers: H(),
      payload: { orderedTermIds: [b.id, a.id, nested.id] },
    });
    expect(res.statusCode).toBe(400);
    expect((await prisma.term.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(0);
  });

  it("reparents a subtree and rebuilds every descendant's path + depth", async () => {
    // a → a1 → a2 ; b is a root
    const a = await mkTerm("A", "a", null);
    const a1 = await mkTerm("A1", "a1", a.id);
    const a2 = await mkTerm("A2", "a2", a1.id);
    const b = await mkTerm("B", "b", null);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${a1.id}`,
      headers: H(),
      payload: { parentId: b.id },
    });
    expect(res.statusCode).toBe(200);

    const a1row = await prisma.term.findUniqueOrThrow({ where: { id: a1.id } });
    const a2row = await prisma.term.findUniqueOrThrow({ where: { id: a2.id } });
    expect(a1row).toMatchObject({ parentId: b.id, path: `/${b.id}/`, depth: 1 });
    // the descendant moved with it: path prefix + depth shifted
    expect(a2row).toMatchObject({ path: `/${b.id}/${a1.id}/`, depth: 2 });
  });

  it("rejects a reparent that forms a cycle or exceeds depth", async () => {
    const a = await mkTerm("A", "a", null);
    const a1 = await mkTerm("A1", "a1", a.id);
    // move A under its own descendant A1 → cycle
    const cycle = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${a.id}`,
      headers: H(),
      payload: { parentId: a1.id },
    });
    expect(cycle.statusCode).toBe(400);

    // build a chain to the depth-5 limit (D0..D5), then grafting even a single
    // leaf under the deepest node would land at depth 6 → 400.
    let parentId: string | null = null;
    let last = "";
    for (let d = 0; d <= 5; d += 1) {
      const t: { id: string } = await mkTerm(`D${d}`, `d${d}`, parentId);
      parentId = t.id;
      last = t.id;
    }
    const x = await mkTerm("X", "x", null);
    const tooDeep = await app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${x.id}`,
      headers: H(),
      payload: { parentId: last },
    });
    expect(tooDeep.statusCode).toBe(400);
  });
});
