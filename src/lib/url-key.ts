/**
 * The shared, pure URL-key generator (M28 D5). `urlEncode` is the public fetch
 * key the frontend + sitemap use to load a resource — derived from its human
 * title/name, percent-encoded so non-Latin titles (Persian, …) survive as
 * `%…` sequences, and URL-safe. Deterministic and side-effect-free: the caller
 * supplies the keys already taken in the same scope so a collision gets a
 * numeric suffix. Reused by Entry (T28.3) and Term (T28.6).
 *
 * `urlEncode` is generated once and then frozen (D5c) — the owning service, not
 * this util, enforces stability-after-publish; this only computes a candidate.
 */

export interface BuildUrlKeyOptions {
  /** Keys already taken in the target scope, so a collision is suffixed. */
  existing?: readonly string[];
}

/** Fallback when a title has no URL-safe characters at all. */
const FALLBACK = "item";

/** ASCII control characters (stripped before encoding). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F]/g;
/** Path/query-unsafe punctuation dropped even though encoding would escape it. */
const UNSAFE_PUNCT = /[\\/?#%&='"<>]/g;

/**
 * Normalise a human string into a hyphen-joined token before encoding:
 * NFC-normalise, trim, drop control chars + path/query-unsafe punctuation, then
 * collapse whitespace runs to a single hyphen. Letters of any script are kept
 * and later percent-encoded.
 */
function normalizeSource(source: string): string {
  return source
    .normalize("NFC")
    .trim()
    .replace(CONTROL_CHARS, "")
    .replace(UNSAFE_PUNCT, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build a URL-safe, percent-encoded key from a title/name. When `existing`
 * contains the candidate, append `-2`, `-3`, … until it's unique in scope.
 */
export function buildUrlKey(source: string, options: BuildUrlKeyOptions = {}): string {
  const normalized = normalizeSource(source);
  const encoded = normalized ? encodeURIComponent(normalized) : "";
  const candidate = encoded.length > 0 ? encoded : FALLBACK;

  const taken = new Set(options.existing ?? []);
  if (!taken.has(candidate)) return candidate;
  let n = 2;
  while (taken.has(`${candidate}-${n}`)) n += 1;
  return `${candidate}-${n}`;
}
