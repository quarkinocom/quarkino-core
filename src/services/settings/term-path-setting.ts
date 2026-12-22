import { resolveSettingValue } from "./setting-resolution.js";

/**
 * The setting that says where a taxonomy term's page lives (F-625).
 *
 * Kept with the settings, which validate a write to it; the helpers that build
 * the path are `services/seo/term-path.ts`.
 *
 * `{slug}` is required; `{key}` (the vocabulary's key) is optional. There is
 * no `{locale}`: a term has no locale and the storefront mounts no locale
 * prefix, so a pattern that named one would have nothing to put there.
 */
export const TERM_PATH_PATTERN_KEY = "term_path_pattern";
export const DEFAULT_TERM_PATH_PATTERN = "/{key}/{slug}";

const PLACEHOLDER = /\{([^}]*)\}/g;

/** The messageKey of what is wrong with a pattern, or null when it is usable. */
export function termPathPatternProblem(value: unknown): string | null {
  if (typeof value !== "string") return "settings.term_path_not_a_pattern";
  if (!value.startsWith("/") || /[\s?#]/.test(value) || value.length > 200) {
    return "settings.term_path_not_a_pattern";
  }
  const names = [...value.matchAll(PLACEHOLDER)].map((match) => match[1]);
  if (!names.includes("slug")) return "settings.term_path_needs_slug";
  if (names.some((name) => name !== "slug" && name !== "key")) {
    return "settings.term_path_unknown_placeholder";
  }
  return null;
}

/** The pattern in force: the instance's, or the default when it is unset or unusable. */
export async function getTermPathPattern(): Promise<string> {
  const stored = await resolveSettingValue(TERM_PATH_PATTERN_KEY, null);
  return typeof stored === "string" && termPathPatternProblem(stored) === null
    ? stored
    : DEFAULT_TERM_PATH_PATTERN;
}
