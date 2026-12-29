import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { publishEntry, unpublishEntry, updateEntry, softDeleteEntry } =
  await import("../../src/repositories/content/entry.repository.js");

const {
  createCollection,
  updateCollectionScalars,
  deleteCollection,
  appendCollectionItem,
  removeCollectionItem,
  reorderCollectionItems,
} = await import("../../src/repositories/content/collection.repository.js");
const {
  createTaxonomy,
  updateTaxonomy,
  deleteTaxonomy,
  createTerm,
  updateTerm,
  deleteTerm,
  reorderTerms,
  reparentTerm,
} = await import("../../src/repositories/taxonomy/taxonomy.repository.js");
const {
  createMenu,
  updateMenu,
  deleteMenu,
  createMenuItem,
  updateMenuItem,
  moveMenuItem,
  deleteMenuItem,
  reorderItems,
} = await import("../../src/repositories/menu/menu.repository.js");

await composeFirstParty();

/**
 * The entry events a storefront rebuilds its pages on: published, unpublished,
 * updated and deleted, each with the page's address, each written by the
 * transaction that makes it true, and none for a draft that never had a page.
 */

const stated = (prefix = "content.entry.") =>
  prisma.domainEventOutbox
    .findMany({ where: { eventKey: { startsWith: prefix } }, orderBy: { occurredAt: "asc" } })
    .then((rows) => rows.map((row) => ({ key: row.eventKey, payload: row.payload })));

async function anEntry(slug = "first") {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: { contentTypeId: type.id, title: "First", slug, locale: "fa", data: {} },
  });
}

const addressOf = (entry: { id: string; organizationId: string }, slug = "first") => ({
  entryId: entry.id,
  organizationId: entry.organizationId,
  typeKey: "product",
  slug,
  entryLocale: "fa",
});

beforeEach(async () => {
  await resetDatabase();
});

describe("content.entry.published carries the page's address", () => {
  it("names the type key, the slug and the locale", async () => {
    const entry = await anEntry();
    await publishEntry(entry.id);
    expect(await stated()).toEqual([
      { key: "content.entry.published", payload: { ...addressOf(entry), republished: false } },
    ]);
  });
});

describe("content.entry.unpublished", () => {
  it("is stated when a live entry goes back to draft, and not for a draft unpublished again", async () => {
    const entry = await anEntry();
    await publishEntry(entry.id);
    await unpublishEntry(entry.id);
    await unpublishEntry(entry.id);
    expect((await stated()).map((row) => row.key)).toEqual([
      "content.entry.published",
      "content.entry.unpublished",
    ]);
    expect((await stated()).at(-1)!.payload).toEqual(addressOf(entry));
  });
});

describe("content.entry.updated", () => {
  it("is stated for a save of a live entry, with the slug it had when the save moved it", async () => {
    const entry = await anEntry();
    await publishEntry(entry.id);
    await updateEntry(entry.id, { title: "First, retitled" });
    await updateEntry(entry.id, { slug: "second" });
    const updates = (await stated()).filter((row) => row.key === "content.entry.updated");
    expect(updates).toEqual([
      { key: "content.entry.updated", payload: addressOf(entry) },
      {
        key: "content.entry.updated",
        payload: { ...addressOf(entry, "second"), previousSlug: "first" },
      },
    ]);
  });

  it("is not stated for a draft's save: a draft has no page, and its address is not told", async () => {
    const entry = await anEntry();
    await updateEntry(entry.id, { slug: "draft-moved" });
    expect(await stated()).toEqual([]);
  });
});

