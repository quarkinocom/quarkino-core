import { describe, expect, it } from "vitest";
import { readSource, sourceFiles, withoutComments } from "./org-scope-predicates.js";

/**
 * A cap named in bytes is measured in bytes (#941).
 *
 * ## The defect
 *
 * ```ts
 * const MAX_QUERY_BYTES = 8192;
 * if (JSON.stringify(query ?? null).length > MAX_QUERY_BYTES) { … }
 * ```
 *
 * `String.prototype.length` is UTF-16 code units. For ASCII the two numbers are
 * identical, which is exactly why this reads as correct to everyone who looks at
 * it; for Persian they differ by a factor of two, and for an emoji-heavy or CJK
 * payload by more. A 5 000-character Persian saved view serialised to 5 008 code
 * units and **10 008 bytes**, and was stored against a cap called 8 KB.
 *
 * The direction matters for this product: the amount a cap admitted was a
 * function of the caller's alphabet, and the alphabet this instance is written
 * for is the one that got twice the allowance.
 *
 * ## What is checked, and in which direction
 *
 * Every comparison of a `.length` against an identifier whose NAME says bytes.
 * A `Buffer`'s `.length` **is** its byte count and is correct; a string's is
 * not. Which one an expression is cannot be read off the text, so each site
 * carries a row saying which — and the rule is the row's absence, not its
 * contents.
 *
 * 🔴 The offender set is EMPTY, which is the shape that passes when a matcher
 * stops matching. So the matcher is run against the defect as it was written,
 * and must find it — see the positive control below.
 */

/** `<lhs>.length` compared against something whose name contains BYTES. */
const COMPARISON = /([\w.$\][()"'`, ?]+?)\.length\s*[<>]=?\s*([A-Za-z_$][\w$]*BYTES[\w$]*)/g;

interface Site {
  file: string;
  lhs: string;
  cap: string;
}

function comparisons(sources: { file: string; source: string }[]): Site[] {
  const out: Site[] = [];
  for (const { file, source } of sources) {
    for (const m of source.matchAll(COMPARISON)) {
      out.push({ file, lhs: m[1]!.trim(), cap: m[2]! });
    }
  }
  return out;
}

/**
 * `<file>::<cap>` → why the left-hand side really is a count of bytes.
 *
 * A row is a claim about a TYPE, which is the thing the text cannot say. There
 * is no exemption for "it is ASCII in practice": that is the assumption the
 * defect was made of.
 */
const COUNTS_BYTES: Record<string, string> = {
  "src/services/media/image-pipeline.ts::MAX_IMAGE_BYTES":
    "`body` is the uploaded `Buffer`, and a Buffer's `.length` is its byte count. The bytes " +
    "arrive from the multipart parser and are never decoded to a string on this path.",
};

describe("a cap named in bytes counts bytes (#941)", () => {
  const sources = sourceFiles().map((file) => ({
    file,
    source: withoutComments(readSource(file)),
  }));
  const sites = comparisons(sources);

  it("finds the defect when it is there — the positive control", () => {
    // The saved-view check as it was written, which is what this rule exists to
    // notice. Without this, a regex that stopped matching would empty the rule
    // below and leave it green forever.
    const before = `
      const MAX_QUERY_BYTES = 8192;
      function assertQuerySize(query) {
        if (JSON.stringify(query ?? null).length > MAX_QUERY_BYTES) throw new Error("too big");
      }
    `;
    expect(comparisons([{ file: "fixture.ts", source: before }])).toHaveLength(1);

    // And the repaired form is clean, so the rule discriminates rather than
    // merely fires: the difference is `Buffer.byteLength`, which has no
    // `.length` to compare at all.
    const after = before.replace(
      "JSON.stringify(query ?? null).length",
      'Buffer.byteLength(JSON.stringify(query ?? null), "utf8")',
    );
    expect(comparisons([{ file: "fixture.ts", source: after }])).toEqual([]);
  });

  it("every site that compares a length against a byte cap says why that length is bytes", () => {
    const undeclared = sites
      .map((site) => ({ site, key: `${site.file}::${site.cap}` }))
      .filter(({ key }) => !(key in COUNTS_BYTES))
      .map(({ site, key }) => `${key} — \`${site.lhs}.length\``);
    expect(
      undeclared,
      "this compares a `.length` against a cap whose name says BYTES. A string's `.length` is " +
        "UTF-16 code units, which equals the byte count for ASCII and for nothing else — so the " +
        "cap admits twice as much Persian as it says, and more CJK. Use " +
        '`Buffer.byteLength(value, "utf8")`, or add a row saying the value is a Buffer (#941).',
    ).toEqual([]);
  });

  it("no row names a comparison that is gone", () => {
    const present = new Set(sites.map((site) => `${site.file}::${site.cap}`));
    const stale = Object.keys(COUNTS_BYTES).filter((key) => !present.has(key));
    expect(stale, "this row names a comparison that no longer exists").toEqual([]);
  });

  it("is looking at a population that exists", () => {
    // Floors on both halves: caps named in bytes must still exist, and the
    // comparison matcher must still find at least the declared one.
    const capNames = new Set(
      sources.flatMap(({ source }) =>
        [...source.matchAll(/\b([A-Z][A-Z0-9_]*BYTES[A-Z0-9_]*)\b/g)].map((m) => m[1]!),
      ),
    );
    expect(capNames.size).toBeGreaterThanOrEqual(8);
    expect(sites.length).toBeGreaterThanOrEqual(1);
  });
});
