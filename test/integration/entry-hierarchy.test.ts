import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => makeNotifyMock());
// What a move drops, watched (#1311): the real modules, with the three busts recorded.
const busts = vi.hoisted(() => ({
  redirects: 0,
  pages: [] as string[],
  dependencies: [] as string[],
}));
vi.mock("../../src/lib/cache/redirect-cache.js", async (original) => ({
  ...(await original<object>()),
  bustRedirects: vi.fn(() => {
    busts.redirects += 1;
    return Promise.resolve();
  }),
}));
vi.mock("../../src/services/content/content-page.service.js", async (original) => ({
  ...(await original<object>()),
  bustContentPagesForEntry: vi.fn((id: string) => {
    busts.pages.push(id);
    return Promise.resolve();
  }),
  bustPageDependency: vi.fn((kind: string, id: string) => {
    busts.dependencies.push(`${kind}:${id}`);
    return Promise.resolve(0);
  }),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ancestorsOf, descendantsOf, parentInLocale, composedPath } =
  await import("../../src/services/content/entry-hierarchy.service.js");
const { setEntryParent } = await import("../../src/services/content/entry-move.service.js");
const { deleteEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { softDeleteEntry } = await import("../../src/repositories/content/entry.repository.js");
const { getBreadcrumb } = await import("../../src/services/content/content-breadcrumb.service.js");
const { normalizeHierarchyConfig } =
  await import("../../src/models/content/content-relations.config.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * M44 T44.5 — the parent edge, its guards, the materialised path, and what a
 * delete does to the children.
 *
 * Scenarios (S1..S16):
 *   S1  a cycle is refused at TWO nodes
 *   S2  a cycle is refused at a LONG chain — the case a naive check passes
 *   S3  an entry set as its own parent is refused
 *   S4  a parent of another content type is refused
 *   S5  a parent in another locale is refused
 *   S6  a depth beyond the cap is refused, naming the cap
 *   S7  a type without a hierarchy refuses a parent outright
 *   S8  the cycle check does not degrade at the depth cap
 *   S9  ancestors and descendants are each ONE indexed query
 *   S10 moving a subtree rewrites every descendant's path, in one statement
 *   S11 breadcrumbs come from the tree and match the ancestor chain exactly
 *   S12 a flat type's breadcrumbs behave exactly as they did
 *   S13 deleting a parent REPARENTS its children to the grandparent (D44.2)
 *   S14 a root's children become roots, and the response says how many moved
 *   S15 a parent resolves to its sister in another locale
 *   S16 a missing sister truncates the chain rather than crossing locales
 */

async function makeType(key: string, hierarchy?: Record<string, unknown>) {
  return prisma.contentType.create({
    data: {
      key,
      name: key,
      kind: "COLLECTION",
      ...(hierarchy ? { config: { hierarchy: { ...normalizeHierarchyConfig(hierarchy) } } } : {}),
    },
  });
}

async function makeEntry(
  typeId: string,
  slug: string,
  opts: { locale?: string; groupId?: string } = {},
) {
  const locale = opts.locale ?? "en";
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      urlEncode: `${slug}-${locale}`,
      locale,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
      ...(opts.groupId ? { translationGroupId: opts.groupId } : {}),
    },
  });
}

/** A chain of `depth` entries, each the child of the last. Returns them root-first. */
async function makeChain(typeId: string, depth: number, prefix = "n") {
  const nodes = [];
  let parentId: string | null = null;
  for (let i = 0; i < depth; i += 1) {
    const node = await makeEntry(typeId, `${prefix}-${i}`);
    if (parentId) await setEntryParent(node.id, parentId, rootAccess());
    nodes.push(node);
    parentId = node.id;
  }
  return nodes;
}

beforeEach(async () => {
  await resetDatabase();
});

describe("T44.5a — the parent edge and its guards", () => {
  it("every new entry gets a root path, whoever inserted it", async () => {
    const type = await makeType("page", { enabled: true });
    const entry = await makeEntry(type.id, "root");
    // Inserted through Prisma directly, not through the admin service — the
    // trigger is what makes that safe.
    const reread = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reread.path).toBe(`/${entry.id}/`);
    expect(reread.depth).toBe(0);
  });

  it("S1/S2 — a cycle is refused at two nodes AND at a long chain", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 12 });
    const chain = await makeChain(type.id, 8);

    // Two nodes: the case every implementation gets right.
    await expect(setEntryParent(chain[0]!.id, chain[1]!.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_would_cycle",
    });
    // Eight nodes: the case a naive ancestor-equality check passes.
    await expect(setEntryParent(chain[0]!.id, chain[7]!.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_would_cycle",
    });
    // And a mid-chain node under its own grandchild.
    await expect(setEntryParent(chain[3]!.id, chain[6]!.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_would_cycle",
    });
  });

  it("S3 — an entry cannot be its own parent", async () => {
    const type = await makeType("page", { enabled: true });
    const entry = await makeEntry(type.id, "self");
    await expect(setEntryParent(entry.id, entry.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_is_self",
    });
  });

  it("S4/S5 — a parent of another type, or in another language, is refused", async () => {
    const pages = await makeType("page", { enabled: true });
    const articles = await makeType("article", { enabled: true });
    const child = await makeEntry(pages.id, "child");
    const wrongType = await makeEntry(articles.id, "other-type");
    const wrongLocale = await makeEntry(pages.id, "other-locale", { locale: "it" });

    await expect(setEntryParent(child.id, wrongType.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_wrong_type",
    });
    await expect(setEntryParent(child.id, wrongLocale.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_wrong_locale",
    });
  });

  it("S6/S8 — the depth cap is enforced, names itself, and the check does not degrade", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 4 });
    const chain = await makeChain(type.id, 4);
    const extra = await makeEntry(type.id, "one-too-far");

    // The refusal NAMES the cap, so an operator is told the number rather than
    // being left to guess it.
    await expect(setEntryParent(extra.id, chain[3]!.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.hierarchy_too_deep",
      messageParams: { max: 4 },
    });

    // The cycle check at the cap is still a prefix test, not a walk: it costs
    // the same at depth four as at depth one.
    const started = Date.now();
    await expect(setEntryParent(chain[0]!.id, chain[3]!.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.parent_would_cycle",
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("S7 — a type without a hierarchy refuses a parent outright", async () => {
    const type = await makeType("article");
    const parent = await makeEntry(type.id, "hub");
    const child = await makeEntry(type.id, "leaf");
    await expect(setEntryParent(child.id, parent.id, rootAccess())).rejects.toMatchObject({
      messageKey: "entry.hierarchy_not_enabled",
    });
  });

  it("refuses a hierarchy config that composes URLs with no hierarchy to compose from", () => {
    expect(() => normalizeHierarchyConfig({ composedUrls: true })).toThrow();
    expect(() => normalizeHierarchyConfig({ enabled: true, maxDepth: 0 })).toThrow();
  });
});

