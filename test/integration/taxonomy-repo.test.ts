import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  ancestorsOf,
  assignTerms,
  childPathDepth,
  createTaxonomy,
  createTerm,
  deleteTaxonomy,
  deleteTerm,
  descendantsOf,
  facetCounts,
  findTermBySlug,
  listTerms,
  reorderTerms,
  termsForEntries,
  unassignTerms,
} from "../../src/repositories/taxonomy/taxonomy.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// A taxonomy or term write states its event, and the event catalogue is the modules': this
// file calls the repository with no app, so it composes them (M76 D76.4).
await composeFirstParty();

// T13.1 — taxonomy repository against real Postgres: tree/materialized-path,
// cascades, set-null, idempotent assignment, batch resolve, facet counts.

async function makeAsset() {
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: `media/${Math.random().toString(36).slice(2)}.png`,
      mimeType: "image/png",
      sizeBytes: 10,
      originalName: "x.png",
      checksum: Math.random().toString(36).slice(2),
    },
  });
}

async function makeEntry(status: "DRAFT" | "PUBLISHED", slug: string) {
  const ct = await prisma.contentType.create({
    data: { key: `t_${Math.random().toString(36).slice(2)}`, name: "T", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: { contentTypeId: ct.id, title: slug, slug, data: {}, status },
  });
}

describe("taxonomy repository (T13.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("builds a 3-level tree with correct materialized path + depth", async () => {
    const tax = await createTaxonomy({ key: "blog_category", name: "Blog category" });
    const root = await createTerm({ taxonomyId: tax.id, name: "Guides", slug: "guides" });
    const child = await createTerm({
      taxonomyId: tax.id,
      name: "Visas",
      slug: "visas",
      parentId: root.id,
    });
    const leaf = await createTerm({
      taxonomyId: tax.id,
      name: "Work visa",
      slug: "work-visa",
      parentId: child.id,
    });

    expect(root).toMatchObject({ path: "/", depth: 0 });
    expect(child).toMatchObject({ path: `/${root.id}/`, depth: 1 });
    expect(leaf).toMatchObject({ path: `/${root.id}/${child.id}/`, depth: 2 });
    expect(childPathDepth(child)).toEqual({ path: `/${root.id}/${child.id}/`, depth: 2 });
  });

  it("resolves descendants (path LIKE) and ancestors (from path)", async () => {
    const tax = await createTaxonomy({ key: "cat", name: "Cat" });
    const a = await createTerm({ taxonomyId: tax.id, name: "A", slug: "a" });
    const b = await createTerm({ taxonomyId: tax.id, name: "B", slug: "b", parentId: a.id });
    const c = await createTerm({ taxonomyId: tax.id, name: "C", slug: "c", parentId: b.id });
    const sibling = await createTerm({ taxonomyId: tax.id, name: "Sib", slug: "sib" });

    const desc = await descendantsOf(a);
    expect(desc.map((t) => t.id).sort()).toEqual([b.id, c.id].sort());
    expect(desc.some((t) => t.id === sibling.id)).toBe(false);

    const anc = await ancestorsOf(c);
    expect(anc.map((t) => t.id)).toEqual([a.id, b.id]); // root → parent order
    expect(await ancestorsOf(a)).toEqual([]);
  });

  it("enforces slug uniqueness per taxonomy (not across taxonomies)", async () => {
    const t1 = await createTaxonomy({ key: "one", name: "One" });
    const t2 = await createTaxonomy({ key: "two", name: "Two" });
    await createTerm({ taxonomyId: t1.id, name: "News", slug: "news" });
    await expect(createTerm({ taxonomyId: t1.id, name: "News 2", slug: "news" })).rejects.toThrow();
    // same slug is fine in a different taxonomy
    const ok = await createTerm({ taxonomyId: t2.id, name: "News", slug: "news" });
    expect(ok.slug).toBe("news");
    expect((await findTermBySlug(t2.id, "news"))?.id).toBe(ok.id);
  });

  it("cascades deletes and set-nulls the term image", async () => {
    const tax = await createTaxonomy({ key: "c", name: "C" });
    const asset = await makeAsset();
    const parent = await createTerm({ taxonomyId: tax.id, name: "P", slug: "p" });
    const child = await createTerm({
      taxonomyId: tax.id,
      name: "Ch",
      slug: "ch",
      parentId: parent.id,
      imageAssetId: asset.id,
    });
    const entry = await makeEntry("PUBLISHED", "e1");
    await assignTerms(entry.id, [child.id]);

    // asset delete → set-null
    await prisma.asset.delete({ where: { id: asset.id } });
    expect((await prisma.term.findUnique({ where: { id: child.id } }))?.imageAssetId).toBeNull();

    // parent delete → subtree + EntryTerm gone
    await deleteTerm(parent.id);
    expect(await prisma.term.findUnique({ where: { id: child.id } })).toBeNull();
    expect(await prisma.entryTerm.count({ where: { entryId: entry.id } })).toBe(0);

    // taxonomy delete cascades everything
    await createTerm({ taxonomyId: tax.id, name: "Q", slug: "q" });
    await deleteTaxonomy(tax.id);
    expect(await prisma.term.count({ where: { taxonomyId: tax.id } })).toBe(0);
  });

  it("assigns terms idempotently and resolves terms for many entries in one query", async () => {
    const tax = await createTaxonomy({ key: "k", name: "K" });
    const t1 = await createTerm({ taxonomyId: tax.id, name: "T1", slug: "t1" });
    const t2 = await createTerm({ taxonomyId: tax.id, name: "T2", slug: "t2" });
    const e1 = await makeEntry("PUBLISHED", "x1");
    const e2 = await makeEntry("PUBLISHED", "x2");

    await assignTerms(e1.id, [t1.id, t2.id]);
    await assignTerms(e1.id, [t1.id]); // idempotent (unique index)
    await assignTerms(e2.id, [t1.id]);
    expect(await prisma.entryTerm.count({ where: { entryId: e1.id } })).toBe(2);

    const resolved = await termsForEntries([e1.id, e2.id]);
    expect(resolved).toHaveLength(3);
    expect(resolved.every((r) => r.term)).toBe(true);

    await unassignTerms(e1.id, [t2.id]);
    expect(await prisma.entryTerm.count({ where: { entryId: e1.id } })).toBe(1);
  });

  it("facet counts count only published, non-deleted entries", async () => {
    const tax = await createTaxonomy({ key: "f", name: "F" });
    const term = await createTerm({ taxonomyId: tax.id, name: "News", slug: "news" });
    const pub = await makeEntry("PUBLISHED", "p");
    const draft = await makeEntry("DRAFT", "d");
    await assignTerms(pub.id, [term.id]);
    await assignTerms(draft.id, [term.id]);

    expect((await facetCounts(tax.id, true, null)).get(term.id)).toBe(1); // only published
    expect((await facetCounts(tax.id, false, null)).get(term.id)).toBe(2); // both
  });

  it("reorders siblings transactionally, scoped to the taxonomy", async () => {
    const tax = await createTaxonomy({ key: "r", name: "R" });
    // 🔴 #881: `sortOrder` is no longer an input here. The create appends, so
    // these two ARE 0 and 1 without being told — which the next line asserts,
    // because a test that only reorders cannot tell an appended index from the
    // column default that used to tie every sibling at 0.
    const a = await createTerm({ taxonomyId: tax.id, name: "A", slug: "a" });
    const b = await createTerm({ taxonomyId: tax.id, name: "B", slug: "b" });
    expect([a.sortOrder, b.sortOrder]).toEqual([0, 1]);

    await reorderTerms(tax.id, null, [b.id, a.id]);
    const rows = await listTerms(tax.id);
    const byId = new Map(rows.map((t) => [t.id, t.sortOrder]));
    expect(byId.get(b.id)).toBe(0);
    expect(byId.get(a.id)).toBe(1);

    // 🔴 #975: the parent is an argument now, because the guard reads the
    // sibling set in the transaction that renumbers rather than trusting one the
    // service read a statement earlier. A subset is refused, not applied.
    await expect(reorderTerms(tax.id, null, [a.id])).rejects.toMatchObject({
      messageKey: "term.reorder_siblings",
    });
    expect((await listTerms(tax.id)).find((t) => t.id === b.id)?.sortOrder).toBe(0);
  });
});
