import type { FastifyReply, FastifyRequest } from "fastify";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import type { ImageVariant } from "../../services/media/image-pipeline.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { IMMUTABLE_CACHE_CONTROL } from "../../lib/storage/media-storage.js";
import { isPubliclyServable } from "../../services/media/scan/resolution.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * Public media proxy — streams an asset (or a named variant) from object
 * storage through our own domain. This keeps the bucket URL/structure private
 * and lets us own the cache headers. Keys are content-addressed, so the bytes
 * are immutable and safe to cache for a year.
 */
export async function streamAsset(
  request: FastifyRequest<{ Params: { assetId: string; variant?: string } }>,
  reply: FastifyReply,
) {
  const { assetId, variant } = request.params;

  const asset = await findAssetById(assetId);
  // A private asset (e.g. a case document) is never served here — it is only
  // reachable via its own access-checked, signed-token endpoint. Nor is one
  // whose scan verdict does not permit it (M60 T60.6). 404 (not 403) for both,
  // so neither its existence nor its verdict is confirmed: telling a caller
  // "this file is infected" tells them it is here.
  if (!asset || !isPubliclyServable(asset)) {
    throw new NotFoundError({ messageKey: "media.media_not_found" });
  }

  let key: string;
  let contentType: string;
  if (!variant || variant === "original") {
    key = asset.storageKey;
    contentType = asset.mimeType;
  } else {
    const variants = (asset.variants ?? {}) as unknown as Record<string, ImageVariant>;
    const match = variants[variant];
    if (!match) throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
    key = match.key;
    // WebP unless the rendition was given another encoding (#145).
    contentType = `image/${match.format ?? "webp"}`;
  }

  // The bucket THIS asset's bytes are in (M60 T60.9). Variants live beside
  // their original, so one resolution serves both branches above.
  const object = await storageForTarget(asset.storageTarget).getObject(key);
  const resolvedType = object.contentType ?? contentType;

  reply
    .header("Cache-Control", IMMUTABLE_CACHE_CONTROL)
    .header("X-Content-Type-Options", "nosniff");
  // SVGs are sanitized on upload; still, serve them under a locked-down CSP so a
  // direct navigation to the asset can never execute script in our origin.
  if (resolvedType.startsWith("image/svg")) {
    reply.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
  }
  // RAW documents (PDF/Word/Excel/arbitrary uploads) are never rendered inline:
  // force a download and lock the CSP so an opened file can't execute in our
  // origin. Images/videos keep their inline, cacheable behaviour.
  if (asset.kind === "RAW") {
    reply
      .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
      .header("Content-Security-Policy", "default-src 'none'; sandbox");
  }

  return reply.type(resolvedType).send(object.body);
}

/** Sanitize a filename for a Content-Disposition header (strip quotes/controls). */
export function safeFilename(name: string): string {
  let out = "";
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || ch === '"' || ch === "\\") continue; // controls, quote, backslash
    out += ch;
  }
  return out.trim() || "download";
}