describe("T44.5b — the path, the queries it buys, and the breadcrumb", () => {
  it("S9 — ancestors and descendants are each one indexed query", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const chain = await makeChain(type.id, 5);

    const spy = vi.spyOn(prisma.entry, "findMany");
    const ancestors = await ancestorsOf(chain[4]!.id);
    // One `findMany` for the whole chain, whatever its depth. A per-level climb
    // would be four.
    expect(spy.mock.calls).toHaveLength(1);
    expect(ancestors.map((a) => a.id)).toEqual(chain.slice(0, 4).map((n) => n.id));

    spy.mockClear();
    const descendants = await descendantsOf(chain[0]!.id);
    expect(spy.mock.calls).toHaveLength(1);
    expect(descendants.map((d) => d.id)).toEqual(chain.slice(1).map((n) => n.id));
    spy.mockRestore();
  });

  it("S10 — moving a subtree rewrites every descendant, in one statement", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const chain = await makeChain(type.id, 4, "sub");
    const newHome = await makeEntry(type.id, "new-home");

    const spy = vi.spyOn(prisma, "$executeRaw");
    const result = await setEntryParent(chain[1]!.id, newHome.id, rootAccess());
    // The entry plus its two descendants.
    expect(result.moved).toBe(3);
    // ONE raw statement for the whole subtree — not one per node.
    expect(spy.mock.calls).toHaveLength(1);
    spy.mockRestore();

    const moved = await prisma.entry.findMany({
      where: { id: { in: chain.slice(1).map((n) => n.id) } },
      select: { id: true, path: true, depth: true },
    });
    for (const row of moved) {
      expect(row.path.startsWith(`/${newHome.id}/`), `${row.id} sits under the new home`).toBe(
        true,
      );
    }
    expect(moved.find((r) => r.id === chain[3]!.id)!.depth).toBe(3);
  });

  it("S11 — breadcrumbs come from the tree and match the ancestor chain exactly", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const chain = await makeChain(type.id, 3, "crumb");

    const { trail } = await getBreadcrumb("page", "crumb-2");
    expect(trail.map((n) => n.slug)).toEqual(["crumb-0", "crumb-1", "crumb-2"]);
    const ancestors = await ancestorsOf(chain[2]!.id);
    expect(trail.slice(0, -1).map((n) => n.slug)).toEqual(chain.slice(0, 2).map((n) => n.slug));
    expect(ancestors).toHaveLength(2);
  });

  it("S12 — a flat type's breadcrumbs behave exactly as they did", async () => {
    const type = await makeType("article");
    await makeEntry(type.id, "flat");
    const { trail } = await getBreadcrumb("article", "flat");
    expect(trail).toEqual([{ kind: "entry", key: "article", slug: "flat", title: "flat" }]);
  });

  it("an unpublished ancestor truncates the trail rather than naming itself", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const chain = await makeChain(type.id, 3, "draft");
    await prisma.entry.update({ where: { id: chain[0]!.id }, data: { status: "DRAFT" } });

    const { trail } = await getBreadcrumb("page", "draft-2");
    // Cut AT the draft, not emptied (F-396): the published parent below it stays.
    expect(trail.map((n) => n.slug)).toEqual(["draft-1", "draft-2"]);
  });

  it("composes a URL from the chain, and writes redirects when the chain moves", async () => {
    const type = await makeType("page", {
      enabled: true,
      maxDepth: 10,
      composedUrls: true,
    });
    const hub = await makeEntry(type.id, "hub");
    const section = await makeEntry(type.id, "section");
    const leaf = await makeEntry(type.id, "leaf");
    await setEntryParent(section.id, hub.id, rootAccess());
    await setEntryParent(leaf.id, section.id, rootAccess());

    expect(composedPath(["hub", "section"], "leaf")).toBe("/hub/section/leaf");

    const other = await makeEntry(type.id, "other-hub");
    const result = await setEntryParent(section.id, other.id, rootAccess());
    // The section AND the leaf both moved, so both get a redirect — which is
    // the descendant case D47.3 ordered these two milestones to cover.
    expect(result.redirects).toBe(2);

    const redirects = await prisma.redirect.findMany({ orderBy: { sourcePath: "asc" } });
    // Four rows, and the two that are not from this move are the point:
    // attaching the section to the hub in the first place ALSO changed a
    // composed URL, and M47's machinery has since COLLAPSED those rules onto
    // the newest path rather than leaving a two-hop chain. That is what
    // handing the moves to `recordPathMoves` buys instead of writing rows here.
    expect(redirects.map((r) => [r.sourcePath, r.target])).toEqual([
      ["/hub/section", "/other-hub/section"],
      ["/hub/section/leaf", "/other-hub/section/leaf"],
      ["/leaf", "/other-hub/section/leaf"],
      ["/section", "/other-hub/section"],
    ]);
  });

  it("🔴 a move drops what it made stale: the redirects, the entry's pages, each descendant's page (#1311)", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10, composedUrls: true });
    const hub = await makeEntry(type.id, "hub");
    const other = await makeEntry(type.id, "other-hub");
    const section = await makeEntry(type.id, "section");
    const leaf = await makeEntry(type.id, "leaf");
    await setEntryParent(section.id, hub.id, rootAccess());
    await setEntryParent(leaf.id, section.id, rootAccess());
    busts.redirects = 0;
    busts.pages.length = 0;
    busts.dependencies.length = 0;

    const moved = await setEntryParent(section.id, other.id, rootAccess());
    expect(moved.redirects).toBe(2);
    expect(busts.redirects).toBe(1);
    expect(busts.pages).toEqual([section.id]);
    expect(busts.dependencies).toEqual([`entry:${leaf.id}`]);

    // A call that moves nothing drops nothing.
    busts.redirects = 0;
    busts.pages.length = 0;
    busts.dependencies.length = 0;
    expect((await setEntryParent(section.id, other.id, rootAccess())).moved).toBe(0);
    expect(busts).toEqual({ redirects: 0, pages: [], dependencies: [] });
  });

  it("a move that writes no redirect leaves the redirect cache alone, and still drops the pages", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const hub = await makeEntry(type.id, "h");
    const child = await makeEntry(type.id, "c");
    busts.redirects = 0;
    busts.pages.length = 0;
    await setEntryParent(child.id, hub.id, rootAccess());
    expect(busts.redirects).toBe(0);
    expect(busts.pages).toEqual([child.id]);
  });

  it("a type that does NOT compose URLs writes no redirect when a parent moves", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const hub = await makeEntry(type.id, "h");
    const other = await makeEntry(type.id, "o");
    const child = await makeEntry(type.id, "c");
    await setEntryParent(child.id, hub.id, rootAccess());

    const result = await setEntryParent(child.id, other.id, rootAccess());
    expect(result.redirects).toBe(0);
    expect(await prisma.redirect.count()).toBe(0);
  });
});

