import { expect } from "vitest";
import { prisma } from "./db.js";

/**
 * An asset row in ONE organisation, written directly (#1112).
 *
 * For a test about WHOSE an asset is, not about the upload: the pipeline would
 * file it in whatever organisation the uploading request acted in, and the
 * question these tests ask is what a reference in another scope may name. The
 * checksum is unique per call — uploads are content-addressed, and two rows
 * sharing one would be the same file in the eyes of anything that dedupes.
 */
export async function anAssetIn(
  organizationId: string,
  kind: "IMAGE" | "RAW" = "IMAGE",
): Promise<string> {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const row = await prisma.asset.create({
    data: {
      organizationId,
      kind,
      storageKey: `media/${tag}`,
      mimeType: kind === "IMAGE" ? "image/png" : "application/pdf",
      sizeBytes: 1,
      originalName: `${tag}.${kind === "IMAGE" ? "png" : "pdf"}`,
      checksum: tag.padEnd(64, "0").slice(0, 64),
    },
  });
  return row.id;
}

/** A picture with one size, `card`: what an answer's `variants` is made of. */
export async function aPictureIn(organizationId: string, isPrivate = false): Promise<string> {
  const id = await anAssetIn(organizationId);
  await prisma.asset.update({
    where: { id },
    data: {
      isPrivate,
      width: 800,
      height: 600,
      // Set, so an answer that reads the row by SQL is held to the same version.
      focalX: 0.3,
      focalY: 0.12345678,
      variants: { card: { key: `media/${id}/card.webp`, url: "", width: 600, height: 450 } },
    },
  });
  return id;
}

/** How a public answer gives the picture {@link aPictureIn} made: its address, and each size's. */
export const pictureAnswer = (id: string) => ({
  url: expect.stringContaining(`/media/${id}`) as string,
  width: 800,
  height: 600,
  variants: {
    card: {
      url: expect.stringMatching(
        new RegExp(`/media/${id}/card/[^/]+-[0-9a-f]{16}\\.webp$`),
      ) as string,
      width: 600,
      height: 450,
    },
  },
});

/**
 * The media layer's audit entry for a deletion the system made (a redaction,
 * a purge, an erasure, a person taking their own file back): it says why and
 * describes the file by type and size, and never names it.
 *
 * The entry is required first: a missing entry would also hold no name, and
 * would pass a bare "no name" check for a deletion that never happened.
 */
export async function expectUnnamedMediaDeletion(
  assetId: string,
  cause: "owner" | "redaction" | "purge" | "erasure",
  file: { mimeType: string; sizeBytes: number },
): Promise<Record<string, unknown>> {
  const entry = await prisma.auditLog.findFirst({
    where: { targetId: assetId, action: { in: ["media.deleted", "media.force_deleted"] } },
  });
  expect(entry, `the deletion of asset ${assetId} left no media.deleted entry`).not.toBeNull();
  const metadata = entry!.metadata as Record<string, unknown>;
  expect(metadata, `the media.deleted entry does not say why, or what the file was`).toMatchObject({
    cause,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
  });
  expect(
    metadata,
    `the media.deleted entry of a ${cause} names the file it deleted: ${JSON.stringify(metadata)}`,
  ).not.toHaveProperty("originalName");
  return metadata;
}
