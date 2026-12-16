import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { MAX_TERMS_PER_TAXONOMY } = await import("../../src/services/taxonomy/term-validation.js");

/**
 * T52.1 (#431) — the two term-tree guarantees that were implemented but never
 * declared. Everything else #431 asks for is covered elsewhere and named in the
 * merge request's evidence table; these two were not covered anywhere.
 *
 *   AC 2 — the cycle guard holds at ANY length. The existing coverage moved a
 *          term under its direct child, which a naive `parentId === id` check
 *          also refuses. A guard only the direct case exercises is a guard for
 *          the case nobody hits, so the depths are separate tests.
 *   AC 3 — deleting a term takes its whole subtree and the EntryTerm rows with
 *          it, at every level rather than one. That is D52.6, and it is written
 *          on `Term.parent` in the schema.
 */
describe("the term tree's declared guarantees (T52.1, #431)", () => {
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

  const mkTermRaw = (name: string, slug: string, parentId: string | null) =>
    app.inject({
      method: "POST",
      url: `/admin/taxonomies/${taxId}/terms`,
      headers: H(),
      payload: { name, slug, parentId },
    });

  const mkTerm = (name: string, slug: string, parentId: string | null) =>
    app
      .inject({
        method: "POST",
        url: `/admin/taxonomies/${taxId}/terms`,
        headers: H(),
        payload: { name, slug, parentId },
      })
      .then((r) => r.json().term as { id: string });

  const reparent = (termId: string, parentId: string | null) =>
    app.inject({
      method: "PATCH",
      url: `/admin/taxonomies/${taxId}/terms/${termId}`,
      headers: H(),
      payload: { parentId },
    });

  type Node = { id: string };

  /** D0 → D1 → D2 → D3, returned root-first. */
  async function chain(): Promise<[Node, Node, Node, Node]> {
    const built: Node[] = [];
    let parentId: string | null = null;
    for (let d = 0; d < 4; d += 1) {
      const t: Node = await mkTerm(`D${d}`, `d${d}`, parentId);
      built.push(t);
      parentId = t.id;
    }
    return built as [Node, Node, Node, Node];
  }

  // The message, not merely the status: a 400 alone cannot tell a cycle refusal
  // apart from the depth refusal that lives two lines away from it.
  const CYCLE = "Cannot move a term under its own descendant.";

  it("AC2 — a cycle is refused at depth 1", async () => {
    const [root, child] = await chain();
    const res = await reparent(root.id, child.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(CYCLE);
    // and the tree is untouched
    expect((await prisma.term.findUniqueOrThrow({ where: { id: root.id } })).parentId).toBeNull();
  });

  it("AC2 — a cycle is refused at depth 2", async () => {
    const [root, , grandchild] = await chain();
    const res = await reparent(root.id, grandchild.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(CYCLE);
  });

  it("AC2 — a cycle is refused at depth 3, the case a shallow check passes", async () => {
    const [root, , , greatGrandchild] = await chain();
    const res = await reparent(root.id, greatGrandchild.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(CYCLE);
  });

  it("AC2 — a cycle is refused at depth 3 from a MIDDLE node, not only from the root", async () => {
    // A1 under A3: the ancestor is not the root, so a check that only compares
    // against the root's path lets this through.
    const [, a1, , a3] = await chain();
    const res = await reparent(a1.id, a3.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(CYCLE);
  });

  it("AC2 — a term cannot be its own parent", async () => {
    const [root] = await chain();
    const res = await reparent(root.id, root.id);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(CYCLE);
  });

  it("AC2 — a legitimate move within the same tree is still accepted", async () => {
    // The negative tests above prove nothing on their own: a guard that refuses
    // every reparent would pass all five.
    const [root, a1, a2] = await chain();
    const res = await reparent(a2.id, root.id);
    expect(res.statusCode).toBe(200);
    expect(await prisma.term.findUniqueOrThrow({ where: { id: a2.id } })).toMatchObject({
      parentId: root.id,
      depth: 1,
    });
    expect((await prisma.term.findUniqueOrThrow({ where: { id: a1.id } })).parentId).toBe(root.id);
  });

  /**
   * #730 / #431 AC 7 — the tree read is bounded, and it is bounded on the
   * WRITE. The read stays whole because a tree is consumed whole; what cannot
   * happen is the taxonomy growing until the whole-tree response and its cache
   * value are the problem.
   */
  it("#730 — a taxonomy refuses the term that would cross the cap", async () => {
    // Filled directly rather than through the API: a thousand HTTP creates
    // would measure the endpoint's throughput and nothing else.
    await prisma.term.createMany({
      data: Array.from({ length: MAX_TERMS_PER_TAXONOMY }, (_, i) => ({
        taxonomyId: taxId,
        name: `T${i}`,
        slug: `t${i}`,
        path: "/",
        depth: 0,
        sortOrder: i,
      })),
    });
    expect(await prisma.term.count({ where: { taxonomyId: taxId } })).toBe(MAX_TERMS_PER_TAXONOMY);

    const refused = await mkTermRaw("One too many", "one-too-many", null);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error?.message ?? refused.json().message).toMatch(/1000/);
    expect(await prisma.term.count({ where: { taxonomyId: taxId } })).toBe(MAX_TERMS_PER_TAXONOMY);
  });

  it("#730 — and a taxonomy one short of it still accepts one", async () => {
    await prisma.term.createMany({
      data: Array.from({ length: MAX_TERMS_PER_TAXONOMY - 1 }, (_, i) => ({
        taxonomyId: taxId,
        name: `T${i}`,
        slug: `t${i}`,
        path: "/",
        depth: 0,
        sortOrder: i,
      })),
    });
    // Without this the case above would pass against a cap set anywhere at all,
    // including one that refuses every create.
    expect((await mkTermRaw("The last one", "the-last-one", null)).statusCode).toBe(201);
  });

  // --- the depth shift, which had no test of its own (#750) ----------------
  //
  // `reparentTerm` rewrites every descendant's path by prefix replacement and
  // shifts every descendant's depth by ONE delta — the moved term's. Until M54
  // borrowed the arithmetic for `Division`, nothing here exercised the shift:
  // the e2e flow moves a root's child under another ROOT, so the delta is zero
  // and a `depth` line that never changed could not have been wrong. The two
  // cases below give the delta both signs, and assert `path` and `depth`
  // TOGETHER, because the point is that they agree — reading only one of them
  // is the test that was already here.

  it("#750 — moving a subtree UP shifts every descendant's depth by the same delta", async () => {
    const [d0, d1, d2, d3] = await chain();
    // D2 sat at depth 2 carrying D3. Promoting it to a root is a delta of −2.
    expect((await reparent(d2.id, null)).statusCode).toBe(200);

    const rows = await prisma.term.findMany({
      where: { id: { in: [d2.id, d3.id] } },
      orderBy: { depth: "asc" },
    });
    expect(rows.map((r) => [r.path, r.depth])).toEqual([
      ["/", 0],
      [`/${d2.id}/`, 1],
    ]);

    // Nothing above the moved term moved with it.
    const above = await prisma.term.findMany({
      where: { id: { in: [d0.id, d1.id] } },
      orderBy: { depth: "asc" },
    });
    expect(above.map((r) => [r.path, r.depth])).toEqual([
      ["/", 0],
      [`/${d0.id}/`, 1],
    ]);
  });

  it("#750 — and DOWN, so the delta is exercised with both signs", async () => {
    const [d0, d1] = await chain();
    // A second root with one child, moved under D1 (depth 1): a delta of +2.
    const s0 = await mkTerm("S0", "s0", null);
    const s1 = await mkTerm("S1", "s1", s0.id);
    expect((await reparent(s0.id, d1.id)).statusCode).toBe(200);

    const rows = await prisma.term.findMany({
      where: { id: { in: [s0.id, s1.id] } },
      orderBy: { depth: "asc" },
    });
    // The path is the whole ancestor chain, not the new parent alone — which
    // is exactly what a `depth`-only assertion would not have noticed.
    expect(rows.map((r) => [r.path, r.depth])).toEqual([
      [`/${d0.id}/${d1.id}/`, 2],
      [`/${d0.id}/${d1.id}/${s0.id}/`, 3],
    ]);
  });

  it("AC3/D52.6 — a delete takes the whole subtree and every EntryTerm row with it", async () => {
    const [root, a1, a2, a3] = await chain();
    const ct = await prisma.contentType.create({
      data: { key: "bp", name: "BP", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: ct.id, title: "e", slug: "e", data: {}, status: "PUBLISHED" },
    });
    // An assignment at EVERY level, so a cascade that only reaches one is caught.
    for (const t of [root, a1, a2, a3]) {
      await prisma.entryTerm.create({ data: { entryId: entry.id, termId: t.id } });
    }
    // A sibling branch that must survive: "everything is gone" would pass a test
    // that only looks at the subtree.
    const survivor = await mkTerm("S", "s", null);
    await prisma.entryTerm.create({ data: { entryId: entry.id, termId: survivor.id } });

    const del = await app.inject({
      method: "DELETE",
      url: `/admin/taxonomies/${taxId}/terms/${root.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);

    const remaining = await prisma.term.findMany({ where: { taxonomyId: taxId } });
    expect(remaining.map((t) => t.id)).toEqual([survivor.id]);

    // Read the surviving rows, not their count: a count is the instrument that
    // cannot tell "the subtree's rows went" from "some rows went".
    const links = await prisma.entryTerm.findMany({ where: { entryId: entry.id } });
    expect(links.map((l) => l.termId)).toEqual([survivor.id]);
    // The entry itself is a classification's subject, not its property.
    expect(await prisma.entry.findUnique({ where: { id: entry.id } })).not.toBeNull();
  });

  it("AC8 — a taxonomy that nests nothing is exactly what it was before the tree existed", async () => {
    // #431 AC 8: adoption is invisible until somebody nests something. The tree
    // columns have to READ as absent for a flat vocabulary, not merely default
    // to something harmless.
    const flat = await prisma.taxonomy.create({
      data: { key: "tag", name: "Tag", hierarchical: false },
    });
    for (const slug of ["x", "y", "z"]) {
      const created = await app.inject({
        method: "POST",
        url: `/admin/taxonomies/${flat.id}/terms`,
        headers: H(),
        // The creates append in this loop's order (#881), which is what the
        // explicit `sortOrder: i` here used to say; it is no longer an input.
        payload: { name: slug.toUpperCase(), slug },
      });
      expect(created.statusCode).toBe(201);
    }
    const rows = await prisma.term.findMany({ where: { taxonomyId: flat.id } });
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({ parentId: null, path: "/", depth: 0 });
    }

    const res = await app.inject({ method: "GET", url: "/taxonomies/tag" });
    expect(res.statusCode).toBe(200);
    const terms = res.json().terms as { slug: string; children: unknown[] }[];
    expect(terms.map((t) => t.slug)).toEqual(["x", "y", "z"]);
    expect(terms.every((t) => t.children.length === 0)).toBe(true);
  });

  it("AC3 — deleting a leaf leaves its ancestors alone", async () => {
    const [root, a1, a2, a3] = await chain();
    const del = await app.inject({
      method: "DELETE",
      url: `/admin/taxonomies/${taxId}/terms/${a3.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    const remaining = await prisma.term.findMany({ where: { taxonomyId: taxId } });
    expect(remaining.map((t) => t.id).sort()).toEqual([root.id, a1.id, a2.id].sort());
  });
});