describe("T44.5c — delete integrity and sister parents", () => {
  it("S13 — deleting a parent lifts its children to the grandparent, leaving no orphan", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const chain = await makeChain(type.id, 4, "del");

    const result = await deleteEntryForAdmin(chain[1]!.id, rootAccess());
    expect(result.reparented).toBe(1);

    const child = await prisma.entry.findUniqueOrThrow({ where: { id: chain[2]!.id } });
    expect(child.parentId).toBe(chain[0]!.id);
    expect(child.path).toBe(`/${chain[0]!.id}/${chain[2]!.id}/`);
    expect(child.depth).toBe(1);

    // The grandchild came with it, at the right depth and the right path.
    const grandchild = await prisma.entry.findUniqueOrThrow({ where: { id: chain[3]!.id } });
    expect(grandchild.path).toBe(`/${chain[0]!.id}/${chain[2]!.id}/${chain[3]!.id}/`);
    expect(grandchild.depth).toBe(2);

    // The orphan check, asked DIRECTLY rather than inferred from the delete
    // succeeding: no live row points at a parent that is gone.
    const orphans = await prisma.$queryRawUnsafe<{ count: number }[]>(`
      SELECT COUNT(*)::int AS count FROM entries c
      WHERE c.deleted_at IS NULL AND c.parent_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM entries p WHERE p.id = c.parent_id AND p.deleted_at IS NULL
        )
    `);
    expect(orphans[0]!.count).toBe(0);
  });

  it("S14 — a root's children become roots, and the response says how many moved", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const root = await makeEntry(type.id, "root");
    const a = await makeEntry(type.id, "a");
    const b = await makeEntry(type.id, "b");
    await setEntryParent(a.id, root.id, rootAccess());
    await setEntryParent(b.id, root.id, rootAccess());

    const result = await deleteEntryForAdmin(root.id, rootAccess());
    expect(result.reparented).toBe(2);

    for (const id of [a.id, b.id]) {
      const row = await prisma.entry.findUniqueOrThrow({ where: { id } });
      expect(row.parentId).toBeNull();
      expect(row.depth).toBe(0);
      expect(row.path).toBe(`/${id}/`);
    }
  });

  it("deleting a leaf restructures nothing and says so", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const entry = await makeEntry(type.id, "leaf");
    expect(await deleteEntryForAdmin(entry.id, rootAccess())).toEqual({ reparented: 0 });
  });

  it("S15 — a parent resolves to its sister in another locale", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const hubEn = await makeEntry(type.id, "hub", { locale: "en" });
    const hubIt = await makeEntry(type.id, "hub", {
      locale: "it",
      groupId: hubEn.translationGroupId,
    });
    const leafEn = await makeEntry(type.id, "leaf", { locale: "en" });
    await setEntryParent(leafEn.id, hubEn.id, rootAccess());

    expect((await parentInLocale(leafEn.id, "en"))!.id).toBe(hubEn.id);
    expect((await parentInLocale(leafEn.id, "it"))!.id).toBe(hubIt.id);
  });

  it("S16 — a missing sister truncates the chain rather than crossing locales", async () => {
    const type = await makeType("page", { enabled: true, maxDepth: 10 });
    const hubEn = await makeEntry(type.id, "hub", { locale: "en" });
    const leafEn = await makeEntry(type.id, "leaf", { locale: "en" });
    await setEntryParent(leafEn.id, hubEn.id, rootAccess());

    // No Italian hub exists. The answer is "nothing", never the English row —
    // a breadcrumb that mixed languages is worse than a short one.
    expect(await parentInLocale(leafEn.id, "it")).toBeNull();
  });
});

