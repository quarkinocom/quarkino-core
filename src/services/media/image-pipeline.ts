/**
 * Image pipeline — turns an uploaded image into a set of light, modern WebP
 * renditions stored in object storage.
 *
 * For every accepted image we store the untouched original (canonical, for
 * download / re-processing) plus WebP variants: a full-resolution `webp` and
 * the sized renditions of `IMAGE_VARIANT_WIDTHS`. Variants are stripped of EXIF
 * and orientation-normalized. Their storage keys derive from the original's
 * checksum, so the same bytes always produce the same keys (deterministic).
 */
import sharp, { type Sharp } from "sharp";
import { MediaTooLargeError, UnsupportedMediaError } from "../../utils/app-error.js";
import { sha256Hex, variantKey } from "../../lib/storage/keys.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import {
  DEFAULT_QUALITY,
  type RenditionFormat,
  type RenditionSet,
  type RenditionSpec,
} from "./upload-policy.js";

/** Image types we accept for upload. SVG is intentionally excluded (script risk). */
const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Hard caps — reject anything larger before spending CPU on it. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_IMAGE_DIMENSION = 8000; // px on either side

/**
 * Sized WebP renditions (max width, aspect preserved, never upscaled).
 *
 * Each step is at most twice the one before, so a browser choosing from them
 * (`srcset`) is never sent far more pixels than the place asks for: with
 * nothing between 600 and 1600, a place 650 pixels wide took the 1600.
 */
export const IMAGE_VARIANT_WIDTHS = {
  thumb: 200,
  small: 400,
  card: 600,
  medium: 800,
  large: 1200,
  full: 1600,
} as const;

/**
 * The variant set produced when no policy names one.
 *
 * Derived from `IMAGE_VARIANT_WIDTHS` rather than retyped, so "the default
 * policy produces exactly what the constant produces now" (T36.4a AC3) is an
 * assertion about one number rather than about two that happen to agree.
 */
export const DEFAULT_IMAGE_RENDITIONS: RenditionSet = {
  webp: {},
  ...Object.fromEntries(Object.entries(IMAGE_VARIANT_WIDTHS).map(([n, w]) => [n, { width: w }])),
};

export interface ImageVariant {
  key: string;
  url: string;
  width: number;
  height: number;
  /** The encoding (#145). Absent on a variant made before it was settable: webp. */
  format?: RenditionFormat;
  /** A digest of the bytes, which the address of the cut is versioned by. Absent on an older one. */
  digest?: string;
  /** The quality it was encoded at. Absent on an older one, and on a PNG, which has none. */
  quality?: number;
}

/** The file extension a format is stored under. */
const EXTENSION: Record<RenditionFormat, string> = {
  webp: "webp",
  avif: "avif",
  jpeg: "jpg",
  png: "png",
};

export interface ProcessedImage {
  /** Content-addressed key of the stored original. */
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  /** Oriented intrinsic dimensions of the image. */
  width: number;
  height: number;
  checksum: string;
  /** `webp` (full-res) and the sized ones, each a stored rendition. */
  variants: Record<string, ImageVariant>;
}

export function isSupportedImageMime(mimeType: string): boolean {
  return ALLOWED_IMAGE_MIME.has(mimeType.toLowerCase());
}

/**
 * Validate, optimize, and store an image and its variants. Throws
 * {@link UnsupportedMediaError} / {@link MediaTooLargeError} on bad input;
 * otherwise returns everything the caller needs to persist an `Asset`.
 */
