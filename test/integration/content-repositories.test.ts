import { SYSTEM_VIEWER } from "../../src/services/authz/visibility.js";
import { beforeEach, describe, expect, it } from "vitest";
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
import { resetDatabase } from "../helpers/db.js";
import {
  createContentField,
  deactivateContentField,
  listContentFieldsPage,
} from "../../src/repositories/content/content-field.repository.js";
import {
  attachField,
  createContentType,
  detachField,
  findContentTypeByKey,
  reorderFields,
} from "../../src/repositories/content/content-type.repository.js";
import {
  createEntry,
  findEntryById,
  findEntryBySlug,
  listEntries,
  publishEntry,
  softDeleteEntry,
  unpublishEntry,
} from "../../src/repositories/content/entry.repository.js";
import {
  addBlock,
  listBlocksByEntry,
  reorderBlocks,
} from "../../src/repositories/content/entry-block.repository.js";
import {
  countIncoming,
  listIncoming,
  replaceEdgesForEntry,
} from "../../src/repositories/content/entry-reference.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T1.3 — content repositories against a real Postgres.
//
// Scenarios:
//  R1  findEntryBySlug returns the entry with ordered blocks + outgoing refs, or null.
//  R2  listEntries filters by status and paginates in a stable order, with a total.
//  R3  softDeleteEntry hides the entry from reads and is idempotent.
//  R4  reorderBlocks renumbers atomically and rejects a mismatched id set.
//  R5  replaceEdgesForEntry is idempotent, dedups, and powers reverse lookups.
//  R6  content-type field attach/detach/reorder + ordered load by key.
//  R7  content-field create/deactivate/list(includeInactive).
//  R8  publish/unpublish flip status and publishedAt.

beforeEach(async () => {
  await resetDatabase();
});

/**
 * `createEntry` requires a url key, and these tests were omitting it.
 *
 * That type-checked nowhere and worked anyway, because the column carries a
 * `@default(cuid())`. But both production callers COMPUTE one — `buildUrlKey`,
 * with collision avoidance, frozen at creation so links survive a title edit —
 * so leaning on the default meant every entry here had a shape production never
 * creates. These tests never assert on the key; they just need a real one.
 */
let urlKeySeq = 0;
function withUrlKey<T extends { slug: string }>(
  data: T,
): T & { urlEncode: string; organizationId: string } {
  urlKeySeq += 1;
  // The organisation is required now (#1025) and these rows are the instance's
  // own, which is what root means.
  return { urlEncode: `${data.slug}-${urlKeySeq}`, organizationId: ROOT_ORGANIZATION_ID, ...data };
}

async function makeType(key: string, kind: "COLLECTION" | "SINGLETON" | "BLOCK" = "COLLECTION") {
  return createContentType({ key, name: key, kind });
}

