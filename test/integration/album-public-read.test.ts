import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { getPublishedEntry } from "../../src/services/content/content-read.service.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T18.3 — public read resolves ALBUM fields to a gated DTO. A public album
// exposes render/preview info; a members/lead album leaks NO assetId or /media
// URL — only metadata + the entry-scoped download URL + access.

const BASE = "http://localhost:4000";

async function asset(kind: "IMAGE" | "RAW", name: string) {
  return prisma.asset.create({
    data: {
      kind,
      storageKey: `media/${name}`,
      mimeType: kind === "IMAGE" ? "image/webp" : "application/pdf",
      sizeBytes: 1234,
      originalName: name,
      checksum: name,
      ...(kind === "IMAGE"
        ? {
            width: 800,
            height: 600,
            variants: { webp: { key: "k", url: "u", width: 800, height: 600 } },
          }
        : {}),
    },
  });
}

async function setup() {
  const mkField = (key: string, config: Prisma.InputJsonObject) =>
    prisma.contentFieldDefinition.create({
      data: { key, label: key, type: "ALBUM", config },
    });
  const imageAlbum = await mkField("image_album", { assetKind: "IMAGE", access: "public" });
  const attachments = await mkField("attachments", { assetKind: "RAW", access: "members" });

  const type = await prisma.contentType.create({
    data: {
      key: "guide",
      name: "Guide",
      kind: "COLLECTION",
      isRoutable: true,
      fields: {
        create: [
          { fieldId: imageAlbum.id, sortOrder: 0 },
          { fieldId: attachments.id, sortOrder: 1 },
        ],
      },
    },
  });

  const img1 = await asset("IMAGE", "a.webp");
  const img2 = await asset("IMAGE", "b.webp");
  const pdf = await asset("RAW", "manual.pdf");

  await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Setup guide",
      slug: "setup",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {
        image_album: [{ assetId: img1.id, alt: "First" }, { assetId: img2.id }],
        attachments: [{ assetId: pdf.id, title: "The manual", caption: "Full PDF" }],
      },
    },
  });
}

describe("public album read (T18.3)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await setup();
  });

  it("a public image album exposes ordered items with preview + download URLs", async () => {
    const entry = await getPublishedEntry("guide", "setup", "en", BASE);
    const album = entry.fields.image_album as {
      access: string;
      gated: boolean;
      items: { index: number; assetId?: string; previewUrl?: string; downloadUrl: string }[];
    };
    expect(album.access).toBe("public");
    expect(album.gated).toBe(false);
    expect(album.items).toHaveLength(2);
    expect(album.items[0]!.index).toBe(0);
    expect(album.items[0]!.assetId).toBeTruthy();
    expect(album.items[0]!.previewUrl).toContain("/media/");
    expect(album.items[0]!.downloadUrl).toBe(
      `${BASE}/content/guide/setup/albums/image_album/0/download`,
    );
  });

  it("a members file album leaks no assetId or /media URL — only metadata + download", async () => {
    const entry = await getPublishedEntry("guide", "setup", "en", BASE);
    const album = entry.fields.attachments as {
      access: string;
      gated: boolean;
      items: Record<string, unknown>[];
    };
    expect(album.access).toBe("members");
    expect(album.gated).toBe(true);
    expect(album.items).toHaveLength(1);
    const item = album.items[0]!;
    expect(item.title).toBe("The manual");
    expect(item.caption).toBe("Full PDF");
    expect(item.filename).toBe("manual.pdf");
    expect(item.mimeType).toBe("application/pdf");
    expect(item.downloadUrl).toBe(`${BASE}/content/guide/setup/albums/attachments/0/download`);
    // 🔒 no direct asset handle
    expect(item.assetId).toBeUndefined();
    expect(item.previewUrl).toBeUndefined();
    expect(JSON.stringify(item)).not.toContain("/media/");
  });
});
