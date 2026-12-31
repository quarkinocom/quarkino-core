import { ValidationError } from "../../utils/app-error.js";
import type { UploadPolicy } from "../../generated/prisma/client.js";
import { TARGET_NAME_PATTERN } from "../../lib/storage/targets.js";
import {
  isLocationConfigured,
  isPublicLocation,
  locationForWrite,
} from "../../lib/storage/s3-storage.js";

/**
 * What an upload policy IS, and what makes one invalid (M36 T36.1a).
 *
 * Pure — no database, no request. The write path calls it before storing a
 * policy and the enforcement path (T36.1c) reads the stored row back through
 * the same shapes, so an operator cannot save a rule the enforcer would then
 * have to interpret.
 *
 * Sizes are integer bytes throughout (D36.5). The precedent stores float
 * megabytes, and `10.0` MB is not a number of bytes anyone can assert against.
 */

/** The wildcard entry meaning "any type", carried over from the setting it replaces. */
export const MIME_WILDCARD = "*";

/**
 * `type/subtype`, with the parameter part rejected rather than ignored.
 *
 * A policy is an allow-list compared against a sniffed type, and
 * `text/plain; charset=utf-8` would never equal the `text/plain` the sniffer
 * produces — so it is refused at write time, where somebody can fix it, rather
 * than silently matching nothing at upload time.
 */
const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** A leading dot is optional; the stored form never has one. */
const EXTENSION_RE = /^[a-z0-9]{1,16}$/;

/** The asset kinds a policy may name. Mirrors the `AssetKind` enum. */
export const POLICY_KINDS = ["IMAGE", "VIDEO", "RAW", "SVG"] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

/** Lower-snake, like every other machine key in this codebase. */
const KEY_RE = /^[a-z][a-z0-9_]*$/;

/**
 * A cap on the rendition set, because it is a CPU and storage multiplier: every
 * name is another encode of every accepted image and another stored object.
 */
export const MAX_RENDITIONS = 12;
/** Nothing sensible asks for a rendition wider than the pipeline's own ceiling. */
export const MAX_RENDITION_DIMENSION = 8000;

/**
 * How a rendition with BOTH a width and a height fills its box (#145).
 *
 * `cover` fills it and crops the overflow, anchored at the asset's focal point:
 * what a rendition with a height has always done, and the default. `contain`
 * fits the whole image inside the box, aspect kept, nothing cropped and nothing
 * padded, so one side may come out shorter than the box. With no height there is
 * no box and the two are the same resize.
 */
export const RENDITION_FITS = ["cover", "contain"] as const;
export type RenditionFit = (typeof RENDITION_FITS)[number];

/** What a rendition is encoded as. `webp` is the default: what every rendition has always been. */
export const RENDITION_FORMATS = ["webp", "avif", "jpeg", "png"] as const;
export type RenditionFormat = (typeof RENDITION_FORMATS)[number];

/**
 * The quality each encoding is made at when a rendition names none; `png` keeps
 * every pixel and has none.
 *
 * WebP at 75: on a shop's own product photographs it is about 18% lighter than
 * the 80 it was, at the same widths, and it is what the common image services
 * send.
 */
export const DEFAULT_QUALITY: Readonly<Record<RenditionFormat, number | null>> = {
  webp: 75,
  avif: 55,
  jpeg: 82,
  png: null,
};

/** One named rendition a policy implies (T36.4a). */
export interface RenditionSpec {
  /** Max width in pixels; absent means "the source width". */
  width?: number;
  /** Max height in pixels; absent means "whatever the width implies". */
  height?: number;
  /** How a width and a height fill the box (#145). Absent means `cover`. */
  fit?: RenditionFit;
  /** The encoding (#145). Absent means `webp`. */
  format?: RenditionFormat;
  /** How hard it is compressed, 1 to 100. Absent means its encoding's own (`DEFAULT_QUALITY`). */
  quality?: number;
  /**
   * Extracted from a video rather than resized from an image — a poster frame.
   * The offset is in whole seconds from the start.
   */
  fromVideoAtSec?: number;
}

export type RenditionSet = Record<string, RenditionSpec>;

/** The per-kind byte caps that override `maxBytes` for the kinds they name. */
export type KindMaxBytes = Partial<Record<PolicyKind, number>>;

/**
 * The stored policy, read back as the enforcer needs it.
 *
 * Deliberately a plain shape rather than the Prisma row: the enforcement
 * function is a pure function of `(policy, file)` and a test must be able to
 * build one without a database (T36.1c AC6).
 */
