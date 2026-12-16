/**
 * Typed SEO metadata for a content entry (M8). The stored `Entry.seo` used to be
 * a free-form blob; this module gives it a validated shape on write and a
 * predictable one on read. Field names track the Next.js Metadata API loosely so
 * the storefront can map them with minimal glue.
 */

import { normalisePath } from "../../seo/url-path.js";

export type TwitterCard = "summary" | "summary_large_image";

/** The canonical SEO shape after normalization (what we persist / resolve). */
export interface SeoInput {
  metaTitle?: string | null;
  metaDescription?: string | null;
  /** Asset id of the Open Graph image (resolved to a URL on public read in T8.2). */
  ogImage?: string | null;
  ogType?: string | null;
  canonicalPath?: string | null;
  noindex?: boolean;
  keywords?: string[];
  twitterCard?: TwitterCard | null;
}

const MAX = {
  metaTitle: 120,
  metaDescription: 320,
  ogType: 40,
  canonicalPath: 512,
  keyword: 60,
  keywords: 20,
} as const;

const TWITTER_CARDS: ReadonlySet<string> = new Set(["summary", "summary_large_image"]);

// Legacy blobs stored `{ title, description, ogImage }`; map them onto the new
// keys so an old panel (or already-seeded content) still validates and reads.
const LEGACY_KEYS: Record<string, keyof SeoInput> = {
  title: "metaTitle",
  description: "metaDescription",
};

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  "metaTitle",
  "metaDescription",
  "ogImage",
  "ogType",
  "canonicalPath",
  "noindex",
  "keywords",
  "twitterCard",
]);

export interface SeoValidationResult {
  ok: boolean;
  /** Per-field error messages (empty when ok). */
  errors: Record<string, string>;
  /** The normalized value (present when ok); null when the input was empty. */
  value?: SeoInput | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function trimmedString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s === "" ? null : s;
}

/**
 * Validates + normalizes an SEO input into the canonical shape. Unknown keys,
 * wrong types, and over-length values are rejected. Legacy `title`/`description`
 * keys are mapped onto `metaTitle`/`metaDescription`. `null`/`undefined`/`{}`
 * normalize to `null` (no SEO).
 */
export function validateSeo(input: unknown): SeoValidationResult {
  const errors: Record<string, string> = {};
  if (input == null) return { ok: true, errors, value: null };
  if (!isRecord(input)) {
    return { ok: false, errors: { seo: "SEO must be an object." } };
  }

  // Fold legacy keys onto the canonical ones (canonical wins if both present).
  const raw: Record<string, unknown> = { ...input };
  for (const [legacy, target] of Object.entries(LEGACY_KEYS)) {
    if (legacy in raw && !(target in raw)) raw[target] = raw[legacy];
    delete raw[legacy];
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) errors[key] = "Unknown SEO field.";
  }

  const out: SeoInput = {};

  const metaTitle = trimmedString(raw.metaTitle);
  if (raw.metaTitle != null && metaTitle === null && typeof raw.metaTitle !== "string") {
    errors.metaTitle = "metaTitle must be a string.";
  } else if (metaTitle && metaTitle.length > MAX.metaTitle) {
    errors.metaTitle = `metaTitle must be at most ${MAX.metaTitle} characters.`;
  } else if (metaTitle) {
    out.metaTitle = metaTitle;
  }

  const metaDescription = trimmedString(raw.metaDescription);
  if (
    raw.metaDescription != null &&
    metaDescription === null &&
    typeof raw.metaDescription !== "string"
  ) {
    errors.metaDescription = "metaDescription must be a string.";
  } else if (metaDescription && metaDescription.length > MAX.metaDescription) {
    errors.metaDescription = `metaDescription must be at most ${MAX.metaDescription} characters.`;
  } else if (metaDescription) {
    out.metaDescription = metaDescription;
  }

  const ogImage = trimmedString(raw.ogImage);
  if (raw.ogImage != null && ogImage === null && typeof raw.ogImage !== "string") {
    errors.ogImage = "ogImage must be an asset id string.";
  } else if (ogImage) {
    out.ogImage = ogImage;
  }

  const ogType = trimmedString(raw.ogType);
  if (ogType && ogType.length > MAX.ogType) {
    errors.ogType = `ogType must be at most ${MAX.ogType} characters.`;
  } else if (ogType) {
    out.ogType = ogType;
  }

  const canonicalPath = trimmedString(raw.canonicalPath);
  if (canonicalPath && !canonicalPath.startsWith("/")) {
    errors.canonicalPath = "canonicalPath must be a root-relative path starting with '/'.";
  } else if (canonicalPath && canonicalPath.length > MAX.canonicalPath) {
    errors.canonicalPath = `canonicalPath must be at most ${MAX.canonicalPath} characters.`;
  } else if (canonicalPath) {
    /**
     * 🔴 Stored NORMALISED (M65 T65.2), by the same `normalisePath` the redirect
     * table and the not-found collector key on.
     *
     * An operator who types `/Shoes/` means the page at `/shoes` — those are one
     * URL to every router. Stored verbatim, it becomes a canonical STATEMENT
     * naming a URL that redirects, which is precisely the defect a canonical
     * exists to prevent, and it also stops the reverse lookup ("what is the
     * canonical for this path") from finding the entry at all.
     *
     * Normalising here rather than only on read is what makes the two agree:
     * a value corrected at every reader is a value each new reader can forget
     * to correct.
     */
    const normalised = normalisePath(canonicalPath);
    if (!normalised) {
      errors.canonicalPath = "canonicalPath must be a root-relative path starting with '/'.";
    } else {
      out.canonicalPath = normalised;
    }
  }

  if (raw.noindex !== undefined) {
    if (typeof raw.noindex !== "boolean") errors.noindex = "noindex must be a boolean.";
    else if (raw.noindex) out.noindex = true;
  }

  if (raw.keywords !== undefined) {
    if (!Array.isArray(raw.keywords) || raw.keywords.some((k) => typeof k !== "string")) {
      errors.keywords = "keywords must be an array of strings.";
    } else {
      const cleaned = [...new Set(raw.keywords.map((k) => (k as string).trim()).filter(Boolean))];
      if (cleaned.length > MAX.keywords) {
        errors.keywords = `keywords must have at most ${MAX.keywords} entries.`;
      } else if (cleaned.some((k) => k.length > MAX.keyword)) {
        errors.keywords = `each keyword must be at most ${MAX.keyword} characters.`;
      } else if (cleaned.length > 0) {
        out.keywords = cleaned;
      }
    }
  }

  const twitterCard = trimmedString(raw.twitterCard);
  if (twitterCard && !TWITTER_CARDS.has(twitterCard)) {
    errors.twitterCard = "twitterCard must be 'summary' or 'summary_large_image'.";
  } else if (twitterCard) {
    out.twitterCard = twitterCard as TwitterCard;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  // An input that carried nothing usable normalizes to null (no SEO).
  return { ok: true, errors, value: Object.keys(out).length > 0 ? out : null };
}
