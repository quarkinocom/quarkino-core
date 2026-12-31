/**
 * Maps an `Asset` row to the public DTO. Every URL is our own **proxy** path
 * (`/media/...`), never the raw bucket URL, so the storage layout stays private
 * and we control caching. `baseUrl` is the API's public origin
 * (config.PUBLIC_APP_URL).
 */
import type { Asset } from "../../generated/prisma/client.js";
import type { AssetKind, AssetScanStatus } from "../../generated/prisma/enums.js";
import { focalPointOf, type ImageVariant } from "../../services/media/image-pipeline.js";
import { mediaPath } from "../../lib/storage/keys.js";
import { cutPath, pictureName, type FocalColumns } from "../../services/media/picture-address.js";

export interface AssetVariantDto {
  /** Null for a private file: it is opened through a signed link, never at an address. */
  url: string | null;
  width: number;
  height: number;
  /** The encoding; absent means webp, as every variant was before it was settable (#145). */
  format?: string;
}

/**
 * A video's poster (#1129): the image a player shows before the video plays.
 *
 * Its renditions travel with it, so a client can give the player the size it
 * needs rather than the full image. WHATWG issue #10378 asks for responsive
 * posters for the same reason.
 */
export interface AssetPosterDto {
  id: string;
  isPrivate: boolean;
  url: string | null;
  variants: Record<string, AssetVariantDto>;
}

/** An asset with its poster loaded, which is what {@link toAssetDto} needs (#1129). */
export type AssetWithPoster = Asset & { poster: Asset | null };

export interface AssetScanDto {
  status: AssetScanStatus;
  scannedAt: string | null;
  detail: string | null;
}

/** What the scanner said of a file, for an operator. */
export function scanOf(asset: Asset): AssetScanDto {
  return {
    status: asset.scanStatus,
    scannedAt: asset.scannedAt?.toISOString() ?? null,
    detail: asset.scanDetail,
  };
}

export interface AssetDto {
  id: string;
  kind: AssetKind;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  originalName: string;
  /** What a screen reader says, by locale. Empty when nobody has written one. */
  altText: Record<string, string>;
  /** A title and a caption a page may print, by locale. */
  title: Record<string, string>;
  caption: Record<string, string>;
  /**
   * The folder an operator filed the asset under. Present only on what the
   * admin API answers: it is how the library is organised, not content.
   */
  folder?: string | null;
  /**
   * What the virus scanner said of the file (#349), on the admin API only. It is
   * served when `CLEAN` or `SKIPPED` (`services/media/scan/resolution.ts`).
   */
  scan?: AssetScanDto;
  /**
   * Whether the file is private (#178). A private file is never served at an
   * address: `GET /media/{id}` refuses it, so its `url` and every variant's are
   * null, and it is opened through a short-lived signed link instead.
   */
  isPrivate: boolean;
  /** Best default rendition: the full-res WebP for images, the file for videos. Null when private. */
  url: string | null;
  /** Named renditions (images): webp/thumb/card/full. Empty for videos. */
  variants: Record<string, AssetVariantDto>;
  /**
   * Where the subject is, as FRACTIONS of the original's own dimensions (M60
   * T60.8 AC 5). `{ x: 0.5, y: 0.5 }` is the centre.
   *
   * Exposed rather than kept server-side because a hotspot is not a crop: the
   * server spends it on the renditions IT derives, and a front end that crops
   * further — a hero that is 21:9 on a desktop and 4:5 on a phone — needs the
   * same point to crop around. Withholding it would leave every client to
   * guess the middle, which is the complaint this feature exists to answer.
   *
   * Null when nobody has set one. That is not the same as the centre: one is a
   * person saying the middle is right, the other is nobody having looked.
   */
  focalPoint: { x: number; y: number } | null;
  /**
   * The image a player shows before this video plays (#1129). Null for a video
   * with none, and for every asset that is not a video.
   */
  poster: AssetPosterDto | null;
  createdAt: string;
}