export interface ResolvedUploadPolicy {
  id: string;
  key: string;
  minFiles: number;
  maxFiles: number;
  minBytes: number;
  maxBytes: number;
  kindMaxBytes: KindMaxBytes;
  allowedMimeTypes: string[];
  allowedExtensions: string[];
  allowedKinds: string[];
  isPrivate: boolean;
  /** The named storage target objects accepted here go to; null is the default (M60 T60.9). */
  storageTarget: string | null;
  renditionSet: RenditionSet;
}

/**
 * Refuse a policy write with a keyed 422.
 *
 * `field` names the input that is wrong, so the panel highlights it rather than
 * showing a banner over a form with eleven inputs on it. The field's own value
 * is the message KEY, which the error handler localises (M27 T27.4).
 */
function refuse(
  field: string,
  messageKey: string,
  params?: Record<string, string | number>,
): never {
  throw new ValidationError({ [field]: messageKey }, { messageKey, ...(params ? { params } : {}) });
}

/** A key is the address every field configuration points at; it is checked before it is stored. */
export function assertPolicyKey(key: string): void {
  if (!KEY_RE.test(key)) refuse("key", "upload_policy.key_invalid", { key });
}

function assertInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    refuse(field, "upload_policy.size_not_integer", { field });
  }
}

