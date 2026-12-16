import { describe, expect, it } from "vitest";
import { readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";

/**
 * The sitemap's own paths are spelled in ONE module (#950).
 *
 * ## The defect this file comes from
 *
 * Three places named these documents and two conventions were in use. The
 * routes served `/seo/sitemap.xml`, the index's `<loc>` entries agreed, and
 * `robots.txt` advertised `/sitemap.xml` — no prefix. So the one document a
 * crawler is pointed at answered **404**, the shards behind it were perfect, and
 * every part of the system looked healthy.
 *
 * ## Why nothing could have caught it
 *
 * A path is a contract between a producer and a consumer that never share a
 * file. The types do not meet, so nothing typechecks it; each side's own test
 * asserts its own string, so both pass. The robots test even asserted the shape
 * — `/^https?:\/\/.+\.xml$/` — which is true of the broken value.
 *
 * Two defences, and this file is the first: **one definition**. The second is a
 * test that FOLLOWS the advertisement rather than describing it, in
 * `test/integration/sitemap.test.ts`. Neither is sufficient alone: one
 * definition can still be advertised on the wrong origin, and a follow-the-link
 * test cannot stop a second constant being introduced beside the first.
 */

/** The module allowed to spell them. */
const OWNER = "src/services/seo/sitemap/paths.ts";

/**
 * Occurrences that are not routes, with the reason each is not.
 *
 * Declared rather than pattern-matched away: "a literal that looks like a path
 * but is not one" is a judgement, and a judgement in a regex is a judgement
 * nobody can read.
 */
const NOT_A_ROUTE: { file: string; why: string }[] = [
  {
    file: "src/services/seo/short-link-key.ts",
    why: "a RESERVED short-link key — the word an operator must not be able to claim, not a route this server serves.",
  },
];

/** A string literal that names one of these documents. */
const SPELLING = /["'`][^"'`\n]*sitemap[^"'`\n]*(?:\.xml|:locale)[^"'`\n]*["'`]/gi;

describe("the sitemap's own paths are spelled in one module (#950)", () => {
  const exempt = new Set(NOT_A_ROUTE.map((row) => row.file));
  const offenders = sourceFiles()
    .filter((file) => file !== OWNER && !exempt.has(file))
    .map((file) => ({ file, hits: [...readSourceWithoutComments(file).matchAll(SPELLING)] }))
    .filter((row) => row.hits.length > 0)
    .map((row) => `${row.file}: ${row.hits.map((hit) => hit[0]).join(", ")}`);

  it("no module but the owner spells a sitemap document path", () => {
    expect(
      offenders,
      `a sitemap document path belongs in ${OWNER} and is imported from there. Two spellings of ` +
        "one path is #950: the routes served `/seo/sitemap.xml` and robots.txt advertised " +
        "`/sitemap.xml`, so the document a crawler asks for answered 404 while every part of the " +
        "sitemap looked healthy.",
    ).toEqual([]);
  });

  it("the owner really does spell them — the positive control", () => {
    // An empty offender list is also what a SPELLING that stopped matching
    // produces, and this file would be green forever after.
    const owned = [...readSourceWithoutComments(OWNER).matchAll(SPELLING)].map((hit) => hit[0]);
    expect(owned.length).toBeGreaterThanOrEqual(2);
    expect(owned.join(" ")).toContain("sitemap.xml");
    expect(owned.join(" ")).toContain(":locale");
  });

  it("every exemption says why it is not a route", () => {
    for (const row of NOT_A_ROUTE) {
      expect
        .soft(sourceFiles(), `${row.file} no longer exists — drop the exemption`)
        .toContain(row.file);
      expect.soft(row.why.length, row.file).toBeGreaterThan(30);
    }
  });
});
