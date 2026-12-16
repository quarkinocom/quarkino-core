import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T13.8 — the milestone anchor: the whole taxonomy flow through HTTP only,
// admin authoring (vocabulary → 3-level tree → TAXONOMY field → assign) →
// public read (tree + term page + breadcrumb + facets + subtree) → reparent
// (path rebuild) → content-list filter.

describe("taxonomy — full flow (admin → public)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  it("builds a vocabulary + tree, classifies an entry, and serves the public reads", async () => {
    const H = { cookie };
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url, headers: H, payload });
    const patch = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url, headers: H, payload });
    const put = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PUT", url, headers: H, payload });
    const getJson = (url: string) => app.inject({ method: "GET", url }).then((r) => r.json());

    // 1. A routable content type (created first: `contentTypeKeys` must point at
    //    a real type).
    const type = (
      await post("/admin/content-types", {
        key: "blog-post",
        name: "Blog post",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;

    // 2. A hierarchical vocabulary that applies to `blog-post`.
    const tax = (
      await post("/admin/taxonomies", {
        key: "blog_category",
        name: "Blog category",
        hierarchical: true,
        contentTypeKeys: ["blog-post"],
      })
    ).json().taxonomy;
    const term = (url: string, payload: Record<string, unknown>) =>
      post(`/admin/taxonomies/${tax.id}/terms`, payload).then((r) => r.json().term);

    // 3. A 3-level tree: guides › visas › schengen, plus a sibling root housing,
    //    and a TAXONOMY field bound to the vocabulary.
    const guides = await term("t", { name: "Guides", slug: "guides" });
    const visas = await term("t", { name: "Visas", slug: "visas", parentId: guides.id });
    const schengen = await term("t", { name: "Schengen", slug: "schengen", parentId: visas.id });
    const housing = await term("t", { name: "Housing", slug: "housing" });
    expect(schengen.depth).toBe(2);

    const field = (
      await post("/admin/content-fields", {
        key: "category",
        label: "Category",
        type: "TAXONOMY",
        config: { taxonomyKey: "blog_category", multiple: true },
      })
    ).json().field;
    expect(
      (await post(`/admin/content-types/${type.id}/fields`, { fieldId: field.id })).statusCode,
    ).toBe(200);

    // 4. Author + publish an entry, then classify it under the leaf term.
    const entry = (
      await post("/admin/entries", {
        contentTypeId: type.id,
        title: "Schengen Guide",
        slug: "schengen-guide",
        data: {},
      })
    ).json().entry;
    expect((await post(`/admin/entries/${entry.id}/publish`, {})).json().entry.status).toBe(
      "PUBLISHED",
    );
    const assigned = await put(`/admin/entries/${entry.id}/terms`, { termIds: [schengen.id] });
    expect(assigned.statusCode).toBe(200);
    expect(assigned.json().termIds).toEqual([schengen.id]);

    // 5. Public tree: nested, ordered, with published facet counts on the leaf.
    const tree = await getJson("/taxonomies/blog_category");
    expect(tree.terms.map((t: { slug: string }) => t.slug)).toEqual(["guides", "housing"]);
    const guidesNode = tree.terms[0];
    expect(guidesNode.children[0].slug).toBe("visas");
    expect(guidesNode.children[0].children[0]).toMatchObject({ slug: "schengen", count: 1 });

    // 6. The leaf term page: breadcrumb (root→parent) + its published entry.
    const leaf = await getJson("/taxonomies/blog_category/terms/schengen");
    expect(leaf.breadcrumb.map((b: { slug: string }) => b.slug)).toEqual(["guides", "visas"]);
    expect(leaf.entries.map((e: { slug: string }) => e.slug)).toEqual(["schengen-guide"]);

    // 7. A parent alone lists nothing; includeSubtree pulls the descendant's entry.
    expect((await getJson("/taxonomies/blog_category/terms/guides")).entries).toHaveLength(0);
    const guidesSub = await getJson("/taxonomies/blog_category/terms/guides?includeSubtree=true");
    expect(guidesSub.entries.map((e: { slug: string }) => e.slug)).toEqual(["schengen-guide"]);

    // 8. Reparent visas (and its subtree) under housing → the leaf's breadcrumb
    //    is rebuilt from the materialized path.
    expect(
      (await patch(`/admin/taxonomies/${tax.id}/terms/${visas.id}`, { parentId: housing.id }))
        .statusCode,
    ).toBe(200);
    const movedLeaf = await getJson("/taxonomies/blog_category/terms/schengen");
    expect(movedLeaf.breadcrumb.map((b: { slug: string }) => b.slug)).toEqual(["housing", "visas"]);
    // guides no longer reaches the entry; housing now does.
    expect(
      (await getJson("/taxonomies/blog_category/terms/guides?includeSubtree=true")).entries,
    ).toHaveLength(0);
    expect(
      (await getJson("/taxonomies/blog_category/terms/housing?includeSubtree=true")).entries.map(
        (e: { slug: string }) => e.slug,
      ),
    ).toEqual(["schengen-guide"]);

    // 9. Content-list classification filter + entry.terms enrichment.
    const byTerm = await getJson("/content/blog-post?terms=schengen");
    expect(byTerm.entries.map((e: { slug: string }) => e.slug)).toEqual(["schengen-guide"]);
    expect(byTerm.entries[0].terms).toEqual([
      { taxonomy: "blog_category", name: "Schengen", slug: "schengen" },
    ]);
    // subtree filter on the new ancestor; the old ancestor now matches nothing.
    expect(
      (await getJson("/content/blog-post?terms=housing&includeSubtree=true")).entries,
    ).toHaveLength(1);
    expect(
      (await getJson("/content/blog-post?terms=guides&includeSubtree=true")).entries,
    ).toHaveLength(0);
  });
});