describe("a deleted entry leaves a record (#756)", () => {
  it("🔴 records the tombstone, and a repeated delete does not record it twice", async () => {
    // `deletedAt` is tracked WITH its values, and deleting a content entry left
    // no change record at all — so "who took this page down, and when" had no
    // answer. The second half matters as much: `softDeleteEntry` is idempotent
    // through its WHERE clause, and the capture has to inherit that rather than
    // accumulate history saying the same thing.
    const type = await makeType(`tomb_${Date.now()}`);
    const entry = await makeEntry(type.id, "tombstoned");

    await deleteEntryForAdmin(entry.id, rootAccess());

    const first = await prisma.changeRecord.findMany({
      where: { targetType: "entry", targetId: entry.id },
      include: { fields: true },
    });
    expect(first, "a delete left no trace").toHaveLength(1);
    const deletedAt = first[0]!.fields.find((f) => f.field === "deletedAt");
    expect(deletedAt, "deletedAt is tracked and must be in the record").toBeDefined();
    expect(deletedAt!.oldValue, "it was not deleted before").toBeNull();
    expect(deletedAt!.newValue, "…and it is now").not.toBeNull();

    // A second delete matches no row, so there is nothing new to say.
    await softDeleteEntry(entry.id);
    expect(
      await prisma.changeRecord.count({ where: { targetType: "entry", targetId: entry.id } }),
      "a repeated delete recorded a second tombstone",
    ).toBe(1);
  });
});
