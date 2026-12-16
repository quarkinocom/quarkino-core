import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  canonicalPathOf,
  canonicalUrlOf,
  declaredCanonicalPathOf,
} from "../../src/services/seo/canonical-url.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * One answer to "what is the canonical URL for this" (M65 T65.2, #505).
 *
 * The rule itself is four lines and was never in doubt. What this file is
 * really about is AC 1 — that there is ONE implementation of it — which is a
 * claim about the whole source tree rather than about a function, and therefore
 * needs a structural test rather than a unit one.
 */

describe("the canonical path rule", () => {
  it("uses the declared canonicalPath when the entry has one (AC 2)", () => {
    expect(canonicalPathOf({ slug: "shoes", seo: { canonicalPath: "/footwear/shoes" } })).toBe(
      "/footwear/shoes",
    );
  });

  it("falls back to /{slug} when it does not (AC 2)", () => {
    expect(canonicalPathOf({ slug: "shoes", seo: null })).toBe("/shoes");
    expect(canonicalPathOf({ slug: "shoes", seo: {} })).toBe("/shoes");
    expect(canonicalPathOf({ slug: "shoes", seo: { canonicalPath: 7 } })).toBe("/shoes");
  });

  it("NORMALISES, which is what four of the five old readers did not", () => {
    // `/Shoes/` and `/shoes` are one page to every router. A canonical naming
    // the first is a canonical pointing at a URL that redirects — the exact
    // defect a canonical exists to prevent.
    expect(canonicalPathOf({ slug: "x", seo: { canonicalPath: "/Shoes/" } })).toBe("/shoes");
    expect(canonicalPathOf({ slug: "x", seo: { canonicalPath: "//shoes" } })).toBe("/shoes");
    expect(canonicalPathOf({ slug: "x", seo: { canonicalPath: "/shoes?utm=x" } })).toBe("/shoes");
  });

  it("answers null for a declared value that is not a path at all", () => {
    expect(canonicalPathOf({ slug: "x", seo: { canonicalPath: "https://evil.example/x" } })).toBe(
      null,
    );
  });

  it("builds the absolute URL, and says null when there is no storefront address", () => {
    expect(canonicalUrlOf({ slug: "shoes", seo: null }, "https://shop.example")).toBe(
      "https://shop.example/shoes",
    );
    // A trailing slash on the configured origin must not double up.
    expect(canonicalUrlOf({ slug: "shoes", seo: null }, "https://shop.example/")).toBe(
      "https://shop.example/shoes",
    );
    expect(canonicalUrlOf({ slug: "shoes", seo: null }, "")).toBe(null);
  });

  it("keeps the declared half separate, because that is the half SQL can express", () => {
    expect(declaredCanonicalPathOf({ slug: "x", seo: { canonicalPath: "/Shoes/" } })).toBe(
      "/Shoes/",
    );
    expect(declaredCanonicalPathOf({ slug: "shoes", seo: null })).toBe("/shoes");
  });
});

// -----------------------------------------------------------------------------
// AC 1 — one implementation, asserted over the source tree.
// -----------------------------------------------------------------------------

const SRC = new URL("../../src/", import.meta.url).pathname;

/** Every `.ts` under `src/`, except the generated client. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name === "generated") continue;
      sourceFiles(path, out);
    } else if (item.name.endsWith(".ts") && !item.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/**
 * The shapes that ARE an implementation of the rule: a fallback from
 * `canonicalPath` to a path built out of a slug, in TypeScript or in SQL.
 *
 * Mentioning `canonicalPath` is not enough — `seo-validation.ts` validates it
 * and `seo-resolve.ts` carries it, and neither decides what the canonical IS.
 * What makes a file an implementation is that it ALSO builds the `/{slug}`
 * fallback, which is the half that has to agree.
 */
const SLUG_FALLBACK = [
  /`\/\$\{[^}]*slug[^}]*\}`/, //  `/${slug}` and `/${entry.slug}`
  /["']\/["']\s*\+\s*[\w.]*slug/, //  "/" + slug
  /'\/'\s*\|\|\s*\w+\.slug/, //  '/' || e.slug   (SQL)
];

/**
 * Comments are removed before the source is examined.
 *
 * A file that DISCUSSES the rule is not a file that implements it — and this
 * test's first run proved the difference matters: it named
 * `search.repository.ts`, whose only mention of `canonicalPath` is the comment
 * saying the expression now comes from `canonical-url.ts`, matched against an
 * unrelated `'/' || t.slug` that builds a taxonomy TERM's path.
 *
 * Only whole comment lines and block comments go, so a `//` inside a string —
 * every `https://` in the tree — is left alone.
 */
const withoutComments = stripComments;

function implementsTheRule(source: string): boolean {
  const code = withoutComments(source);
  return code.includes("canonicalPath") && SLUG_FALLBACK.some((shape) => shape.test(code));
}

describe("🔴 AC 1 — there is one implementation of the canonical rule", () => {
  const files = sourceFiles(SRC);

  it("finds the implementation, so the detector is not looking for nothing", () => {
    // The non-vacuity control. A structural test whose pattern matches nothing
    // passes for exactly the same reason as one whose subject is clean, and the
    // two are indistinguishable without this.
    const canonical = files.filter((f) => f.endsWith("/seo/canonical-url.ts"));
    expect(canonical).toHaveLength(1);
    expect(implementsTheRule(readFileSync(canonical[0]!, "utf8"))).toBe(true);
  });

  it("finds it NOWHERE else", () => {
    // Before this task the same rule was written out in five places — four in
    // TypeScript and one in SQL — two of which carried a comment saying they
    // were deliberately matching another. That is agreement by discipline, and
    // discipline is a property of the people reading the file.
    const offenders = files
      .filter((file) => !file.endsWith("/seo/canonical-url.ts"))
      .filter((file) => implementsTheRule(readFileSync(file, "utf8")))
      .map((file) => file.slice(SRC.length));

    expect(
      offenders,
      "these state the canonical rule themselves instead of calling `canonicalPathOf` " +
        "(or interpolating `CANONICAL_PATH_SQL`):\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });
});
