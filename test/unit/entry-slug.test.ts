import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { slugify, type SlugTransliteration } from "../../src/services/content/entry-slug.js";
import { nextCopySlug } from "../../src/services/content/entry-duplicate.service.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * The slug pipeline, pinned (#702 + #459, M61 T61.5).
 *
 * `slugify` is the only slug generator in the system. It ran the live
 * catalogue through `[^a-z0-9]` with no normalisation, so an accented Latin
 * title did not get a degraded slug — it got a corrupted one (`Café Crème` →
 * `caf-cr-me`, on the current client's own Italian content) — and any
 * non-Latin title got nothing at all.
 *
 * The corpus fixture carries every vintage per input — `before` (pre-#702,
 * generated from the old implementation before it was touched), `strip`
 * (stage 1: NFD + combining-mark strip), `latin` (stage 2: general-purpose
 * transliteration, the default) — so the review diff shows exactly which
 * inputs move under which standard. An empty string means "threw
 * entry.slug_needs_alnum".
 */

interface CorpusRow {
  input: string;
  before: string;
  strip: string;
  latin: string;
  keep: string;
}

const corpus: CorpusRow[] = JSON.parse(
  readFileSync("test/fixtures/slugify-corpus.json", "utf8"),
) as CorpusRow[];

const isAscii = (s: string) => /^[\x00-\x7f]*$/.test(s); // eslint-disable-line no-control-regex

/** Run one standard, mapping the (unchanged) refusal to the fixture's "". */
function attempt(input: string, standard: SlugTransliteration): string {
  try {
    return slugify(input, standard);
  } catch (error) {
    expect(error, JSON.stringify(input)).toBeInstanceOf(AppError);
    expect((error as AppError).messageKey).toBe("entry.slug_needs_alnum");
    // 🔴 422, not 400, since W7.21. `slug` is a request-body field the caller
    // named, and `docs/api-contract-standards.md` §1 says a named body field is
    // a 422 carrying `details.fields` — the envelope W7.15 moved four config
    // surfaces to. The message key is unchanged, so a caller keying on that
    // still works; what moved is the status and the pointer beside it.
    expect((error as AppError).statusCode).toBe(422);
    expect((error as AppError).details).toEqual({ fields: { slug: "entry.slug_needs_alnum" } });
    return "";
  }
}

describe("slugify — accented Latin (#702)", () => {
  it("turns 'Café Crème' into 'cafe-creme', not 'caf-cr-me', under BOTH standards (AC 1)", () => {
    // Stage 1 fixes this alone — no standard disagrees about accented Latin.
    expect(slugify("Café Crème", "strip")).toBe("cafe-creme");
    expect(slugify("Café Crème", "latin")).toBe("cafe-creme");
    expect(slugify("Prêt-à-porter", "strip")).toBe("pret-a-porter");
    expect(slugify("Prêt-à-porter", "latin")).toBe("pret-a-porter");
  });

  it("drops 'ß' under strip and romanises it under latin (AC 2 — deliberate)", () => {
    // `ß` has no NFD decomposition, so stage 1 cannot save it; choosing `ss`
    // IS a romanisation choice, which is exactly what the standard names.
    expect(slugify("Größe", "strip")).toBe("gro-e");
    expect(slugify("Größe", "latin")).toBe("grosse");
  });

  it("matches the corpus fixture row for row, per standard", () => {
    for (const row of corpus) {
      expect(attempt(row.input, "strip"), `strip ${JSON.stringify(row.input)}`).toBe(row.strip);
      expect(attempt(row.input, "latin"), `latin ${JSON.stringify(row.input)}`).toBe(row.latin);
      expect(attempt(row.input, "keep"), `keep ${JSON.stringify(row.input)}`).toBe(row.keep);
    }
  });

  it("keeps every ASCII input byte-identical to the pre-#702 output, under ALL standards (AC 3)", () => {
    // Switching the instance's standard must never move a slug that was
    // already plain ASCII — that is what makes the setting safe to change,
    // and what makes `keep` safe as the DEFAULT (#459).
    const ascii = corpus.filter((row) => isAscii(row.input));
    for (const row of ascii) {
      expect(row.strip, JSON.stringify(row.input)).toBe(row.before);
      expect(row.latin, JSON.stringify(row.input)).toBe(row.before);
      expect(row.keep, JSON.stringify(row.input)).toBe(row.before);
    }
  });

  it("has a corpus that reaches every kind — ASCII, moved, and per-standard divergent rows", () => {
    // The reach assertion, not a quantity pin: a corpus that lost a class
    // would pass the row-for-row checks vacuously for that class.
    const ascii = corpus.filter((row) => isAscii(row.input));
    const movedByStage1 = corpus.filter((row) => row.strip !== row.before);
    const divergent = corpus.filter((row) => row.strip !== row.latin);
    const refusedByStripOnly = corpus.filter((row) => row.strip === "" && row.latin !== "");
    expect(ascii.length).toBeGreaterThan(0);
    expect(movedByStage1.length).toBeGreaterThan(0);
    expect(divergent.length).toBeGreaterThan(0);
    expect(refusedByStripOnly.length).toBeGreaterThan(0);
    for (const row of [...movedByStage1, ...divergent]) {
      expect(isAscii(row.input), JSON.stringify(row.input)).toBe(false);
    }
  });

  it("still throws the existing error, unchanged, when nothing survives (AC 5 / T61.5 AC 4)", () => {
    for (const hopeless of ["🎉🎉", "́̈", "   ", "🙂 ́"]) {
      for (const standard of ["strip", "latin", "keep"] as const) {
        let thrown: unknown;
        try {
          slugify(hopeless, standard);
        } catch (error) {
          thrown = error;
        }
        expect(thrown, `${standard} ${JSON.stringify(hopeless)}`).toBeInstanceOf(AppError);
        // The SAME message key as before, so a caller's handling still works.
        expect((thrown as AppError).messageKey).toBe("entry.slug_needs_alnum");
        expect((thrown as AppError).statusCode).toBe(422);
      }
    }
  });

  it("feeds the collision suffix logic unchanged (AC 6)", () => {
    // `nextCopySlug` consumes slugify's output; a transliterated source title
    // yields a readable series instead of a corrupted one.
    const base = slugify("Café Crème", "latin");
    expect(nextCopySlug(base, new Set(), "latin")).toBe("cafe-creme-copy");
    expect(nextCopySlug(base, new Set(["cafe-creme-copy"]), "latin")).toBe("cafe-creme-copy-2");
    // A transliterated Persian base suffixes exactly the same way.
    const persian = slugify("کیف چرم", "latin");
    expect(nextCopySlug(persian, new Set([`${persian}-copy`]), "latin")).toBe(`${persian}-copy-2`);
  });
});

describe("slugify — per-script transliteration (T61.5)", () => {
  it("produces a non-empty, URL-safe slug from a Persian title under latin (AC 2)", () => {
    const slug = slugify("کیف چرم دست‌دوز", "latin");
    expect(slug.length).toBeGreaterThan(0);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(slug).toBe("khyf-chrm-dstdwz");
  });

  it("still refuses a Persian title under strip — today's behaviour, kept for instances that want it", () => {
    expect(() => slugify("کیف چرم دست‌دوز", "strip")).toThrowError(
      expect.objectContaining({ messageKey: "entry.slug_needs_alnum" }),
    );
  });

  it("romanises a CJK title to pinyin under latin (AC 3)", () => {
    expect(slugify("中文标题", "latin")).toBe("zhong-wen-biao-ti");
  });

  it("handles a mixed-script title in one pass", () => {
    expect(slugify("Größe 44 — کیف", "latin")).toBe("grosse-44-khyf");
  });

  it("bounds a hostile title and emits no bidirectional control characters (AC 9)", () => {
    // 100 kB of mixed scripts wrapped in RTL override marks — the spoofing
    // vector, not a cosmetic case.
    const hostile = `\u202eevil\u202c ${"کیف چرم Café ".repeat(6000)}\u2066x\u2069`.slice(
      0,
      100_000,
    );
    for (const standard of ["strip", "latin"] as const) {
      const slug = slugify(hostile, standard);
      expect(slug.length, standard).toBeLessThanOrEqual(255);
      expect(slug, standard).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(slug, standard).not.toMatch(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    }
  });

  it("caps the output at 255 and never ends on a hyphen", () => {
    const slug = slugify(`${"a".repeat(254)} ${"b".repeat(40)}`, "strip");
    expect(slug.length).toBeLessThanOrEqual(255);
    expect(slug.endsWith("-")).toBe(false);
    expect(slug.startsWith("a".repeat(254))).toBe(true);
  });
});

describe("slugify — keep, the script-preserving default (#459, owner ruling 2026-09-05)", () => {
  it("keeps a Persian title as a Persian slug, round-trippable through the wire form", () => {
    const slug = slugify("گوشی هوشمند گلکسی", "keep");
    expect(slug).toBe("گوشی-هوشمند-گلکسی");
    // RFC 3986 at the wire, RFC 3987 in storage: encoding round-trips exactly.
    expect(decodeURIComponent(encodeURIComponent(slug))).toBe(slug);
  });

  it("turns ZWNJ into a word boundary instead of silently joining the words", () => {
    // ZWNJ is category Cf — a bare letters-and-digits filter DROPS it, which
    // joins `خانه‌ها` into `خانهها`. It marks a boundary the reader sees.
    expect(slugify("خانه‌ها", "keep")).toBe("خانه-ها");
    expect(slugify("می‌رود", "keep")).toBe("می-رود");
  });

  it("folds the Arabic twins onto canonical Persian, so one word is one URL", () => {
    // Arabic kaf / Farsi keheh, Arabic yeh / Farsi yeh: distinct codepoints no
    // Unicode normalisation unifies — without the fold, two titles a Persian
    // reader sees as identical are duplicate content.
    expect(slugify("كتاب", "keep")).toBe(slugify("کتاب", "keep"));
    expect(slugify("علي", "keep")).toBe(slugify("علی", "keep"));
    expect(slugify("موسى", "keep")).toBe("موسی");
    // Three writings of one number, one slug.
    expect(slugify("۱۲۳", "keep")).toBe("123");
    expect(slugify("١٢٣", "keep")).toBe("123");
    expect(slugify("123", "keep")).toBe("123");
  });

  it("leaves the hamza and madda carriers whole — the Latin-scoped strip regression pin", () => {
    // A GLOBAL mark strip decomposes these and eats the mark: `آب` → `اب` (a
    // different word), and `ئ` decomposes to the ARABIC yeh — re-injecting,
    // after the fold already ran, the very character the fold removes.
    for (const word of ["آب", "مسئول", "تأمین", "رأی", "مآخذ"]) {
      expect(slugify(word, "keep"), word).toBe(word);
    }
    expect(slugify("مسئول", "keep").includes("ي")).toBe(false);
  });

  it("drops the optional marks, so a vowelled and an unvowelled title meet at one slug", () => {
    expect(slugify("مُدرسة", "keep")).toBe(slugify("مدرسة", "keep"));
    expect(slugify("مقالهـــای", "keep")).toBe("مقالهای"); // tatweel is decoration
  });

  it("matches latin exactly on ASCII and accented Latin — what makes it safe as the default", () => {
    for (const title of ["hello-world", "Café Crème", "Prêt-à-porter", "  Hello   World  "]) {
      expect(slugify(title, "keep"), title).toBe(slugify(title, "latin"));
    }
    // The deliberate divergence: letters with no decomposition are KEPT, not
    // romanised — `keep` never destroys information.
    expect(slugify("Größe", "keep")).toBe("große");
  });

  it("keeps other scripts whole too — CJK, and Devanagari with its matras attached", () => {
    expect(slugify("中文标题", "keep")).toBe("中文标题");
    // Matras are combining marks. A filter that swapped every mark for `-`
    // shreds Hindi into syllable salad; they are part of the word.
    expect(slugify("हिन्दी शीर्षक", "keep")).toBe("हिन्दी-शीर्षक");
  });

  it("bounds the ENCODED form at 255 — a Persian letter costs six wire characters", () => {
    // 255 characters of Persian would be a ~1,530-character URL: the cap
    // protects the unique index and the URL, both of which see the encoded
    // size. ~42 Persian letters is ampler than any deliberate slug.
    const slug = slugify("گوشی هوشمند گلکسی ".repeat(30), "keep");
    expect(encodeURIComponent(slug).length).toBeLessThanOrEqual(255);
    expect(slug.endsWith("-")).toBe(false);
    expect(slug.length).toBeGreaterThan(0);
  });

  it("filters the bidi controls and refuses a title with no letter in it", () => {
    const slug = slugify("‮تهران‬", "keep");
    expect(slug).toBe("تهران");
    // Marks alone are not a word: keeping \p{M} for Devanagari must not let a
    // bare-combining-marks title through.
    expect(() => slugify("́̈", "keep")).toThrowError(
      expect.objectContaining({ messageKey: "entry.slug_needs_alnum" }),
    );
  });
});