/** A stored map of locale to text, read defensively: the column is JSON. */
function textMap(value: unknown): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** The columns a picture's addresses are made of. */
export type PicturedAsset = Pick<
  Asset,
  "id" | "kind" | "isPrivate" | "variants" | "originalName" | "title" | "width" | "height"
> &
  FocalColumns;

/**
 * A picture inside another answer (a card, a basket's line, a category): what a
 * page needs to draw it at the right size, and no more of the file than that.
 */
export interface PictureDto {
  url: string;
  width: number | null;
  height: number | null;
  variants: Record<string, AssetVariantDto>;
}

/** The {@link PictureDto} of an asset; null for a private file, which has no address. */
export function toPictureDto(asset: PicturedAsset, baseUrl: string): PictureDto | null {
  const { url, variants } = renditionsOf(asset, baseUrl);
  return url === null ? null : { url, width: asset.width, height: asset.height, variants };
}

/**
 * One address, for an answer that holds a picture as a string: its best
 * rendition; null for a private file.
 */
export function pictureUrl(asset: PicturedAsset, baseUrl: string): string | null {
  return renditionsOf(asset, baseUrl).url;
}

/**
 * The address of a person's own picture: its `card` size, else its best one.
 *
 * Never the original, which carries what a phone's camera wrote into it, the
 * place included; and with no name, because the file's is that person's words.
 */
export function avatarUrlOf(asset: PicturedAsset | null | undefined): string | null {
  if (!asset) return null;
  const { url, variants } = renditionsOf(asset, "", "");
  return variants.card?.url ?? url;
}

/**
 * The default URL and the named renditions, as proxy paths.
 *
 * A private file answers null for each (#178): the proxy refuses it, so an
 * address would only announce that the file exists. The renditions are still
 * listed, with their sizes, because a signed link is minted per variant.
 */
function renditionsOf(
  asset: PicturedAsset,
  baseUrl: string,
  name = pictureName(asset),
): { isPrivate: boolean; url: string | null; variants: Record<string, AssetVariantDto> } {
  const raw = (asset.variants ?? {}) as unknown as Record<string, ImageVariant>;
  const at = (variant?: string) => {
    if (asset.isPrivate) return null;
    const cut = variant === undefined ? undefined : raw[variant];
    return (
      baseUrl +
      (variant !== undefined && cut ? cutPath(asset, variant, cut, name) : mediaPath(asset.id))
    );
  };
  const variants: Record<string, AssetVariantDto> = {};
  for (const [name, variant] of Object.entries(raw)) {
    variants[name] = {
      url: at(name),
      width: variant.width,
      height: variant.height,
      ...(variant.format ? { format: variant.format } : {}),
    };
  }
  const defaultVariant = asset.kind === "IMAGE" && raw.webp ? "webp" : undefined;
  return { isPrivate: asset.isPrivate, url: at(defaultVariant), variants };
}

/**
 * The public DTO.
 *
 * Takes the asset WITH its poster: a mapper handed a bare row would answer
 * `poster: null` for a video that has one, and nothing would say so. The type
 * makes every caller load it, through `withPosters` in `services/media`.
 */
export function toAssetDto(
  asset: AssetWithPoster,
  baseUrl: string,
  options: { admin?: boolean } = {},
): AssetDto {
  const { isPrivate, url, variants } = renditionsOf(asset, baseUrl);

  return {
    id: asset.id,
    kind: asset.kind,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    durationSec: asset.durationSec,
    originalName: asset.originalName,
    altText: textMap(asset.altText),
    title: textMap(asset.title),
    caption: textMap(asset.caption),
    ...(options.admin
      ? {
          folder: asset.folder,
          scan: scanOf(asset),
        }
      : {}),
    isPrivate,
    url,
    variants,
    // Both or neither — a half-set point is not a point, and the columns are
    // only ever written together.
    focalPoint: focalPointOf(asset),
    poster: asset.poster ? { id: asset.poster.id, ...renditionsOf(asset.poster, baseUrl) } : null,
    createdAt: asset.createdAt.toISOString(),
  };
}
