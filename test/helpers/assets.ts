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
