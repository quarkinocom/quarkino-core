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
  /** The message key of what is wrong with each field (empty when ok). */
  errors: Record<string, string>;
  /** What each of those messages names. */
  errorParams?: Record<string, Record<string, string | number>>;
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
  const errorParams: Record<string, Record<string, string | number>> = {};
  const refuse = (field: string, key: string, params?: Record<string, string | number>) => {
    errors[field] = key;
    if (params) errorParams[field] = params;
  };
  if (input == null) return { ok: true, errors, value: null };
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: { seo: "validation.type" },
      errorParams: { seo: { type: "object" } },
    };
  }

  // Fold legacy keys onto the canonical ones (canonical wins if both present).
  const raw: Record<string, unknown> = { ...input };
  for (const [legacy, target] of Object.entries(LEGACY_KEYS)) {
    if (legacy in raw && !(target in raw)) raw[target] = raw[legacy];
    delete raw[legacy];
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) refuse(key, "validation.additionalProperties");
  }

  const out: SeoInput = {};

  const metaTitle = trimmedString(raw.metaTitle);
  if (raw.metaTitle != null && metaTitle === null && typeof raw.metaTitle !== "string") {
    refuse("metaTitle", "validation.type", { type: "string" });
  } else if (metaTitle && metaTitle.length > MAX.metaTitle) {
    refuse("metaTitle", "validation.maxLength", { limit: MAX.metaTitle });
  } else if (metaTitle) {
    out.metaTitle = metaTitle;
  }

  const metaDescription = trimmedString(raw.metaDescription);
  if (
    raw.metaDescription != null &&
    metaDescription === null &&
    typeof raw.metaDescription !== "string"
  ) {
    refuse("metaDescription", "validation.type", { type: "string" });
  } else if (metaDescription && metaDescription.length > MAX.metaDescription) {
    refuse("metaDescription", "validation.maxLength", { limit: MAX.metaDescription });
  } else if (metaDescription) {
    out.metaDescription = metaDescription;
  }

  const ogImage = trimmedString(raw.ogImage);
  if (raw.ogImage != null && ogImage === null && typeof raw.ogImage !== "string") {
    refuse("ogImage", "validation.type", { type: "string" });
  } else if (ogImage) {
    out.ogImage = ogImage;
  }

  const ogType = trimmedString(raw.ogType);
  if (ogType && ogType.length > MAX.ogType) {
    refuse("ogType", "validation.maxLength", { limit: MAX.ogType });
  } else if (ogType) {
    out.ogType = ogType;
  }

  const canonicalPath = trimmedString(raw.canonicalPath);
  if (canonicalPath && !canonicalPath.startsWith("/")) {
    refuse("canonicalPath", "entry.seo_path_not_rooted");
  } else if (canonicalPath && canonicalPath.length > MAX.canonicalPath) {
    refuse("canonicalPath", "validation.maxLength", { limit: MAX.canonicalPath });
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
      refuse("canonicalPath", "entry.seo_path_not_rooted");
    } else {
      out.canonicalPath = normalised;
    }
  }

  if (raw.noindex !== undefined) {
    if (typeof raw.noindex !== "boolean") refuse("noindex", "validation.type", { type: "boolean" });
    else if (raw.noindex) out.noindex = true;
  }

  if (raw.keywords !== undefined) {
    if (!Array.isArray(raw.keywords) || raw.keywords.some((k) => typeof k !== "string")) {
      refuse("keywords", "validation.type", { type: "array of strings" });
    } else {
      const cleaned = [...new Set(raw.keywords.map((k) => (k as string).trim()).filter(Boolean))];
      if (cleaned.length > MAX.keywords) {
        refuse("keywords", "validation.maxItems", { limit: MAX.keywords });
      } else if (cleaned.some((k) => k.length > MAX.keyword)) {
        refuse("keywords", "entry.seo_keyword_too_long", { limit: MAX.keyword });
      } else if (cleaned.length > 0) {
        out.keywords = cleaned;
      }
    }
  }

  const twitterCard = trimmedString(raw.twitterCard);
  if (twitterCard && !TWITTER_CARDS.has(twitterCard)) {
    refuse("twitterCard", "validation.enum", { allowed: [...TWITTER_CARDS].join(", ") });
  } else if (twitterCard) {
    out.twitterCard = twitterCard as TwitterCard;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors, errorParams };
  // An input that carried nothing usable normalizes to null (no SEO).
  return { ok: true, errors, value: Object.keys(out).length > 0 ? out : null };
}
