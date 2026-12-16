import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

// T1.1 — proves the content-engine schema's constraints against a real
// Postgres: the unique (type, locale, slug) key, the Restrict guards that
// protect in-use fields and non-empty types, the Cascade from an entry to its
// blocks, the reference edge's uniqueness, and author SetNull on user delete.
//
// Scenarios:
//  S1 happy path: field → type → attach → entry → block → reference all persist.
//  S2 entry slug is unique per (contentType, locale) but free across each.
//  S3 a field definition attached to a type cannot be hard-deleted (Restrict).
//  S4 a content type that still has entries cannot be hard-deleted (Restrict).
//  S5 deleting an entry cascades to its blocks.
//  S6 an EntryReference edge is unique per (from, to, fieldKey).
//  S7 deleting an entry's author nulls authorId instead of deleting the entry.

beforeEach(async () => {
  await resetDatabase();
});

/**
 * A full-width row on `entryId`, returning its only column's id.
 *
 * `entry_blocks.column_id` is NOT NULL as of M46 T46.1a — a block belongs to
 * exactly one column and an orphan is impossible at the database level — so the
 * two scenarios below that write a block straight through Prisma need a column
 * to write it into. Nothing else about them changed.
 */
async function fullWidthColumn(entryId: string): Promise<string> {
  const row = await prisma.entryRow.create({
    data: {
      parentEntryId: entryId,
      shape: "12",
      sortOrder: 0,
      columns: { create: [{ width: 12, sortOrder: 0 }] },
    },
    include: { columns: true },
  });
  return row.columns[0]!.id;
}

async function makeField(key: string) {
  return prisma.contentFieldDefinition.create({
    data: { key, label: key, type: "TEXT" },
  });
}

async function makeType(key: string, kind: "COLLECTION" | "SINGLETON" | "BLOCK" = "COLLECTION") {
  return prisma.contentType.create({ data: { key, name: key, kind } });
}

describe("content-engine schema", () => {
  it("S1: persists a field → type → attachment → entry → block → reference graph", async () => {
    const field = await makeField("headline");
    const type = await makeType("landing");
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id, sortOrder: 0, required: true },
    });
    const blockType = await makeType("hero", "BLOCK");

    const bare = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Home", slug: "home", data: { headline: "Timeless" } },
    });
    const entry = await prisma.entry.update({
      where: { id: bare.id },
      data: {
        blocks: {
          create: [
            {
              blockTypeId: blockType.id,
              sortOrder: 0,
              data: { headline: "Hero" },
              columnId: await fullWidthColumn(bare.id),
            },
          ],
        },
      },
      include: { blocks: true },
    });

    const other = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "About", slug: "about", data: {} },
    });
    const ref = await prisma.entryReference.create({
      data: { fromEntryId: entry.id, toEntryId: other.id, fieldKey: "related", sortOrder: 0 },
    });

    expect(entry.blocks).toHaveLength(1);
    expect(entry.data).toEqual({ headline: "Timeless" });
    expect(ref.fromEntryId).toBe(entry.id);
  });

  it("S2: slug is unique within (contentType, locale), free across locale and type", async () => {
    const typeA = await makeType("landing");
    const typeB = await makeType("blog-post");
    await prisma.entry.create({
      data: { contentTypeId: typeA.id, title: "Home", slug: "home", locale: "en", data: {} },
    });

    // Same type + locale + slug -> rejected.
    await expect(
      prisma.entry.create({
        data: { contentTypeId: typeA.id, title: "Dup", slug: "home", locale: "en", data: {} },
      }),
    ).rejects.toThrow();

    // Same slug, different locale -> allowed.
    const it = await prisma.entry.create({
      data: { contentTypeId: typeA.id, title: "Home IT", slug: "home", locale: "it", data: {} },
    });
    // Same slug, different type -> allowed.
    const blog = await prisma.entry.create({
      data: { contentTypeId: typeB.id, title: "Home post", slug: "home", locale: "en", data: {} },
    });
    expect(it.id).toBeTruthy();
    expect(blog.id).toBeTruthy();
  });

  it("S3: a field definition in use by a type cannot be hard-deleted (Restrict)", async () => {
    const field = await makeField("headline");
    const type = await makeType("landing");
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id },
    });

    await expect(
      prisma.contentFieldDefinition.delete({ where: { id: field.id } }),
    ).rejects.toThrow();
    // Still there.
    expect(
      await prisma.contentFieldDefinition.findUnique({ where: { id: field.id } }),
    ).not.toBeNull();

    // An unused field deletes fine.
    const unused = await makeField("subtitle");
    await prisma.contentFieldDefinition.delete({ where: { id: unused.id } });
    expect(await prisma.contentFieldDefinition.findUnique({ where: { id: unused.id } })).toBeNull();
  });

  it("S4: a content type with entries cannot be hard-deleted (Restrict)", async () => {
    const type = await makeType("landing");
    await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Home", slug: "home", data: {} },
    });

    await expect(prisma.contentType.delete({ where: { id: type.id } })).rejects.toThrow();
    expect(await prisma.contentType.findUnique({ where: { id: type.id } })).not.toBeNull();
  });

  it("S5: deleting an entry cascades to its blocks", async () => {
    const type = await makeType("landing");
    const blockType = await makeType("hero", "BLOCK");
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Home", slug: "home", data: {} },
    });
    await prisma.entryBlock.create({
      data: {
        parentEntryId: entry.id,
        blockTypeId: blockType.id,
        data: {},
        columnId: await fullWidthColumn(entry.id),
      },
    });

    await prisma.entry.delete({ where: { id: entry.id } });
    expect(await prisma.entryBlock.count({ where: { parentEntryId: entry.id } })).toBe(0);
    // The layout goes with it too (M46) — a row belonging to a deleted entry
    // would be a structure with nothing in it and nothing pointing at it.
    expect(await prisma.entryRow.count({ where: { parentEntryId: entry.id } })).toBe(0);
    // The block type itself survives (only the placement was removed).
    expect(await prisma.contentType.findUnique({ where: { id: blockType.id } })).not.toBeNull();
  });

  it("S6: an EntryReference edge is unique per (from, to, fieldKey)", async () => {
    const type = await makeType("landing");
    const a = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "A", slug: "a", data: {} },
    });
    const b = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "B", slug: "b", data: {} },
    });
    await prisma.entryReference.create({
      data: { fromEntryId: a.id, toEntryId: b.id, fieldKey: "related" },
    });

    // Same edge + fieldKey -> rejected.
    await expect(
      prisma.entryReference.create({
        data: { fromEntryId: a.id, toEntryId: b.id, fieldKey: "related" },
      }),
    ).rejects.toThrow();

    // Same pair, different field key -> allowed.
    const second = await prisma.entryReference.create({
      data: { fromEntryId: a.id, toEntryId: b.id, fieldKey: "curated" },
    });
    expect(second.id).toBeTruthy();
  });

  it("S7: deleting an entry's author nulls authorId, keeping the entry", async () => {
    const author = await prisma.user.create({ data: { email: "editor@example.com" } });
    const type = await makeType("blog-post");
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Post", slug: "post", data: {}, authorId: author.id },
    });

    await prisma.user.delete({ where: { id: author.id } });
    const reloaded = await prisma.entry.findUnique({ where: { id: entry.id } });
    expect(reloaded).not.toBeNull();
    expect(reloaded?.authorId).toBeNull();
  });
});