export async function processImage(
  input: {
    body: Buffer;
    contentType: string;
    renditions?: RenditionSet;
    /** Where the subject is, for renditions that CROP. Absent means the centre. */
    focal?: FocalPoint;
    /**
     * The original as it is ALREADY STORED, for a caller re-deriving renditions
     * from bytes it read back out of storage (M60 T60.8).
     *
     * Without it this function stores the original again. That is harmless —
     * the key is content-addressed, so the second write lands on the first —
     * but it is a full re-upload of the original for a call that only wanted
     * new renditions, and on a library-wide pass that is one re-upload per
     * asset. Given it, the original is neither hashed nor written, and the
     * variant keys stay derived from the checksum the row already carries.
     */
    stored?: { storageKey: string; checksum: string };
    /** Whose cuts these are (F-413): the organisation and the policy that made them. */
    scope?: { organizationId: string; policyId: string | null };
  },
  storage: MediaStorage,
): Promise<ProcessedImage> {
  const { body, contentType } = input;

  if (!isSupportedImageMime(contentType)) {
    throw new UnsupportedMediaError({
      messageKey: "media.unsupported_image_type",
      params: { type: contentType },
    });
  }
  if (body.length > MAX_IMAGE_BYTES) {
    throw new MediaTooLargeError({
      messageKey: "media.image_too_large",
      params: { mb: Math.round(MAX_IMAGE_BYTES / (1024 * 1024)) },
    });
  }

  // `.rotate()` bakes in EXIF orientation; the encoders below drop all other
  // metadata by default, so outputs are clean and orientation-normalized.
  const base = sharp(body, { failOn: "error" }).rotate();

  const meta = await base.metadata();
  if (!meta.width || !meta.height) {
    throw new UnsupportedMediaError({ messageKey: "media.could_not_read_image_dimensions" });
  }
  if (meta.width > MAX_IMAGE_DIMENSION || meta.height > MAX_IMAGE_DIMENSION) {
    throw new MediaTooLargeError({
      messageKey: "media.image_dimensions_too_large",
      params: { max: MAX_IMAGE_DIMENSION, width: meta.width, height: meta.height },
    });
  }

  const checksum = input.stored?.checksum ?? sha256Hex(body);

  const variants: Record<string, ImageVariant> = {};

  /**
   * 🔴 Everything this call writes, so that a call that does not finish leaves
   * nothing behind (#923).
   *
   * A genuine PNG truncated to a third of its bytes — what an interrupted
   * upload actually produces — passes the magic-byte sniff, passes the
   * `metadata()` guard above because its IHDR header is intact, and only runs
   * out inside the first rendition's encoder. The original was written BEFORE
   * that, so the answer was a 500 and the bytes stayed in the bucket with no
   * `Asset` row pointing at them — invisible and permanent, because the orphan
   * report deliberately counts rows without objects and not objects without
   * rows. Every retry of the same broken file added another copy.
   *
   * `input.stored` is never in this list: the caller owns those bytes and is
   * only re-deriving renditions from them.
   */
  const written: string[] = [];

  try {
    // Which renditions to produce is the POLICY's to declare (M36 T36.4a). The
    // default reproduces `IMAGE_VARIANT_WIDTHS` exactly, so a caller that names
    // no set gets the variants this pipeline has always produced.
    const renditions = input.renditions ?? DEFAULT_IMAGE_RENDITIONS;
    for (const [name, spec] of Object.entries(renditions)) {
      // A rendition with no width is the full-resolution re-encode: same pixels,
      // lighter format. `withoutEnlargement` guards against implicit upscaling.
      const variant = await renderVariant(
        base,
        storage,
        checksum,
        name,
        { width: meta.width, height: meta.height },
        spec,
        input.focal,
        input.scope,
      );
      variants[name] = variant;
      written.push(variant.key);
    }
  } catch (error) {
    // Cleanup only — the error is re-thrown exactly as it arrived. What makes a
    // truncated image a 422 is `renderVariant`'s own narrow catch around the
    // decode, not this one (#923).
    await discard(storage, written);
    throw error;
  }

  // The original goes in LAST, after every rendition has decoded successfully.
  // Ordering is not the guarantee on its own — a rendition writes before the
  // next one is attempted — but it means the common failure, an undecodable
  // image, writes nothing at all rather than writing and then deleting.
  const storageKey = input.stored?.storageKey ?? (await storage.put({ body, contentType }));

  return {
    storageKey,
    mimeType: contentType,
    sizeBytes: body.length,
    width: meta.width,
    height: meta.height,
    checksum,
    variants,
  };
}

/**
 * Remove what a failed call wrote, and never let the cleanup become the error.
 *
 * `delete` is documented idempotent, but a storage backend that is unreachable
 * is exactly the condition under which the render failed in the first place —
 * and a cleanup that throws would replace the refusal the caller needs with a
 * different one. The residue of a failed cleanup is what the orphan report is
 * for; the residue of a lost refusal is a caller who cannot tell what happened.
 */
async function discard(storage: MediaStorage, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    try {
      await storage.delete(key);
    } catch {
      // Deliberately swallowed — see above.
    }
  }
}

/**
 * Where the subject of an image is, as fractions of its own dimensions (M60
 * T60.8).
 *
 * Fractions, never pixels (D60.4): a rendition is regenerated at whatever size
 * the policy asks for, and a pixel coordinate stops meaning anything the first
 * time it is.
 */
export interface FocalPoint {
  x: number;
  y: number;
}

/** The middle, which is what `sharp`'s own default crop does. */
export const CENTRE: FocalPoint = { x: 0.5, y: 0.5 };

/**
 * The hotspot an `Asset` row carries, or null.
 *
 * One function rather than the same ternary in the DTO and in the regeneration
 * pass, because it encodes two rules that must not diverge: the columns are
 * BOTH-OR-NEITHER, and they are `Decimal` (the schema forbids `Float`, M38
 * D38.1) so they need converting before anything arithmetic touches them.
 * Typed structurally so this file does not import Prisma's runtime `Decimal`.
 */
export function focalPointOf(row: {
  focalX: { toNumber(): number } | null;
  focalY: { toNumber(): number } | null;
}): FocalPoint | null {
  return row.focalX !== null && row.focalY !== null
    ? { x: row.focalX.toNumber(), y: row.focalY.toNumber() }
    : null;
}

