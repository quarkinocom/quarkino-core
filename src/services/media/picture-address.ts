import { createHash } from "node:crypto";
import { mediaPath } from "../../lib/storage/keys.js";
import type { ImageVariant } from "./image-pipeline.js";

/**
 * The address a cut of a picture is given out under: `/media/{id}/{cut}/{name}-{version}.webp`.
 *
 * The version names the bytes, so an address that carries the current one may be
 * kept for a year, and a new cut (a moved focal point, a rebuild) is a new address
 * (F-410). The name is for people and search engines: nothing is looked up by it.
 *
 * In the path and not in a query: a CDN may be told to ignore a query, which would
 * keep an old cut for the year, and Next's image loader refuses an address with one
 * under the pattern its own documentation gives.
 */

/** The focal point as an `Asset` row or a raw read holds it. */
export interface FocalColumns {
  focalX: { toString(): string } | null;
  focalY: { toString(): string } | null;
}

/**
 * What tells one cut from the next: the digest of its bytes where the pipeline
 * recorded one, with its key and size and the focal point the asset holds.
 */
export function cutVersion(asset: FocalColumns, cut: ImageVariant): string {
  const parts = [
    cut.key,
    `${cut.width}x${cut.height}`,
    asset.focalX?.toString() ?? "",
    asset.focalY?.toString() ?? "",
    ...(cut.digest ? [cut.digest] : []),
  ];
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

/** Bytes of the name an address carries: percent-encoded (three for one), it stays under the router's 512. */
const MAX_NAME_BYTES = 120;

const FILE_EXTENSION = /\.[A-Za-z0-9]{1,5}$/;

/** Words joined by hyphens, in whatever script they are written; empty when there are none. */
function readable(text: string): string {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-/, "");
  // By character, never by code unit: half a surrogate pair cannot be encoded.
  let name = "";
  let bytes = 0;
  for (const character of words) {
    bytes += Buffer.byteLength(character);
    if (bytes > MAX_NAME_BYTES) break;
    name += character;
  }
  return name.replace(/-$/, "");
}

/**
 * The picture's name for its address: its title, in the first of its languages
 * by code, so every page gives one address; else the file's own name.
 */
export function pictureName(asset: { title: unknown; originalName: string }): string {
  const titles = Object.entries((asset.title ?? {}) as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : 1,
  );
  for (const [, title] of titles) {
    const name = typeof title === "string" ? readable(title) : "";
    if (name) return name;
  }
  return readable(asset.originalName.replace(FILE_EXTENSION, ""));
}

const EXTENSION: Record<string, string> = { jpeg: "jpg" };

const VERSIONED = /(?:^|-)([0-9a-f]{16})\.[a-z0-9]+$/;

/** The version an address's last segment carries; null when it carries none. */
export function versionIn(file: string | undefined): string | null {
  return VERSIONED.exec(file ?? "")?.[1] ?? null;
}

/** The path of one cut, with its name and its version. */
export function cutPath(
  asset: FocalColumns & { id: string },
  variant: string,
  cut: ImageVariant,
  name: string,
): string {
  const format = cut.format ?? "webp";
  const file = `${name ? `${name}-` : ""}${cutVersion(asset, cut)}.${EXTENSION[format] ?? format}`;
  return `${mediaPath(asset.id, variant)}/${encodeURIComponent(file)}`;
}
