import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GATED_READ_PATHS } from "../../src/services/membership/content-gate.js";

/**
 * Every read path composes the gate (M48 T48.2b AC1, AC6).
 *
 * This is worth more than any single gate assertion, and the breakdown says so:
 * "given a new read path added later, then the generated test fails until it
 * composes the predicate". A behavioural test proves the six paths that exist
 * today; this one is about the seventh.
 *
 * ## Why it reads the SOURCE
 *
 * Because the failure it guards is a file that exists and never calls the gate.
 * There is nothing to observe at runtime — the path simply returns everything,
 * which looks exactly like a path with nothing restricted in it. The only
 * moment the omission is visible is in the source.
 *
 * ## Why the list is in the code and not here
 *
 * `GATED_READ_PATHS` lives beside the predicate, so somebody adding a read path
 * meets it while writing the gate rather than while fixing a test. The
 * enumeration IS the deliverable of AC1 — "enumerate every read path as a list
 * in the code".
 */
describe("every gated read path composes the predicate (M48 T48.2b AC6)", () => {
  const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

  it("names at least the surfaces the breakdown enumerates", () => {
    const keys = GATED_READ_PATHS.map((p) => p.key);
    // Search and the sitemap are named explicitly: they are the two the
    // breakdown calls out as where gated content leaks, because both are built
    // from a DIFFERENT query than the read path and inherit none of its
    // filtering by accident.
    for (const required of [
      "content.entry",
      "content.page",
      "content.album",
      "catalog.product",
      "search",
      "seo.sitemap",
    ]) {
      expect(keys, `${required} must be an enumerated gated read path`).toContain(required);
    }
  });

  it.each(GATED_READ_PATHS.map((p) => [p.key, p.file, p.applies] as const))(
    "%s applies the gate the way its declaration says it does",
    (key, file, applies) => {
      const source = read(file);
      // Every token the path names, not any token from a shared list (#741).
      // What counts as applying the gate differs per surface — a list query
      // restricts in SQL, a single read re-checks the row in hand, the sitemap
      // can only read the declaration — and the path is where that is known.
      const missing = applies.filter((token) => !source.includes(token));

      expect(
        missing,
        `${key} (${file}) is an enumerated read path and no longer applies the gate the ` +
          `way GATED_READ_PATHS says it does: ${missing.join(", ")} is gone. Restore it, or ` +
          "change the declaration to name how this path restricts NOW — and if the answer " +
          "is that it does not restrict at all, remove the path with the reason it needs none.",
      ).toEqual([]);
    },
  );

  it("no path may treat resolving entitlements as applying them", () => {
    // The ratchet on #741. `resolveEntitlements` answers "what does this person
    // hold"; it restricts nothing. It was an accepted token for every path, so
    // a read path that resolved and never applied was green — the exact state a
    // gated path passes through while it is half-written. Naming it as a
    // requirement again would restore that hole silently, so it fails here.
    for (const { key, applies } of GATED_READ_PATHS) {
      expect(
        applies as readonly string[],
        `${key} names resolveEntitlements( as proof it applies the gate. It is not: it ` +
          "resolves the reader's entitlements without restricting anything by them. Name " +
          "the token that APPLIES them on this path instead.",
      ).not.toContain("resolveEntitlements(");
    }
  });

  it("every path demands something", () => {
    // Non-vacuity. An empty `applies` would pass the per-path check by having
    // nothing to miss — a path enumerated as gated, asserting nothing, reading
    // as covered.
    for (const { key, applies } of GATED_READ_PATHS) {
      expect(applies.length, `${key} declares no token, so its check cannot fail`).toBeGreaterThan(
        0,
      );
    }
  });

  it("every enumerated file actually exists", () => {
    // A path whose file was renamed would otherwise pass by vacuum: the test
    // would read nothing and find nothing missing.
    for (const { key, file } of GATED_READ_PATHS) {
      expect(() => read(file), `${key}: ${file} does not exist`).not.toThrow();
      expect(read(file).length, `${key}: ${file} is empty`).toBeGreaterThan(0);
    }
  });
});
