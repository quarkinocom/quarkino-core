import { describe, expect, it } from "vitest";
import {
  DIVISION_LEVELS,
  MAX_DIVISION_DEPTH,
  assertChildLevelIsDeeper,
  assertDivisionDepth,
  assertNoCycle,
  levelRank,
} from "../../src/services/geo/division-validation.js";

/**
 * The one rule geography adds, and the three refusals that overlap (M54 T54.3).
 *
 * ## Why every assertion here reads the MESSAGE KEY
 *
 * A move can be refused for three different reasons and all three are a 400:
 * the new parent is inside the moved node's own subtree, the child's level is
 * not deeper than the parent's, or the depth bound was reached. Building a
 * chain long enough to be a deep cycle also builds one long enough to trip the
 * level rule, so the guards overlap **precisely where the interesting case is**.
 *
 * A test asserting only the status code therefore proves nothing about WHICH
 * guard fired — and two of the three could be deleted with every such test
 * still green. So each one is asserted by its key. (This is not hypothetical:
 * a sibling lane removed a term cycle guard the same week and its depth-3 test
 * passed, because the depth guard refused the request instead.)
 */

function keyOf(fn: () => void): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as { messageKey?: string }).messageKey;
  }
}

describe("a child's level must be deeper than its parent's (AC 3)", () => {
  it("accepts the next tier down", () => {
    expect(keyOf(() => assertChildLevelIsDeeper("PROVINCE", "COUNTRY"))).toBeUndefined();
  });

  it("AC3 — refuses a child at the SAME level, naming both levels", () => {
    expect(keyOf(() => assertChildLevelIsDeeper("CITY", "CITY"))).toBe("geo.level_not_deeper");
  });

  it("AC3 — refuses a child SHALLOWER than its parent, naming both levels", () => {
    expect(keyOf(() => assertChildLevelIsDeeper("COUNTRY", "CITY"))).toBe("geo.level_not_deeper");
  });

  it("AC3 — the refusal carries both level names, because 'invalid parent' is unactionable", () => {
    try {
      assertChildLevelIsDeeper("COUNTRY", "CITY");
      expect.unreachable("should have thrown");
    } catch (error) {
      const params = (error as { messageParams?: Record<string, unknown> }).messageParams;
      expect(params).toEqual({ child: "COUNTRY", parent: "CITY" });
      // …and names them by catalogue key, so the reader is told them in their
      // own words, not as the code spells them (#221).
      const terms = (error as { messageTerms?: Record<string, unknown> }).messageTerms;
      expect(terms).toEqual({ child: "geo.level.COUNTRY", parent: "geo.level.CITY" });
    }
  });

  it("accepts any level at the root, where there is no parent to be deeper than", () => {
    for (const level of DIVISION_LEVELS) {
      expect(keyOf(() => assertChildLevelIsDeeper(level, null))).toBeUndefined();
    }
  });

  // --- AC 4: the behaviour a reader will assume is a bug -------------------

  it("AC4 — ACCEPTS a level SKIP: a city directly inside a country", () => {
    // Its own test, and this comment, because it looks like a missing
    // validation. Several countries have no province tier at all — Iran runs
    // ostan → shahrestan → bakhsh, Italy runs regione → provincia → comune —
    // and a rule demanding the next tier down would make them unrepresentable.
    // That is the whole reason this is a tree and not six typed columns.
    expect(keyOf(() => assertChildLevelIsDeeper("CITY", "COUNTRY"))).toBeUndefined();
  });

  it("AC4 — accepts a skip of any width, including continent to neighbourhood", () => {
    expect(keyOf(() => assertChildLevelIsDeeper("NEIGHBOURHOOD", "CONTINENT"))).toBeUndefined();
  });

  it("orders the ladder shallowest first — the array IS the rule", () => {
    expect(levelRank("CONTINENT")).toBe(0);
    expect(levelRank("NEIGHBOURHOOD")).toBe(DIVISION_LEVELS.length - 1);
    const ranks = DIVISION_LEVELS.map(levelRank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });
});

describe("the depth bound (AC 6)", () => {
  it("derives the maximum from the ladder rather than from a typed number", () => {
    // If it were a literal, adding a seventh tier would silently leave the
    // bound at six and refuse the level somebody had just added.
    expect(MAX_DIVISION_DEPTH).toBe(DIVISION_LEVELS.length - 1);
  });

  it("AC6 — refuses a depth past the maximum, with its own key", () => {
    expect(keyOf(() => assertDivisionDepth(null))).toBeUndefined();
    expect(keyOf(() => assertDivisionDepth(MAX_DIVISION_DEPTH - 1))).toBeUndefined();
    expect(keyOf(() => assertDivisionDepth(MAX_DIVISION_DEPTH))).toBe("geo.too_deep");
  });

  it("AC6 — is a BACKSTOP the level rule makes unreachable, and is tested directly for that reason", () => {
    // Six levels, each child strictly deeper than its parent, so a legal tree
    // cannot exceed depth 5 — this assertion can never fire on input a caller
    // supplies. It is called directly here rather than through a built chain,
    // because a test that built a seven-deep chain would be refused by the
    // LEVEL rule and would then be reporting the level guard's work under the
    // depth guard's name.
    expect(MAX_DIVISION_DEPTH).toBe(5);
    expect(keyOf(() => assertDivisionDepth(5))).toBe("geo.too_deep");
    // And the proof that the level rule is what actually bounds a real tree:
    // the deepest legal chain is exactly the ladder.
    expect(DIVISION_LEVELS.length - 1).toBe(MAX_DIVISION_DEPTH);
  });
});

describe("the cycle guard (AC 2)", () => {
  const root = { id: "r", path: "/" };
  const mid = { id: "m", path: "/r/" };
  const leaf = { id: "l", path: "/r/m/" };
  const deep = { id: "d", path: "/r/m/l/" };

  it("AC2 — refuses a move under a child (depth 1), with the CYCLE key", () => {
    expect(keyOf(() => assertNoCycle(root, mid))).toBe("geo.cycle");
  });

  it("AC2 — refuses a move under a grandchild (depth 2)", () => {
    expect(keyOf(() => assertNoCycle(root, leaf))).toBe("geo.cycle");
  });

  it("AC2 — refuses a move under a descendant three levels down", () => {
    // The one that separates a prefix test from a parent-walk. A guard written
    // as "is the new parent my direct child" passes the first case and fails
    // silently here.
    expect(keyOf(() => assertNoCycle(root, deep))).toBe("geo.cycle");
  });

  it("AC2 — refuses a move under ITSELF", () => {
    expect(keyOf(() => assertNoCycle(mid, mid))).toBe("geo.cycle");
  });

  it("allows a move to a root, and to an unrelated branch", () => {
    expect(keyOf(() => assertNoCycle(mid, null))).toBeUndefined();
    expect(keyOf(() => assertNoCycle(mid, { id: "other", path: "/" }))).toBeUndefined();
  });

  it("does not mistake an id that is a STRING prefix of another for an ancestor", () => {
    // `/r/mm/` must not read as inside `/r/m/`. It would, without the trailing
    // separator the shared prefix builder puts there.
    expect(keyOf(() => assertNoCycle({ id: "m", path: "/r/" }, { id: "x", path: "/r/mm/" }))).toBe(
      undefined,
    );
  });
});
