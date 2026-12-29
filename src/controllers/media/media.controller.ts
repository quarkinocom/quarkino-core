import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import type { ImageVariant } from "../../services/media/image-pipeline.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { IMMUTABLE_CACHE_CONTROL } from "../../lib/storage/media-storage.js";
import { isPubliclyServable } from "../../services/media/scan/resolution.js";
import { NotFoundError, ServiceUnavailableError } from "../../utils/app-error.js";
import { redeemPrivateLink } from "../../services/media/private-link.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { attachmentDisposition } from "../../utils/http-encoding.js";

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
  let cut: ImageVariant | null = null;
  if (!variant || variant === "original") {
    key = asset.storageKey;
    contentType = asset.mimeType;
  } else {
    const variants = (asset.variants ?? {}) as unknown as Record<string, ImageVariant>;
    const match = variants[variant];
    if (!match) throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
    key = match.key;
    cut = match;
    // WebP unless the rendition was given another encoding (#145).
    contentType = `image/${match.format ?? "webp"}`;
  }

  // The ORIGINAL's key is its content hash, so its bytes never change behind
  // the address and a year without asking is true. A VARIANT's bytes do: a new
  // focal point or a rebuild writes a different cut to the same address (F-410),
  // so it is revalidated, and the validator names the cut and the point it was
  // made with — a conditional request that still matches costs no object read.
  const isOriginal = !variant || variant === "original";
  const etag = isOriginal || !cut ? null : variantEtag(asset, cut);
  if (etag && request.headers["if-none-match"]?.split(",").some((t) => t.trim() === etag)) {
    return (
      reply
        .code(304)
        .header("Cache-Control", REVALIDATE_CACHE_CONTROL)
        .header("ETag", etag)
        // On the 304 too: its headers replace the stored response's.
        .header(...EMBEDDABLE_ANYWHERE)
        .send()
    );
  }

  // The bucket THIS asset's bytes are in (M60 T60.9). Variants live beside
  // their original, so one resolution serves both branches above.
  const object = await storageForTarget(asset.storageTarget).getObject(key);
  const resolvedType = object.contentType ?? contentType;

  if (etag) reply.header("Cache-Control", REVALIDATE_CACHE_CONTROL).header("ETag", etag);
  else reply.header("Cache-Control", IMMUTABLE_CACHE_CONTROL);
  reply.header(...EMBEDDABLE_ANYWHERE);
  hardenFileResponse(reply, asset, resolvedType);
  return reply.type(resolvedType).send(object.body);
}

/**
 * A public file may be shown by a page of any origin (#192): the panel and the
 * storefronts are served from origins of their own, and the header's default,
 * `same-origin`, makes a browser drop the image it has just downloaded.
 *
 * Only here. A private file's link is opened as a page or a download, which
 * this header does not restrict, so it keeps the default and no other site can
 * embed it.
 */
const EMBEDDABLE_ANYWHERE = ["Cross-Origin-Resource-Policy", "cross-origin"] as const;

/**
 * What every response carrying a stored file's bytes says about them, public
 * or private: never sniffed, an SVG never runs script, and a document is never
 * rendered in our origin.
 */
function hardenFileResponse(
  reply: FastifyReply,
  asset: { kind: string; originalName: string },
  resolvedType: string,
): void {
  reply.header("X-Content-Type-Options", "nosniff");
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
  // origin. Images/videos keep their inline behaviour.
  if (asset.kind === "RAW") {
    reply
      .header("Content-Disposition", attachmentDisposition(asset.originalName))
      .header("Content-Security-Policy", "default-src 'none'; sandbox");
  }
}

/**
 * One private file, through a signed link (#158 E).
 *
 * The token is the whole authority, so the request carries no session. Never
 * cached anywhere (no ETag, no 304), sent with no referrer so the address
 * never leaves in a header, and audited in the name of the operator who minted
 * it; a person's link to their own file is not audited (#178). The
 * request logger censors the token in the path (`log-redact.ts`).
 */
export async function streamPrivateAsset(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const link = await redeemPrivateLink(request.params.token);
  const { asset } = link;
  const object = await storageForTarget(asset.storageTarget).getObject(link.key);
  const resolvedType =
    object.contentType ??
    (link.variant === "original"
      ? asset.mimeType
      : `image/${(asset.variants as unknown as Record<string, ImageVariant>)[link.variant]?.format ?? "webp"}`);
  // A person opening their own file is not audited (#178, decision 3), nor is
  // a reader a module's door let in (#182 C6): the module's record says who.
  if (!link.ownFile && !link.throughDoor) {
    // A file a person sent is not opened off the record: no row, no bytes. A
    // file of the library is opened, and the lost row is logged (#356).
    const unrecorded = link.personal
      ? () => {
          object.body.destroy();
          return new ServiceUnavailableError({ messageKey: "media.private_link_not_recorded" });
        }
      : undefined;
    await recordAudit(
      {
        actorId: link.mintedBy,
        action: AuditAction.MediaPrivateLinkDownloaded,
        targetType: AuditTargetType.Asset,
        targetId: asset.id,
        metadata: { variant: link.variant },
      },
      request.log,
      unrecorded,
    );
  }
  reply.header("Cache-Control", "private, no-store").header("Referrer-Policy", "no-referrer");
  hardenFileResponse(reply, asset, resolvedType);
  return reply.type(resolvedType).send(object.body);
}

/** A variant is asked about again every time; the answer is usually "unchanged" (F-410). */
const REVALIDATE_CACHE_CONTROL = "public, max-age=0, must-revalidate";

/**
 * The validator of one cut: its key and size and the focal point the asset holds. A new point or a rebuild moves it, so a visitor's
 * cache stops holding the old crop.
 */
function variantEtag(
  asset: { focalX: { toString(): string } | null; focalY: { toString(): string } | null },
  cut: ImageVariant,
): string {
  const tag = createHash("sha256")
    .update(
      `${cut.key}|${cut.width}x${cut.height}|${asset.focalX?.toString() ?? ""}|${asset.focalY?.toString() ?? ""}`,
    )
    .digest("hex")
    .slice(0, 32);
  return `"${tag}"`;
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