describe("content.collection.changed", () => {
  it("is stated with each change to a collection and to its members, naming which", async () => {
    const entry = await anEntry();
    const other = await prisma.entry.create({
      data: { contentTypeId: entry.contentTypeId, title: "Other", slug: "other", data: {} },
    });
    const made = await createCollection({
      key: "homepage-rail",
      title: "Rail",
      organizationId: entry.organizationId,
    });
    await updateCollectionScalars(made.id, { title: "The rail" });
    const first = await appendCollectionItem(made.id, { entryId: entry.id });
    const second = await appendCollectionItem(made.id, { entryId: other.id });
    const version = (await prisma.collection.findUniqueOrThrow({ where: { id: made.id } }))
      .updatedAt;
    await reorderCollectionItems(made.id, [second.id, first.id], version);
    await removeCollectionItem(first);
    await deleteCollection(made.id);

    const base = {
      collectionId: made.id,
      key: "homepage-rail",
      organizationId: made.organizationId,
    };
    expect((await stated("content.collection.")).map((row) => row.payload)).toEqual(
      ["created", "updated", "items", "items", "items", "items", "deleted"].map((change) => ({
        ...base,
        change,
      })),
    );
  });

  it("states nothing for a member refused as a duplicate: the write rolled back", async () => {
    const entry = await anEntry();
    const made = await createCollection({
      key: "rail",
      title: "Rail",
      organizationId: entry.organizationId,
    });
    await appendCollectionItem(made.id, { entryId: entry.id });
    await expect(appendCollectionItem(made.id, { entryId: entry.id })).rejects.toThrow();
    const changes = (await stated("content.collection.")).map(
      (row) => (row.payload as { change: string }).change,
    );
    expect(changes).toEqual(["created", "items"]);
  });
});

describe("content.taxonomy.changed and content.term.changed", () => {
  it("state each change to a taxonomy and its terms, with the slug a term had when it moved", async () => {
    const taxonomy = await createTaxonomy({ key: "brand", name: "Brand", hierarchical: true });
    const parent = await createTerm({ taxonomyId: taxonomy.id, name: "Parent", slug: "parent" });
    const child = await createTerm({ taxonomyId: taxonomy.id, name: "Child", slug: "child" });
    await updateTerm(child.id, { slug: "kid" });
    // The moved term is read back in the move's transaction: its event carries the slug it has now.
    await reparentTerm(child, parent);
    await updateTaxonomy(
      taxonomy.id,
      { name: "Brands" },
      { instancePattern: "/{key}/{slug}", redirectOldAddresses: true },
    );
    await reorderTerms(taxonomy.id, null, [parent.id]);
    await deleteTerm(parent.id);
    await deleteTaxonomy(taxonomy.id);

    expect((await stated("content.term.")).map((row) => row.payload)).toEqual([
      { termId: parent.id, taxonomyKey: "brand", slug: "parent", change: "created" },
      { termId: child.id, taxonomyKey: "brand", slug: "child", change: "created" },
      {
        termId: child.id,
        taxonomyKey: "brand",
        slug: "kid",
        previousSlug: "child",
        change: "updated",
      },
      { termId: child.id, taxonomyKey: "brand", slug: "kid", change: "updated" },
      { termId: parent.id, taxonomyKey: "brand", slug: "parent", change: "deleted" },
    ]);
    expect(
      (await stated("content.taxonomy.")).map((row) => (row.payload as { change: string }).change),
    ).toEqual(["created", "updated", "reordered", "deleted"]);
    // The instance's vocabulary: no organisation is named.
    expect(JSON.stringify(await stated("content.t"))).not.toContain("organizationId");
  });
});

describe("content.menu.changed", () => {
  it("is stated for each change to a menu and to its links", async () => {
    const menu = await createMenu({ slug: "header", name: "Header" });
    await updateMenu(menu.id, { name: "Top" });
    const first = await createMenuItem({ menuId: menu.id, label: "Shop" });
    const second = await createMenuItem({ menuId: menu.id, label: "Blog" });
    await updateMenuItem(first.id, { label: "Store" });
    await moveMenuItem(second.id, menu.id, first.id);
    await reorderItems(menu.id, null, [first.id]);
    await deleteMenuItem(second.id);
    await deleteMenu(menu.id);
    expect((await stated("content.menu.")).map((row) => row.payload)).toEqual(
      ["created", "updated", "items", "items", "items", "items", "items", "items", "deleted"].map(
        (change) => ({ menuId: menu.id, slug: "header", change }),
      ),
    );
  });
});

describe("content.entry.deleted", () => {
  it("is stated once when a live entry is trashed, and never for a trashed draft", async () => {
    const live = await anEntry();
    await publishEntry(live.id);
    await softDeleteEntry(live.id);
    await softDeleteEntry(live.id);
    const draft = await prisma.entry.create({
      data: { contentTypeId: live.contentTypeId, title: "Draft", slug: "draft", data: {} },
    });
    await softDeleteEntry(draft.id);
    const deleted = (await stated()).filter((row) => row.key === "content.entry.deleted");
    expect(deleted).toEqual([{ key: "content.entry.deleted", payload: addressOf(live) }]);
  });
});
