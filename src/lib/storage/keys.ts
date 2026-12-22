/**
 * Pure helpers for content-addressed object storage.
 *
 * Every stored object is keyed by the sha256 of its bytes, so an object is
 * immutable (the same bytes always produce the same key) and can be cached
 * forever. Identical uploads collapse onto one key, which lets the asset layer
 * dedupe by checksum instead of storing the same file twice.
 */
import { createHash } from "node:crypto";

/** mime → canonical file extension for the media types we accept. */
const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
  // Common documents (M18) — stored as RAW; the ext is cosmetic (keys are by hash).
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/zip": "zip",
};

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/** Resolve a mime type to its extension, or throw for anything unsupported. */
export function extFromMime(mimeType: string): string {
  const ext = MIME_EXT[mimeType.toLowerCase()];
  if (!ext) {
    throw new Error(`Unsupported media type: ${mimeType}`);
  }
  return ext;
}

/**
 * Extension for storage of an arbitrary upload (M18 documents): the mapped ext,
 * else a sanitized guess from the MIME subtype, else `bin`. The key is
 * content-addressed by hash, so the extension is only cosmetic — this never
 * throws, letting an admin-permitted MIME of any kind be stored.
 */
export function extFromMimeSafe(mimeType: string): string {
  const mapped = MIME_EXT[mimeType.toLowerCase()];
  if (mapped) return mapped;
  const subtype = mimeType.toLowerCase().split("/")[1] ?? "";
  const guess =
    subtype
      .split(/[.+]/)
      .pop()
      ?.replace(/[^a-z0-9]/g, "") ?? "";
  return guess || "bin";
}

/**
 * Content-addressed key for an original upload: `media/<sha256>.<ext>`.
 * The name is intentionally NOT part of the key — dedupe and immutability
 * depend only on the bytes.
 */
export function contentKey(buffer: Buffer, ext: string): string {
  return `media/${sha256Hex(buffer)}.${ext}`;
}

/**
 * Where a direct upload lands BEFORE anybody has seen its bytes (M60 T60.3).
 *
 * Deliberately not under `media/`. A content-addressed key is the sha256 of the
 * bytes, and a grant is minted before a byte exists — so a direct upload cannot
 * have its final key at the moment it needs one. It gets a staging key, and
 * confirm moves it to its content key once the checksum is known (T60.4).
 *
 * Three properties, each load-bearing:
 *
 * 1. **A distinct prefix**, so a staging object is never mistaken for an asset's
 *    original by anything that walks `media/`.
 * 2. **The policy key in the path**, so an object's own address says which
 *    rules admitted it — the answer to "what is this and who let it in" is in
 *    the key rather than only in a row.
 * 3. **A random token, never the grant id or the filename.** The filename is
 *    the caller's and would put their text in our key space; the grant id is
 *    handed back to the caller, and a key derived from it would let anybody
 *    holding one grant compute another's object address.
 */
export const STAGING_PREFIX = "uploads/staging";

export function stagingKey(policyKey: string, token: string, ext: string): string {
  return `${STAGING_PREFIX}/${policyKey}/${token}.${ext}`;
}

/**
 * Key for a variant derived from an original (WebP/thumb/card/full …), grouped
 * under the original's hash so an asset's objects live together:
 * `media/<originalChecksum>/<variant>.<ext>`.
 */
export function variantKey(
  originalChecksum: string,
  variant: string,
  ext: string,
  scope?: { organizationId: string; policyId: string | null },
): string {
  // The same bytes in two organisations, or under two policies, are two sets of
  // cuts (F-413): a focal point or a different rendition width on one must not
  // move the other's files. Without a scope the key is the one older rows hold.
  const owner = scope ? `${scope.organizationId}/${scope.policyId ?? "default"}/` : "";
  return `media/${originalChecksum}/${owner}${variant}.${ext}`;
}

/** Join the public base URL and an object key with exactly one slash between. */
export function joinPublicUrl(baseUrl: string, key: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;
}

/**
 * Path of the public media proxy for an asset (optionally a named variant):
 * `/media/<assetId>` or `/media/<assetId>/<variant>`. This is the URL we hand
 * out — never the raw bucket URL — so the storage layout stays private and we
 * control caching/headers.
 */
export function mediaPath(assetId: string, variant?: string): string {
  return variant ? `/media/${assetId}/${variant}` : `/media/${assetId}`;
}