/**
 * The crop position for a hotspot, expressed the way `sharp` accepts one.
 *
 * `sharp`'s `position` takes a gravity or an offset in `left`/`top` pixels of
 * the ALREADY-RESIZED image, which is not a number this function can know. What
 * it can compute is the nine-point gravity nearest the hotspot, and that is
 * what this returns — deliberately coarse, and deliberately not a pixel offset
 * computed from a size that has not been decided yet.
 *
 * Coarse is enough for what the feature is FOR: the complaint is thumbnails
 * that crop through a face, and a face in the upper third survives being
 * anchored to `north` even if it is not centred to the pixel. A pixel-exact
 * anchor would need the resize to happen first and the crop to be applied
 * afterwards, which is two passes of the encoder per rendition for an accuracy
 * nobody has asked for.
 */
export function gravityFor(focal: FocalPoint): string {
  const vertical = focal.y < 1 / 3 ? "north" : focal.y > 2 / 3 ? "south" : "";
  const horizontal = focal.x < 1 / 3 ? "west" : focal.x > 2 / 3 ? "east" : "";
  return `${vertical}${horizontal}` || "centre";
}

async function renderVariant(
  base: Sharp,
  storage: MediaStorage,
  checksum: string,
  name: string,
  original: { width: number; height: number },
  spec: RenditionSpec,
  focal: FocalPoint | undefined,
  scope?: { organizationId: string; policyId: string | null },
): Promise<ImageVariant> {
  const width = Math.min(spec.width ?? original.width, original.width);

  // ⚠️ The two shapes below are NOT variations on one call, and the difference
  // is the whole of AC 2.
  //
  // A rendition with no `height` resizes by width and preserves the aspect
  // ratio. That is what this pipeline has always done, and its output must stay
  // BYTE-IDENTICAL — every thumbnail on every existing instance was produced by
  // it — so the width-only branch passes exactly the options it passed before
  // this milestone: no `height`, no `fit`, no `position`.
  //
  // Measured, not assumed: collapsing the two into one object that always sets
  // `fit` and `position` produces the SAME BYTES today, because with no height
  // `cover` degenerates to the same resize and the position is never consulted.
  // The branch is kept anyway, for the reason the fixture exists — the two are
  // different operations that agree in one case, and a later `height` default
  // added to the shared object would change every thumbnail at once. That break
  // IS caught by the fixture (`focal-point-pipeline.test.ts` FP2).
  //
  // A rendition WITH a `height` is a cover crop, and until this task `height`
  // was declared on `RenditionSpec` and silently dropped (#732). That is where
  // the hotspot is spent: `fit: "cover"` fills the box and discards the
  // overflow, and `position` decides which overflow.
  const resize =
    spec.height === undefined
      ? { width, withoutEnlargement: true }
      : spec.fit === "contain"
        ? // The whole image inside the box (#145): no crop, so no focal point to spend.
          {
            width,
            height: spec.height,
            fit: "inside" as const,
            withoutEnlargement: true,
          }
        : {
            width,
            height: Math.min(spec.height, original.height),
            fit: "cover" as const,
            position: gravityFor(focal ?? CENTRE),
            withoutEnlargement: true,
          };

  // Clone so each rendition starts from the shared, already-rotated pipeline.
  //
  // 🔴 Only the DECODE is wrapped, and the write below is not (#923). A
  // truncated-but-genuine image gets this far — magic bytes, IHDR header and
  // `metadata()` all pass — and runs out of bytes here, which answered 500. A
  // storage outage on the next line is a server fault and must stay one: a
  // `catch` that gave every error a client status is the defect #968 was.
  const format: RenditionFormat = spec.format ?? "webp";
  const quality = spec.quality ?? DEFAULT_QUALITY[format];
  let data: Buffer;
  let info: { width: number; height: number };
  try {
    const sized = base.clone().resize(resize);
    ({ data, info } = await encode(sized, format, quality).toBuffer({ resolveWithObject: true }));
  } catch {
    throw new UnsupportedMediaError({ messageKey: "media.image_undecodable" });
  }

  const key = variantKey(checksum, name, EXTENSION[format], scope);
  const url = storage.publicUrl(
    await storage.put({ body: data, contentType: `image/${format}`, key }),
  );
  const digest = sha256Hex(data).slice(0, 16);
  return {
    key,
    url,
    width: info.width,
    height: info.height,
    format,
    digest,
    ...(quality === null ? {} : { quality }),
  };
}

/**
 * The encoder for a rendition's format (#145), at the quality it is made at.
 * A JPEG has no alpha, so a transparent source is laid on white rather than on
 * the black the encoder would otherwise pick.
 */
function encode(image: Sharp, format: RenditionFormat, quality: number | null): Sharp {
  const at = quality === null ? {} : { quality };
  switch (format) {
    case "webp":
      return image.webp(at);
    case "avif":
      return image.avif(at);
    case "jpeg":
      return image.flatten({ background: "#ffffff" }).jpeg(at);
    case "png":
      return image.png();
  }
}