describe("content repositories", () => {
  it("R1: findEntryBySlug returns ordered blocks + outgoing refs, or null", async () => {
    const landing = await makeType("landing");
    const hero = await makeType("hero", "BLOCK");
    const entry = await createEntry(
      withUrlKey({
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        data: {},
      }),
    );
    const other = await createEntry(
      withUrlKey({
        contentTypeId: landing.id,
        title: "About",
        slug: "about",
        data: {},
      }),
    );
    await addBlock(entry.id, { blockTypeId: hero.id, data: { a: 1 } });
    await addBlock(entry.id, { blockTypeId: hero.id, data: { a: 2 } });
    await replaceEdgesForEntry(entry.id, [
      { toEntryId: other.id, fieldKey: "related", sortOrder: 0 },
    ]);

    const found = await findEntryBySlug(landing.id, "home", "en");
    expect(found).not.toBeNull();
    expect(found!.blocks.map((b) => b.sortOrder)).toEqual([0, 1]);
    expect(found!.outgoingRefs).toHaveLength(1);
    expect(found!.outgoingRefs[0]!.toEntryId).toBe(other.id);

    expect(await findEntryBySlug(landing.id, "nope", "en")).toBeNull();
  });

  it("R1b: findEntryBySlug publishedOnly excludes drafts", async () => {
    const t = await makeType("blog-post");
    await createEntry(withUrlKey({ contentTypeId: t.id, title: "Draft", slug: "d", data: {} }));
    expect(await findEntryBySlug(t.id, "d", "en", { publishedOnly: true })).toBeNull();
    expect(await findEntryBySlug(t.id, "d", "en")).not.toBeNull();
  });

  it("R2: listEntries filters by status and paginates in a stable order", async () => {
    const t = await makeType("blog-post");
    for (let i = 0; i < 5; i++) {
      await createEntry(
        withUrlKey({
          contentTypeId: t.id,
          title: `Post ${i}`,
          slug: `p${i}`,
          data: {},
          sortOrder: i,
          status: i % 2 === 0 ? "PUBLISHED" : "DRAFT",
        }),
      );
    }

    const published = await listEntries({ contentTypeId: t.id, status: "PUBLISHED" });
    expect(published.total).toBe(3);
    expect(published.items.every((e) => e.status === "PUBLISHED")).toBe(true);

    const page1 = await listEntries({ contentTypeId: t.id, skip: 0, take: 2 });
    const page2 = await listEntries({ contentTypeId: t.id, skip: 2, take: 2 });
    expect(page1.total).toBe(5);
    expect(page1.items.map((e) => e.slug)).toEqual(["p0", "p1"]);
    expect(page2.items.map((e) => e.slug)).toEqual(["p2", "p3"]);

    // FTS (M17): ?q searches title/field text (ranked), not slug substrings.
    // Only "Post 3" carries the token "3", so it uniquely matches.
    const search = await listEntries({ contentTypeId: t.id, q: "Post 3", searchLocales: ["en"] });
    expect(search.items.map((e) => e.slug)).toEqual(["p3"]);
  });

  it("R3: softDeleteEntry hides the entry and is idempotent", async () => {
    const t = await makeType("blog-post");
    const e = await createEntry(
      withUrlKey({ contentTypeId: t.id, title: "X", slug: "x", data: {} }),
    );

    await softDeleteEntry(e.id);
    expect(await findEntryById(e.id, { viewer: SYSTEM_VIEWER })).toBeNull();
    expect(
      await findEntryById(e.id, { includeDeleted: true, viewer: SYSTEM_VIEWER }),
    ).not.toBeNull();
    expect((await listEntries({ contentTypeId: t.id })).total).toBe(0);

    // Second delete is a no-op (updateMany matches nothing).
    const again = await softDeleteEntry(e.id);
    expect(again.count).toBe(0);
  });

  it("R4: reorderBlocks renumbers atomically and rejects a mismatched id set", async () => {
    const landing = await makeType("landing");
    const hero = await makeType("hero", "BLOCK");
    const entry = await createEntry(
      withUrlKey({ contentTypeId: landing.id, title: "H", slug: "h", data: {} }),
    );
    const b0 = await addBlock(entry.id, { blockTypeId: hero.id, data: {} });
    const b1 = await addBlock(entry.id, { blockTypeId: hero.id, data: {} });
    const b2 = await addBlock(entry.id, { blockTypeId: hero.id, data: {} });

    await reorderBlocks(entry.id, [b2.id, b0.id, b1.id]);
    const ordered = await listBlocksByEntry(entry.id);
    expect(ordered.map((b) => b.id)).toEqual([b2.id, b0.id, b1.id]);
    expect(ordered.map((b) => b.sortOrder)).toEqual([0, 1, 2]);

    // A partial/foreign id set is rejected — the order stays intact.
    await expect(reorderBlocks(entry.id, [b0.id, b1.id])).rejects.toThrow();
    await expect(reorderBlocks(entry.id, [b2.id, b0.id, "nope"])).rejects.toThrow();
    const stillOrdered = await listBlocksByEntry(entry.id);
    expect(stillOrdered.map((b) => b.id)).toEqual([b2.id, b0.id, b1.id]);
  });

  it("R5: replaceEdgesForEntry is idempotent, dedups, and powers reverse lookups", async () => {
    const t = await makeType("landing");
    const from = await createEntry(
      withUrlKey({ contentTypeId: t.id, title: "F", slug: "f", data: {} }),
    );
    const a = await createEntry(
      withUrlKey({ contentTypeId: t.id, title: "A", slug: "a", data: {} }),
    );
    const b = await createEntry(
      withUrlKey({ contentTypeId: t.id, title: "B", slug: "b", data: {} }),
    );

    const edges = [
      { toEntryId: a.id, fieldKey: "related", sortOrder: 0 },
      { toEntryId: b.id, fieldKey: "related", sortOrder: 1 },
      { toEntryId: a.id, fieldKey: "related", sortOrder: 0 }, // duplicate — dropped
    ];
    await replaceEdgesForEntry(from.id, edges);
    await replaceEdgesForEntry(from.id, edges); // idempotent

    expect(await countIncoming(a.id)).toBe(1);
    expect(await countIncoming(b.id)).toBe(1);
    const incomingA = await listIncoming(a.id);
    expect(incomingA[0]!.fromEntryId).toBe(from.id);

    // Replacing with a smaller set removes the dropped edges.
    await replaceEdgesForEntry(from.id, [{ toEntryId: a.id, fieldKey: "related", sortOrder: 0 }]);
    expect(await countIncoming(b.id)).toBe(0);
  });

  it("R6: content-type field attach/detach/reorder and ordered load by key", async () => {
    const type = await makeType("landing");
    const f1 = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const f2 = await createContentField({ key: "subtitle", label: "Subtitle", type: "TEXT" });

    await attachField(type.id, {
      fieldId: f1.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
    await attachField(type.id, {
      fieldId: f2.id,
      sortOrder: 1,
      required: false,
      labelOverride: null,
      group: null,
    });

    let loaded = await findContentTypeByKey("landing");
    expect(loaded!.fields.map((a) => a.field.key)).toEqual(["headline", "subtitle"]);

    await reorderFields(type.id, [f2.id, f1.id]);
    loaded = await findContentTypeByKey("landing");
    expect(loaded!.fields.map((a) => a.field.key)).toEqual(["subtitle", "headline"]);

    await detachField(type.id, f1.id);
    loaded = await findContentTypeByKey("landing");
    expect(loaded!.fields.map((a) => a.field.key)).toEqual(["subtitle"]);
  });

  it("R7: content-field create/deactivate/list(includeInactive)", async () => {
    await createContentField({ key: "a", label: "A", type: "TEXT" });
    const b = await createContentField({ key: "b", label: "B", type: "TEXT" });
    await deactivateContentField(b.id);

    const page = { skip: 0, take: 20 };
    const active = await listContentFieldsPage(false, page);
    expect(active.rows.map((f) => f.key)).toEqual(["a"]);
    // `total` counts the filtered set, so a deactivated field is absent from
    // both the rows and the count (#531).
    expect(active.total).toBe(1);

    const all = await listContentFieldsPage(true, page);
    expect(all.rows.map((f) => f.key).sort()).toEqual(["a", "b"]);
    expect(all.total).toBe(2);
  });

  it("R8: publish/unpublish flip status and publishedAt", async () => {
    const t = await makeType("blog-post");
    const e = await createEntry(
      withUrlKey({ contentTypeId: t.id, title: "P", slug: "p", data: {} }),
    );
    expect(e.status).toBe("DRAFT");
    expect(e.publishedAt).toBeNull();

    const published = await publishEntry(e.id);
    expect(published.status).toBe("PUBLISHED");
    expect(published.publishedAt).toBeInstanceOf(Date);

    const back = await unpublishEntry(e.id);
    expect(back.status).toBe("DRAFT");
    expect(back.publishedAt).toBeNull();
  });
});
