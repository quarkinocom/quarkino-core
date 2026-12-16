import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { syncEntryAttachments } from "../../src/services/content/attachment-mirror.js";
import { listAll } from "../../src/services/media/attachments/attachment.service.js";

/**
 * The content mirror (M36 T36.2b).
 *
 * A content entry's media lives in its JSON `data`, which stays authoritative.
 * The attachment rows are a DERIVED index, and the property that matters is
 * that they equal the JSON after every write — in both directions. A mirror
 * that only ever gains rows is a mirror that reports deleted photographs as
 * still in use, which is exactly the answer an asset deletion asks it for.
 */

async function seedType() {
  const [hero, gallery] = await Promise.all([
    prisma.contentFieldDefinition.create({
      data: { key: "hero", label: "Hero", type: "IMAGE" },
    }),
    prisma.contentFieldDefinition.create({
      data: { key: "gallery", label: "Gallery", type: "GALLERY" },
    }),
  ]);
  const type = await prisma.contentType.create({
    data: {
      key: "property",
      name: "Property",
      kind: "COLLECTION",
      fields: {
        create: [
          { fieldId: hero.id, sortOrder: 0 },
          { fieldId: gallery.id, sortOrder: 1 },
        ],
      },
    },
  });
  return type;
}

async function makeAsset(suffix: string) {
  return prisma.asset.create({
    data: {
      organizationId: "org_root",
      kind: "IMAGE",
      storageKey: `media/mirror-${suffix}.png`,
      mimeType: "image/png",
      sizeBytes: 4,
      originalName: `${suffix}.png`,
      checksum: `mirror-${suffix}`,
    },
  });
}

async function makeEntry(contentTypeId: string, data: Prisma.InputJsonValue) {
  return prisma.entry.create({
    data: {
      organizationId: "org_root",
      contentTypeId,
      title: "A property",
      slug: `property-${Math.random().toString(16).slice(2)}`,
      locale: "en",
      data,
    },
  });
}

describe("the content mirror (T36.2b)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe("AC1 — the rows match the JSON exactly, both directions", () => {
    it("JSON → rows: every reference the data holds produces one", async () => {
      const type = await seedType();
      const [a, b, c] = await Promise.all([makeAsset("m1"), makeAsset("m2"), makeAsset("m3")]);
      const entry = await makeEntry(type.id, {
        hero: { assetId: a!.id, alt: "The atrium" },
        gallery: [{ assetId: b!.id }, { assetId: c!.id }],
      });

      await syncEntryAttachments(entry.id);

      const rows = await listAll({ ownerType: "entry", ownerId: entry.id });
      expect(rows.map((r) => `${r.group}:${r.assetId}:${r.sortOrder}`).sort()).toEqual(
        [`gallery:${b!.id}:0`, `gallery:${c!.id}:1`, `hero:${a!.id}:0`].sort(),
      );
    });

    it("rows-absent-when-removed: taking a photo out of the JSON removes its row", async () => {
      const type = await seedType();
      const [a, b] = await Promise.all([makeAsset("r1"), makeAsset("r2")]);
      const entry = await makeEntry(type.id, {
        gallery: [{ assetId: a!.id }, { assetId: b!.id }],
      });
      await syncEntryAttachments(entry.id);
      expect(await listAll({ ownerType: "entry", ownerId: entry.id })).toHaveLength(2);

      await prisma.entry.update({
        where: { id: entry.id },
        data: { gallery: undefined, data: { gallery: [{ assetId: a!.id }] } },
      });
      await syncEntryAttachments(entry.id);

      const rows = await listAll({ ownerType: "entry", ownerId: entry.id });
      expect(rows.map((r) => r.assetId)).toEqual([a!.id]);
    });

    it("is idempotent — reconciling twice is reconciling once", async () => {
      const type = await seedType();
      const a = await makeAsset("i1");
      const entry = await makeEntry(type.id, { hero: { assetId: a.id } });
      await syncEntryAttachments(entry.id);
      await syncEntryAttachments(entry.id);
      expect(await listAll({ ownerType: "entry", ownerId: entry.id })).toHaveLength(1);
    });
  });

  describe("AC5 — reordering in the JSON moves sortOrder", () => {
    it("follows the author's order rather than the insertion order", async () => {
      const type = await seedType();
      const [a, b, c] = await Promise.all([makeAsset("s1"), makeAsset("s2"), makeAsset("s3")]);
      const entry = await makeEntry(type.id, {
        gallery: [{ assetId: a!.id }, { assetId: b!.id }, { assetId: c!.id }],
      });
      await syncEntryAttachments(entry.id);

      await prisma.entry.update({
        where: { id: entry.id },
        data: { data: { gallery: [{ assetId: c!.id }, { assetId: a!.id }, { assetId: b!.id }] } },
      });
      await syncEntryAttachments(entry.id);

      const rows = await listAll({ ownerType: "entry", ownerId: entry.id });
      expect(rows.sort((x, y) => x.sortOrder - y.sortOrder).map((r) => r.assetId)).toEqual([
        c!.id,
        a!.id,
        b!.id,
      ]);
    });
  });

  describe("what travels with the reference", () => {
    it("keeps an album item's own fields as attachment metadata, minus the id", async () => {
      const type = await seedType();
      const a = await makeAsset("meta1");
      const entry = await makeEntry(type.id, {
        gallery: [{ assetId: a.id, alt: "Dawn", caption: "The east wing" }],
      });
      await syncEntryAttachments(entry.id);

      const [row] = await listAll({ ownerType: "entry", ownerId: entry.id });
      expect(row!.metadata).toEqual({ alt: "Dawn", caption: "The east wing" });
    });

    it("ignores a field key the content type does not declare as media", async () => {
      const type = await seedType();
      const a = await makeAsset("ignored");
      const entry = await makeEntry(type.id, { notAField: { assetId: a.id } });
      await syncEntryAttachments(entry.id);
      expect(await listAll({ ownerType: "entry", ownerId: entry.id })).toHaveLength(0);
    });
  });
});
