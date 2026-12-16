import { describe, expect, it } from "vitest";
import { buildSearchQuery } from "../../src/repositories/content/search-sql.js";

// T17.2 — the pure user-query → to_tsquery-string builder. Injection-safety,
// AND semantics, quoted phrases, and last-token prefix.

describe("buildSearchQuery (T17.2)", () => {
  it("prefix-matches a single token for as-you-type", () => {
    expect(buildSearchQuery("lapt")).toBe("lapt:*");
  });

  it("AND-s multiple words and prefixes only the last", () => {
    expect(buildSearchQuery("red laptop")).toBe("red & laptop:*");
  });

  it("keeps a quoted phrase as an ordered adjacency (no trailing prefix)", () => {
    expect(buildSearchQuery('"silk scarf"')).toBe("silk <-> scarf");
  });

  it("combines a phrase with a trailing bare word (prefix on the word)", () => {
    expect(buildSearchQuery('"silk scarf" red')).toBe("silk <-> scarf & red:*");
  });

  it("strips tsquery/SQL metacharacters, keeping only safe tokens", () => {
    // The ') | & : *' operators never survive — only the word tokens do.
    expect(buildSearchQuery("foo') | bar:* &")).toBe("foo & bar:*");
  });

  it("returns null for empty / whitespace / punctuation-only input", () => {
    expect(buildSearchQuery("")).toBeNull();
    expect(buildSearchQuery("   ")).toBeNull();
    expect(buildSearchQuery("!@#$%^&*()")).toBeNull();
    expect(buildSearchQuery(null)).toBeNull();
    expect(buildSearchQuery(undefined)).toBeNull();
  });

  it("supports unicode word characters (e.g. Persian)", () => {
    expect(buildSearchQuery("ویزای کاری")).toBe("ویزای & کاری:*");
  });
});
