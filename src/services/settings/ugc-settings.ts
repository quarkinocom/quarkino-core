import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";

/**
 * UGC anti-abuse settings (M24 T24.4). All Settings-driven so a project tunes
 * spam heuristics and the report threshold from the panel with no deploy; each
 * has a safe default, so an unset key just uses it.
 */

export const UGC_BANNED_WORDS_KEY = "ugc_banned_words";
export const UGC_MAX_LINKS_KEY = "ugc_max_links";
export const UGC_REPORT_THRESHOLD_KEY = "ugc_report_threshold";
export const UGC_POW_BITS_KEY = "ugc_pow_bits";

export const DEFAULT_UGC_MAX_LINKS = 3;
export const DEFAULT_UGC_REPORT_THRESHOLD = 3;
export const DEFAULT_UGC_POW_BITS = 0; // 0 = proof-of-work disabled

function toClampedInt(
  value: unknown,
  fallback: number,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** Split a comma/newline-separated setting value into a clean, lower-cased list. */
function parseList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim().toLowerCase());
  }
  if (typeof value !== "string") return [];
  return value
    .split(/[,\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export interface UgcAntiAbuseConfig {
  bannedWords: string[];
  maxLinks: number;
  reportThreshold: number;
}

/** The current anti-abuse thresholds (Settings-driven, clamped, with defaults). */
export async function getUgcAntiAbuseConfig(
  organization?: OrganizationContext | null,
): Promise<UgcAntiAbuseConfig> {
  const values = await resolveSettingValues(
    [UGC_BANNED_WORDS_KEY, UGC_MAX_LINKS_KEY, UGC_REPORT_THRESHOLD_KEY],
    organization,
  );
  return {
    bannedWords: parseList(values.get(UGC_BANNED_WORDS_KEY)),
    maxLinks: toClampedInt(values.get(UGC_MAX_LINKS_KEY), DEFAULT_UGC_MAX_LINKS, 0),
    reportThreshold: toClampedInt(
      values.get(UGC_REPORT_THRESHOLD_KEY),
      DEFAULT_UGC_REPORT_THRESHOLD,
      1,
    ),
  };
}

export const REVIEWS_VERIFIED_PURCHASE_KEY = "reviews_verified_purchase";
export const REVIEWS_RATING_ONLY_KEY = "reviews_rating_only";

export interface ReviewSettings {
  /** Whether a review says its author bought the item. Off by default. */
  verifiedPurchase: boolean;
  /** Whether a signed-in customer may leave a rating with no text. Off by default. */
  ratingOnly: boolean;
}

/** The reviews' two switches. Only a stored `true` turns either on: anything else is off. */
export async function getReviewSettings(): Promise<ReviewSettings> {
  const values = await resolveSettingValues([
    REVIEWS_VERIFIED_PURCHASE_KEY,
    REVIEWS_RATING_ONLY_KEY,
  ]);
  return {
    verifiedPurchase: values.get(REVIEWS_VERIFIED_PURCHASE_KEY) === true,
    ratingOnly: values.get(REVIEWS_RATING_ONLY_KEY) === true,
  };
}

/** Proof-of-work difficulty (leading zero bits) demanded on a post; 0 disables it (clamped ≤24). */
export async function getUgcPowBits(organization?: OrganizationContext | null): Promise<number> {
  const value = await resolveSettingValue(UGC_POW_BITS_KEY, organization);
  return toClampedInt(value, DEFAULT_UGC_POW_BITS, 0, 24);
}
