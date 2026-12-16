import { describe, expect, it } from "vitest";
import { buildUrlKey } from "../../src/lib/url-key.js";

/**
 * M28 T28.3 — the pure url-key generator. Deterministic, percent-encoded,
 * collision-suffixed. Persian titles survive as `%…` sequences so the frontend
 * can fetch by a human-language URL.
 */

describe("buildUrlKey (M28 T28.3)", () => {
  it("hyphenates a Latin title, leaving it URL-safe", () => {
    expect(buildUrlKey("Hello World")).toBe("Hello-World");
  });

  it("collapses whitespace runs to a single hyphen", () => {
    expect(buildUrlKey("  a   b  ")).toBe("a-b");
  });

  it("percent-encodes a Persian title, keeping word hyphens", () => {
    const key = buildUrlKey("سلام دنیا");
    expect(key).toContain("-");
    expect(decodeURIComponent(key)).toBe("سلام-دنیا");
  });

  it("is deterministic for the same input", () => {
    expect(buildUrlKey("کفش زنانه")).toBe(buildUrlKey("کفش زنانه"));
  });

  it("suffixes on collision within the scope", () => {
    expect(buildUrlKey("Shoes", { existing: ["Shoes"] })).toBe("Shoes-2");
    expect(buildUrlKey("Shoes", { existing: ["Shoes", "Shoes-2"] })).toBe("Shoes-3");
  });

  it("does not suffix when the candidate is free", () => {
    expect(buildUrlKey("Bags", { existing: ["Shoes"] })).toBe("Bags");
  });

  it("falls back to a stable token when nothing url-safe remains", () => {
    expect(buildUrlKey("///")).toBe("item");
    expect(buildUrlKey("   ")).toBe("item");
  });

  it("strips path/query-unsafe punctuation before encoding", () => {
    expect(buildUrlKey("a/b?c#d")).toBe("abcd");
  });
});
