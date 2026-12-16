import { transliterate } from "transliteration";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { isReservedEntrySlug, reservedEntrySlugs } from "../../routes/content/reserved-slugs.js";
import { ValidationError } from "../../utils/app-error.js";

/**
 * The slug pipeline (#702 + #459, M61 T61.5) — the only slug generator in the
 * system, moved here from `entry-admin.service.ts` when it grew a second stage
 * and a setting.
 *
 * Three standards (D61.5, owner ruling 2026-09-05), and what they share is
 * stage 1:
 *
 *   1. **Normalise** — NFD + combining-mark strip (#702). `é` decomposes to
 *      `e` plus a mark, the mark drops, `e` survives. It fixes the live
 *      accented-Latin corruption and no standard disagrees about it.
 *   2. **What happens to the rest** — per the instance's declared standard.
 *      `keep` (the default) preserves the script: the slug is stored as
 *      Unicode (NFC) and percent-encodes at the wire, which is RFC 3986/3987's
 *      own division — store the IRI, emit the URI — and Wikipedia's behaviour.
 *      `latin` romanises every remaining script through the `transliteration`
 *      library's general-purpose mapping (a slug is an identifier, not a
 *      citation). `strip` keeps the oldest behaviour: non-ASCII drops, and a
 *      wholly non-Latin title is refused.
 *
 * `keep` is the default because it is the one value that never destroys
 * information: for ASCII titles it is byte-identical to `latin`, and it
 * differs only where `latin` is already lossy (Arabic script → consonantal
 * noise) or refuses outright. An instance that specifically wants pinyin
 * chooses `latin`.
 *
 * 🔴 The rule that makes the setting safe (D61.4): a published slug never
 * changes silently — `mirrorEntryPathChange` mints a `Redirect` inside
 * `updateEntry`'s transaction — and **no migration ever re-slugs existing
 * rows**. Existing slugs are data; an instance that switches standards
 * mid-life carries two vintages of slug, which is correct and must not be
 * tidied.
 */

export type SlugTransliteration = "latin" | "strip" | "keep";

/**
 * The instance setting naming the standard. Instance-only (see
 * `setting-overrides.ts`): there is one public site, so there is one URL
 * shape.
 */
export const SLUG_TRANSLITERATION_KEY = "slug_transliteration";

/**
 * The slug column is unbounded text and the create/update bodies carry no
 * maxLength (#544's ratchet notes the neighbours), so the bound lives where
 * the value is made: a hostile 100 kB title must not become a 100 kB unique
 * index entry. 255 matches the one bounded slug field the API already has.
 */
const MAX_SLUG_LENGTH = 255;

/**
 * The instance's declared standard, defaulting to the script-preserving one.
 *
 * Only the known values are honoured — an unknown or absent value resolves to
 * `keep`, so a typo in the row degrades to the default rather than to a fourth
 * behaviour. An instance seeded before the ruling carries a `latin` row and
 * keeps it: the default governs absence, never overrides a recorded choice.
 */
export async function resolveSlugTransliteration(): Promise<SlugTransliteration> {
  const row = await resolveSettingValue(SLUG_TRANSLITERATION_KEY);
  if (row === "strip") return "strip";
  if (row === "latin") return "latin";
  return "keep";
}

/**
 * Normalizes a slug: lowercase, hyphen-separated, alphanumeric only.
 *
 * The standard is a required argument rather than a default so no call site —
 * present or future — can forget to resolve the instance's setting: a caller
 * that skipped it would compile only by deciding, visibly, which standard it
 * means. Callers resolve once per operation via
 * {@link resolveSlugTransliteration} (the function stays pure and synchronous
 * so `nextCopySlug`'s loop costs no read per candidate).
 *
 * Letters with no NFD decomposition (`ß`, `æ`, `ł`) drop under `strip` and
 * romanise under `latin` (`grosse`, `aeon`, `lodz`) — pinned by
 * `test/fixtures/slugify-corpus.json`, which carries the output of every
 * vintage of this function so a review diff shows exactly which inputs move.
 */
export function slugify(input: string, standard: SlugTransliteration): string {
  if (standard === "keep") return slugifyKeep(input);
  const normalised = input.normalize("NFD").replace(/\p{M}+/gu, "");
  const romanised = standard === "latin" ? transliterate(normalised) : normalised;
  const slug = romanised
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    // Cut AFTER the character filter, so the bound is on what is stored — and
    // re-trim, because a cut can land mid-hyphen-run.
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  if (!slug) {
    refuseSlug("entry.slug_needs_alnum");
  }
  return assertNotReserved(slug);
}

/**
 * A slug refusal, as a 422 naming the field (#959, and W7.15's envelope).
 *
 * 🔴 It was a `BadRequestError` with no `details.fields`, so this path answered
 * a bad request two ways: the AJV half carried the pointer a panel renders an
 * inline error from and the service half did not. `slug` is a request-body
 * field the caller named, and `docs/api-contract-standards.md` §1 says a named
 * body field is a 422 carrying `details.fields`. W7.15 moved the four config
 * surfaces for exactly this reason, and the wave-6 note it quotes says the move
 * happens together or not at all — this is the same refusal about the same
 * field on the same path, so it moves with the new one rather than leaving one
 * endpoint with two envelopes for one input.
 */
