import { describe, expect, it } from "vitest";
import {
  assertDepth,
  assertHierarchy,
  assertIconChoice,
  assertSameTaxonomy,
  isWithinSubtree,
  MAX_TERM_DEPTH,
} from "../../src/services/taxonomy/term-validation.js";

// T13.3 — pure structural guards for taxonomy terms.

describe("term validation (T13.3)", () => {
  it("a flat taxonomy forbids parents", () => {
    expect(() => assertHierarchy(true, "p")).not.toThrow();
    expect(() => assertHierarchy(false, null)).not.toThrow();
    expect(() => assertHierarchy(false, "p")).toThrow();
  });

  it("bounds depth", () => {
    expect(() => assertDepth(null)).not.toThrow(); // root = depth 0
    expect(() => assertDepth(MAX_TERM_DEPTH - 1)).not.toThrow(); // child at MAX depth
    expect(() => assertDepth(MAX_TERM_DEPTH)).toThrow(); // would exceed
  });

  it("requires a same-taxonomy parent", () => {
    expect(() => assertSameTaxonomy("tax1", "tax1")).not.toThrow();
    expect(() => assertSameTaxonomy("tax2", "tax1")).toThrow();
  });

  it("rejects two image sources at once", () => {
    expect(() => assertIconChoice("star", null)).not.toThrow();
    expect(() => assertIconChoice(null, "asset")).not.toThrow();
    expect(() => assertIconChoice(null, null)).not.toThrow();
    expect(() => assertIconChoice("star", "asset")).toThrow();
  });

  it("detects a term within another's subtree (cycle guard)", () => {
    const a = { id: "a", path: "/" };
    const b = { id: "b", path: "/a/" };
    const c = { id: "c", path: "/a/b/" };
    expect(isWithinSubtree(c, a)).toBe(true);
    expect(isWithinSubtree(b, a)).toBe(true);
    expect(isWithinSubtree(a, a)).toBe(true); // self
    expect(isWithinSubtree(a, c)).toBe(false);
  });

  // T52.1 (#431 AC2) — the guard is a prefix test on the materialized path, so
  // depth costs it nothing; what that claim needs is a test at each depth
  // rather than the direct case standing in for all of them.
  it("holds at every depth, and from a middle node as well as the root", () => {
    const d0 = { id: "d0", path: "/" };
    const d1 = { id: "d1", path: "/d0/" };
    const d2 = { id: "d2", path: "/d0/d1/" };
    const d3 = { id: "d3", path: "/d0/d1/d2/" };

    expect(isWithinSubtree(d1, d0)).toBe(true); // depth 1
    expect(isWithinSubtree(d2, d0)).toBe(true); // depth 2
    expect(isWithinSubtree(d3, d0)).toBe(true); // depth 3
    expect(isWithinSubtree(d3, d1)).toBe(true); // depth 2, ancestor is not the root
    expect(isWithinSubtree(d3, d2)).toBe(true); // depth 1, ancestor is not the root

    // Upwards is not "within": moving a descendant under its own ancestor is a
    // legitimate move, and a guard that refuses it refuses everything.
    expect(isWithinSubtree(d0, d3)).toBe(false);
    expect(isWithinSubtree(d1, d3)).toBe(false);
  });

  it("does not mistake an id PREFIX for an ancestor", () => {
    // "/d1/" starts with "/d/" only if the separator is dropped. Ids are cuids
    // and collisions of this shape are unlikely rather than impossible, and the
    // separator is what makes it impossible instead.
    const short = { id: "d", path: "/" };
    const other = { id: "x", path: "/d1/" };
    expect(isWithinSubtree(other, short)).toBe(false);
  });
});
