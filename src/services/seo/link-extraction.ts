/**
 * The external URLs an entry's body points at (M65 T65.5, #503).
 *
 * ## 🔴 Entry bodies only, and the merge request says so
 *
 * AC 9 asks for this to be stated rather than assumed, because a surface
 * silently omitted reads as a surface with no broken links — an operator seeing
 * "0 broken" for a run that never looked at menus, block settings or product
 * descriptions has been told something false in a way they cannot detect.
 *
 * So: this reads `Entry.data` and nothing else. Menus, layout blocks, taxonomy
 * descriptions, notification templates and settings are **not** covered, and
 * the report repeats that where an operator reads it.
 */

/** How deep into an entry's JSON the walk goes before it stops. */
const MAX_DEPTH = 12;

/** How many URLs one entry may contribute, so one pathological body cannot become the run. */
export const MAX_URLS_PER_ENTRY = 200;

/**
 * `http(s)` URLs inside a string.
 *
 * Deliberately loose about what follows and strict about what ends it: an
 * editor's prose puts links next to punctuation, and a trailing `.` or `)` that
 * belongs to the sentence would otherwise become part of the URL and be
 * reported as broken forever.
 */
const URL_IN_TEXT = /https?:\/\/[^\s"'<>\\)\]}]+/gi;

/** Trailing sentence punctuation, which is never part of the address. */
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

/**
 * Every distinct external URL in one entry's body.
 *
 * Walks strings wherever they are — a rich-text field, a block's `href`, an
 * array of link cards — because the body's shape is per content type and a walk
 * that only knew about `href` would miss most of the links an editor writes.
 */
export function extractExternalUrls(data: unknown): string[] {
  const found = new Set<string>();
  walk(data, 0, found);
  return [...found].slice(0, MAX_URLS_PER_ENTRY);
}

function walk(value: unknown, depth: number, found: Set<string>): void {
  if (depth > MAX_DEPTH || found.size >= MAX_URLS_PER_ENTRY) return;

  if (typeof value === "string") {
    for (const match of value.matchAll(URL_IN_TEXT)) {
      const url = match[0].replace(TRAILING_PUNCTUATION, "");
      const normalised = normalise(url);
      if (normalised) found.add(normalised);
      if (found.size >= MAX_URLS_PER_ENTRY) return;
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, found);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) walk(item, depth + 1, found);
  }
}

/**
 * The URL as the fetch will see it, or null when it is not one.
 *
 * The fragment is dropped because it never reaches the server: two links
 * differing only after `#` are one request, and counting them twice would make
 * a page of anchor links look like a page of a hundred external links.
 */
function normalise(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Is this URL one of our own storefront's (AC 12)?
 *
 * ⚠️ Compared by ORIGIN, and against the single instance-wide storefront
 * address. #712 made that a setting an operator can change without a deploy and
 * deliberately left the per-organisation override off, so an instance serving
 * two storefronts would see one of them as external. That limitation is stated
 * in the report rather than hidden here, because an operator reading "broken"
 * about their own site needs to know why.
 */
export function isOwnStorefront(url: string, storefrontUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(storefrontUrl).origin;
  } catch {
    return false;
  }
}