function refuseSlug(messageKey: string, params?: Record<string, string | number>): never {
  throw new ValidationError({ slug: messageKey }, params ? { messageKey, params } : { messageKey });
}

/**
 * A slug the public content router has already taken (#959).
 *
 * Checked HERE, after the pipeline rather than on the raw input, because the
 * pipeline decides the stored value: `Filters` and `filters!` both arrive at
 * the same address, and a check on what was typed would refuse one spelling and
 * admit the other. The names come from the route table, so the message can list
 * them and stay true.
 */
function assertNotReserved(slug: string): string {
  if (isReservedEntrySlug(slug)) {
    refuseSlug("entry.slug_reserved", { slug, reserved: reservedEntrySlugs().join(", ") });
  }
  return slug;
}

/**
 * The `keep` branch's bound on the WIRE form (#459). A Persian letter is two
 * UTF-8 bytes, so it is six characters percent-encoded (`%D8%B3`) and a
 * 3-byte character is nine: the 255-character cap alone would admit a
 * ~1,530-character URL. Bounding the ENCODED form at the same 255 keeps the
 * worst-case URL the size it has always been — about 42 Persian letters,
 * ampler than any deliberate slug — because the things the cap protects (the
 * unique index, the URL) both see the encoded size, not the pretty one.
 */
const MAX_ENCODED_SLUG_LENGTH = 255;

/**
 * Persian/Arabic-script folding, applied before anything drops characters.
 *
 * NFC does NOT do this: Arabic kaf and Persian keheh are distinct letters, not
 * compatibility variants, so without an explicit map two titles a Persian
 * reader sees as identical produce two different URLs — duplicate content,
 * which is exactly the SEO value the `keep` ruling exists to capture.
 *
 * ZWNJ is the dangerous row: it is invisible, it is on the standard Persian
 * keyboard (`خانه‌ها`, `می‌رود`), and it is category Cf — a bare `\p{L}\p{N}`
 * filter silently drops it and JOINS the words. It marks a boundary the reader
 * sees, so it becomes `-` exactly as a space does.
 */
function foldPersian(input: string): string {
  return (
    input
      // Arabic kaf → Persian keheh; Arabic yeh / alef maksura → Farsi yeh.
      .replace(/ك/g, "ک")
      .replace(/[يى]/g, "ی")
      // Arabic-Indic and Extended (Persian) digits → ASCII: `۱۲۳`, `١٢٣` and
      // `123` are one number, not three slugs.
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      // Tatweel (U+0640, decorative elongation) and tashkeel (U+064B–U+0652,
      // optional vowel marks) carry no meaning a URL should fork on. Escapes,
      // not literals, and the tatweel alternated OUTSIDE the class: a base
      // character adjacent to combining marks inside one reads as a single
      // grapheme \u2014 the hazard `no-misleading-character-class` names.
      .replace(/(?:\u0640|[\u064b-\u0652])/g, "")
      // ZWNJ (U+200C) → word boundary. An escape because the character is
      // invisible — the exact property that makes it dangerous in a URL.
      .replace(/\u200c/g, "-")
  );
}

/**
 * `keep` (#459, owner ruling 2026-09-05): the script survives; the URL encodes
 * it at the wire (RFC 3986), the stored form stays the readable IRI (RFC 3987,
 * NFC) — Wikipedia's behaviour, and what makes a Persian title a Persian URL.
 *
 * The accent strip here is LATIN-SCOPED, deliberately narrower than the
 * shared stage-1 strip above: a global `\p{M}` strip rewrites Persian — `آ`
 * decomposes to alef + madda and loses the madda (`آب` → `اب`, a different
 * word), and `ئ`'s canonical decomposition INJECTS the Arabic yeh the fold
 * just removed. Scoping the strip to marks on Latin bases is all #702 ever
 * needed, and the corpus carries the hamza/madda rows so this can fail.
 */
function slugifyKeep(input: string): string {
  const folded = foldPersian(input.normalize("NFC"));
  const deaccented = folded
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC");
  // The filter keeps \p{M}: a combining mark on a KEPT letter is part of the
  // word — Devanagari matras are mandatory vowels, and turning each into `-`
  // shreds हिन्दी into syllable salad (caught by the corpus's Hindi row).
  // Persian's OPTIONAL marks never get here: the fold drops tashkeel first,
  // so a vowelled and an unvowelled Persian title still meet at one slug.
  let slug = deaccented
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  // Then the wire bound: trim whole code points until the percent-encoded
  // form fits — never mid-character, and never ending on a hyphen.
  while (slug && encodeURIComponent(slug).length > MAX_ENCODED_SLUG_LENGTH) {
    slug = [...slug].slice(0, -1).join("");
  }
  slug = slug.replace(/-+$/, "");
  // Marks alone are not a word: keeping \p{M} above must not let a title of
  // bare combining marks through — the same refusal, the same key.
  if (!slug || !/[\p{L}\p{N}]/u.test(slug)) {
    refuseSlug("entry.slug_needs_alnum");
  }
  return assertNotReserved(slug);
}
