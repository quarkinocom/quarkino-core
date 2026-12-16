import { describe, expect, it } from "vitest";
import { MAX_PATH_LENGTH, normalisePath } from "../../src/services/seo/url-path.js";

/**
 * The one path normalisation M47 keys on (T47.1a, T47.1b).
 *
 * It is tested on its own rather than only through the collector because two
 * features depend on it agreeing with itself: an operator turns a collected 404
 * into a redirect in one action, and if the collector and the redirect table
 * normalised differently that redirect would be created for a path that never
 * arrives. These cases are the contract both sides are written against.
 */

describe("normalisePath (M47 T47.1a)", () => {
  it("keeps an ordinary path as it is", () => {
    expect(normalisePath("/products/leather-bag")).toBe("/products/leather-bag");
  });

  // ---------------------------------------------------------------------------
  // T47.1a AC2 — paths differing only by the normalisation rules aggregate to
  // one row. Each pair below is the same broken link written differently, and
  // the whole point of the rule set is that they collapse.
  // ---------------------------------------------------------------------------

  it("aggregates the shapes the same dead link arrives in (AC2)", () => {
    const canonical = "/products/leather-bag";
    for (const variant of [
      "/products/leather-bag/", // trailing slash
      "/Products/Leather-Bag", // case
      "/products/leather-bag?utm_source=newsletter", // campaign query
      "/products/leather-bag#reviews", // fragment
      "//products//leather-bag", // doubled slashes
      "products/leather-bag", // missing leading slash
      "/products/leather-bag?a=1&b=2", // any query at all
    ]) {
      expect(normalisePath(variant), variant).toBe(canonical);
    }
  });

  it("decodes a percent-escape so an accented path is one row, not two", () => {
    expect(normalisePath("/caf%C3%A9")).toBe(normalisePath("/café"));
  });

  it("decodes exactly once, so a double-encoded path cannot become another one", () => {
    // `%252e%252e` decodes once to `%2e%2e` and only twice to `..`. Decoding in
    // a loop would let a crafted path normalise onto a different path than the
    // one the request actually asked for.
    expect(normalisePath("/a/%252e%252e/b")).toBe("/a/%2e%2e/b");
  });

  it("survives a malformed escape rather than discarding the path", () => {
    // A scanner sends these constantly, and `decodeURIComponent` throws on
    // them. The operator still needs to see what somebody linked.
    expect(normalisePath("/broken-%")).toBe("/broken-%");
    expect(normalisePath("/broken-%zz")).toBe("/broken-%zz");
  });

  it("keeps the root as the root", () => {
    expect(normalisePath("/")).toBe("/");
    expect(normalisePath("//")).toBe("/");
  });

  // ---------------------------------------------------------------------------
  // The security-shaped cases. A path field that quietly accepts an absolute or
  // protocol-relative URL is the front half of an open redirector, so the
  // normaliser refuses one and flattens the other.
  // ---------------------------------------------------------------------------

  it("refuses an absolute URL, rather than guessing which part was meant", () => {
    for (const absolute of [
      "https://evil.example/x",
      "http://evil.example",
      "javascript:alert(1)",
      "HTTPS://evil.example/x",
    ]) {
      expect(normalisePath(absolute), absolute).toBeNull();
    }
  });

  it("flattens a protocol-relative URL into a path instead of leaving it one", () => {
    // `//evil.example/x` is an absolute URL to a browser. As a stored path it
    // must be inert, so the doubled slash collapses and it becomes an ordinary
    // (missing) path on this site.
    expect(normalisePath("//evil.example/x")).toBe("/evil.example/x");
  });

  it("returns null for input that is not a path at all", () => {
    expect(normalisePath("")).toBeNull();
    expect(normalisePath("   ")).toBeNull();
    expect(normalisePath("?only=query")).toBeNull();
  });

  it("truncates rather than rejecting an over-long path", () => {
    // A path is a key here, and an unbounded key is an unbounded index entry.
    // Truncating keeps the row; rejecting would lose the fact that something is
    // hammering a very long URL, which is itself worth seeing.
    const long = `/${"a".repeat(MAX_PATH_LENGTH * 2)}`;
    expect(normalisePath(long)).toHaveLength(MAX_PATH_LENGTH);
  });
});