/** Normalise and validate a MIME allow-list. Lower-cased, de-duplicated, order kept. */
export function normalizeMimeTypes(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    if (!value) continue;
    if (value !== MIME_WILDCARD && !MIME_RE.test(value)) {
      refuse("allowedMimeTypes", "upload_policy.mime_invalid", { value });
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** Normalise and validate an extension allow-list. A leading dot is accepted and dropped. */
export function normalizeExtensions(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim().toLowerCase().replace(/^\./, "");
    if (!value) continue;
    if (!EXTENSION_RE.test(value)) {
      refuse("allowedExtensions", "upload_policy.extension_invalid", { value });
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** Validate a kind allow-list against the asset kinds that exist. */
export function normalizeKinds(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim().toUpperCase();
    if (!value) continue;
    if (!(POLICY_KINDS as readonly string[]).includes(value)) {
      refuse("allowedKinds", "upload_policy.kind_unknown", { value });
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/** Validate the per-kind cap map: known kinds, integer byte values. */
export function normalizeKindMaxBytes(value: unknown): KindMaxBytes {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    refuse("kindMaxBytes", "upload_policy.kind_max_bytes_invalid");
  }
  const out: KindMaxBytes = {};
  for (const [kind, bytes] of Object.entries(value as Record<string, unknown>)) {
    const upper = kind.toUpperCase();
    if (!(POLICY_KINDS as readonly string[]).includes(upper)) {
      refuse("kindMaxBytes", "upload_policy.kind_unknown", { value: kind });
    }
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes <= 0) {
      refuse("kindMaxBytes", "upload_policy.size_not_integer", { field: `kindMaxBytes.${kind}` });
    }
    out[upper as PolicyKind] = bytes;
  }
  return out;
}

/**
 * Validate a rendition set (T36.4a AC5).
 *
 * An unbounded set is a CPU and storage multiplier, so the count and the
 * dimensions are both capped — a policy is a security boundary in one direction
 * and a cost boundary in the other.
 */
export function normalizeRenditionSet(value: unknown): RenditionSet {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    refuse("renditionSet", "upload_policy.rendition_set_invalid");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_RENDITIONS) {
    refuse("renditionSet", "upload_policy.too_many_renditions", { max: MAX_RENDITIONS });
  }
  const out: RenditionSet = {};
  for (const [name, spec] of entries) {
    if (!KEY_RE.test(name)) {
      refuse("renditionSet", "upload_policy.rendition_name_invalid", { value: name });
    }
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      refuse("renditionSet", "upload_policy.rendition_invalid", { value: name });
    }
    const { width, height, fromVideoAtSec, fit, format, quality } = spec as Record<string, unknown>;
    const out_: RenditionSpec = {};
    for (const [field, raw] of [
      ["width", width],
      ["height", height],
    ] as const) {
      if (raw === undefined) continue;
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
        refuse("renditionSet", "upload_policy.rendition_invalid", { value: `${name}.${field}` });
      }
      if (raw > MAX_RENDITION_DIMENSION) {
        refuse("renditionSet", "upload_policy.rendition_too_large", {
          max: MAX_RENDITION_DIMENSION,
        });
      }
      out_[field] = raw;
    }
    for (const [field, raw, allowed] of [
      ["fit", fit, RENDITION_FITS],
      ["format", format, RENDITION_FORMATS],
    ] as const) {
      if (raw === undefined) continue;
      // An image's choice: a frame taken from a video is not resized or re-encoded here.
      if (
        typeof raw !== "string" ||
        !(allowed as readonly string[]).includes(raw) ||
        fromVideoAtSec !== undefined
      ) {
        refuse("renditionSet", "upload_policy.rendition_invalid", { value: `${name}.${field}` });
      }
      (out_ as Record<string, unknown>)[field] = raw;
    }
    if (quality !== undefined) {
      if (
        typeof quality !== "number" ||
        !Number.isInteger(quality) ||
        quality < 1 ||
        quality > 100 ||
        // Nothing to lower: a PNG keeps every pixel, and a video's frame is not encoded here.
        format === "png" ||
        fromVideoAtSec !== undefined
      ) {
        refuse("renditionSet", "upload_policy.rendition_invalid", { value: `${name}.quality` });
      }
      out_.quality = quality;
    }
    if (fromVideoAtSec !== undefined) {
      if (
        typeof fromVideoAtSec !== "number" ||
        !Number.isInteger(fromVideoAtSec) ||
        fromVideoAtSec < 0
      ) {
        refuse("renditionSet", "upload_policy.rendition_invalid", {
          value: `${name}.fromVideoAtSec`,
        });
      }
      out_.fromVideoAtSec = fromVideoAtSec;
    }
    out[name] = out_;
  }
  return out;
}

/** Everything a caller may set on a policy. `key` is create-only. */
export interface UploadPolicyInput {
  key?: string;
  name?: string;
  description?: string | null;
  minFiles?: number;
  maxFiles?: number;
  minBytes?: number;
  maxBytes?: number;
  kindMaxBytes?: unknown;
  allowedMimeTypes?: string[];
  allowedExtensions?: string[];
  allowedKinds?: string[];
  isPrivate?: boolean;
  storageTarget?: string | null;
  renditionSet?: unknown;
}

/** The validated, storable form of {@link UploadPolicyInput}. */
export interface NormalizedUploadPolicy {
  key?: string;
  name?: string;
  description?: string | null;
  minFiles?: number;
  maxFiles?: number;
  minBytes?: number;
  maxBytes?: number;
  kindMaxBytes?: KindMaxBytes;
  allowedMimeTypes?: string[];
  allowedExtensions?: string[];
  allowedKinds?: string[];
  isPrivate?: boolean;
  storageTarget?: string | null;
  renditionSet?: RenditionSet;
}

/**
 * Validate and normalise a create or a patch.
 *
 * `existing` supplies the bounds a patch does not mention: raising `minBytes`
 * above a `maxBytes` that is not in the request is still an inverted range, and
 * checking only what the request happens to carry is how one arrives.
 */
export function normalizeUploadPolicy(
  input: UploadPolicyInput,
  existing?: Pick<
    ResolvedUploadPolicy,
    "minFiles" | "maxFiles" | "minBytes" | "maxBytes" | "isPrivate" | "storageTarget"
  >,
): NormalizedUploadPolicy {
  const out: NormalizedUploadPolicy = {};

  if (input.key !== undefined) {
    assertPolicyKey(input.key);
    out.key = input.key;
  }
  if (input.name !== undefined) {
    if (!input.name.trim()) refuse("name", "upload_policy.name_required");
    out.name = input.name.trim();
  }
  if (input.description !== undefined) out.description = input.description;

  for (const field of ["minFiles", "maxFiles", "minBytes", "maxBytes"] as const) {
    const value = input[field];
    if (value === undefined) continue;
    assertInteger(value, field);
    out[field] = value;
  }

  const minFiles = out.minFiles ?? existing?.minFiles ?? 0;
  const maxFiles = out.maxFiles ?? existing?.maxFiles ?? 1;
  const minBytes = out.minBytes ?? existing?.minBytes ?? 0;
  const maxBytes = out.maxBytes ?? existing?.maxBytes;

  if (maxFiles < minFiles) {
    refuse("maxFiles", "upload_policy.files_range_inverted", { min: minFiles, max: maxFiles });
  }
  if (maxFiles < 1) refuse("maxFiles", "upload_policy.max_files_too_small");
  if (maxBytes === undefined) refuse("maxBytes", "upload_policy.max_bytes_required");
  if (maxBytes < minBytes) {
    refuse("maxBytes", "upload_policy.bytes_range_inverted", { min: minBytes, max: maxBytes });
  }
  if (maxBytes < 1) refuse("maxBytes", "upload_policy.max_bytes_too_small");

  if (input.allowedMimeTypes !== undefined) {
    out.allowedMimeTypes = normalizeMimeTypes(input.allowedMimeTypes);
  }
  if (input.allowedExtensions !== undefined) {
    out.allowedExtensions = normalizeExtensions(input.allowedExtensions);
  }
  if (input.allowedKinds !== undefined) out.allowedKinds = normalizeKinds(input.allowedKinds);
  if (input.kindMaxBytes !== undefined)
    out.kindMaxBytes = normalizeKindMaxBytes(input.kindMaxBytes);
  if (input.renditionSet !== undefined)
    out.renditionSet = normalizeRenditionSet(input.renditionSet);
  if (input.isPrivate !== undefined) out.isPrivate = input.isPrivate;
  if (input.storageTarget !== undefined) {
    out.storageTarget = normalizeStorageTarget(input.storageTarget);
  }

  // 🔒 AC 4, and it is checked against the RESULT rather than against the
  // request. A patch can arrive as either half — pointing an already-private
  // policy at a public target, or marking an already-targeted policy private —
  // and validating only what the request mentions would let the second one
  // through. `existing` is what makes the pair visible from either side.
  const isPrivate = out.isPrivate ?? existing?.isPrivate ?? false;
  const target =
    out.storageTarget !== undefined ? out.storageTarget : (existing?.storageTarget ?? null);
  // The default bucket too (#158, finding 4). A private policy with no target
  // writes to the ACTIVE location, and that used to be skipped here — so a
  // public-read default bucket held every form file and receipt where anyone
  // with the key could read it. The upload path checks again, for what changes
  // after this write.
  if (isPrivate) {
    const location = locationForWrite(target, true);
    if (isPublicLocation(location)) {
      refuse("storageTarget", "upload_policy.private_on_public_target", { target: location });
    }
  }

  return out;
}

/**
 * A target name that names a place that exists, or null for the default.
 *
 * ## Refused HERE, at configuration time (AC 2)
 *
 * The alternative is to accept the name and discover at upload time that
 * nothing is configured under it. That failure lands on a visitor, hours later,
 * as a 500 on an upload — and the operator who made the typo is not the person
 * who sees it. Refusing the write puts the error in front of the one person who
 * can fix it, at the moment they can.
 *
 * An empty string normalises to null rather than being refused: a form that
 * submits its "default" option as "" is saying default, and answering that with
 * a validation error about a target named "" helps nobody.
 */
function normalizeStorageTarget(raw: string | null): string | null {
  const name = raw?.trim().toLowerCase() ?? "";
  if (!name) return null;
  if (!TARGET_NAME_PATTERN.test(name)) {
    refuse("storageTarget", "upload_policy.storage_target_invalid", { target: name });
  }
  // Any configured location since #158 — `local` and `s3` included, so a rule
  // can keep private files on the disk while public ones go to a bucket.
  if (!isLocationConfigured(name)) {
    refuse("storageTarget", "upload_policy.storage_target_unknown", { target: name });
  }
  return name;
}

/** Read a stored row into the shape the enforcer and the pipeline use. */
export function resolvePolicy(row: UploadPolicy): ResolvedUploadPolicy {
  return {
    id: row.id,
    key: row.key,
    minFiles: row.minFiles,
    maxFiles: row.maxFiles,
    minBytes: row.minBytes,
    maxBytes: row.maxBytes,
    kindMaxBytes: (row.kindMaxBytes ?? {}) as KindMaxBytes,
    allowedMimeTypes: row.allowedMimeTypes,
    allowedExtensions: row.allowedExtensions,
    allowedKinds: row.allowedKinds,
    isPrivate: row.isPrivate,
    storageTarget: row.storageTarget,
    renditionSet: (row.renditionSet ?? {}) as RenditionSet,
  };
}

/** The effective byte ceiling for one kind: its own cap, or the policy's. */
export function maxBytesForKind(policy: ResolvedUploadPolicy, kind: string): number {
  const specific = policy.kindMaxBytes[kind.toUpperCase() as PolicyKind];
  return specific ?? policy.maxBytes;
}
