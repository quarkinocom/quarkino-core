import { describe, expect, it } from "vitest";
import {
  composedDerived,
  composedMap,
  NothingComposedError,
  runInComposition,
  type Composition,
} from "../../src/modules/composed.js";

/**
 * A registry with no list of its own (M76 T76.2, D76.4): it answers from the
 * composition where it is read, in composition order, and refuses by name
 * where nothing is composed, rather than answering from a list the kernel
 * would have to import from every module. "Every entry the core defines" is
 * read from the units the composition knows, enabled or not. Compositions here
 * are built by hand: the mechanism is under test, not the modules.
 */

interface Entry {
  key: string;
}

/** A composition of these entries, knowing `known` besides where it is given. */
const composing = (entries: readonly Entry[], known?: readonly Entry[]): Composition => {
  const frozen = Object.freeze([...entries]);
  return {
    slot: <T>() => ({ owned: [], entries: frozen as unknown as readonly T[] }),
    features: [],
    known: known ? composing(known) : undefined,
  } as Composition;
};

const A = { key: "a" };
const B = { key: "b" };
const C = { key: "c" };

describe("a derived registry with no list (D76.4)", () => {
  const keysOf = composedDerived<Entry, string[]>("reports", (entries) =>
    entries.map((entry) => entry.key),
  );

  it("refuses where nothing is composed, naming the slot and the rule", () => {
    expect(() => keysOf()).toThrow(NothingComposedError);
    expect(() => keysOf()).toThrow(/"reports" is read where nothing is composed.*D76\.4/);
  });

  it("answers from the composition it is read in, in composition order", () => {
    expect(runInComposition(composing([B, A, C]), keysOf)).toEqual(["b", "a", "c"]);
    expect(runInComposition(composing([A]), keysOf)).toEqual(["a"]);
  });

  it("builds once per composition", () => {
    const composition = composing([A, B]);
    const first = runInComposition(composition, keysOf);
    expect(runInComposition(composition, keysOf)).toBe(first);
  });

  it("reads every entry from the units the composition knows, and refuses where nothing is", () => {
    expect(() => keysOf.every).toThrow(NothingComposedError);
    // Where it knows nothing beside what it runs, every entry is what it runs.
    expect(runInComposition(composing([A]), () => keysOf.every)).toEqual(["a"]);
    expect(runInComposition(composing([A], [A, B, C]), () => [keysOf(), keysOf.every])).toEqual([
      ["a"],
      ["a", "b", "c"],
    ]);
  });
});

describe("a keyed registry with no list (D76.4)", () => {
  const registry = composedMap<Entry>(
    "exporters",
    (entries) => new Map(entries.map((entry) => [entry.key, entry])),
  );

  it("refuses where nothing is composed", () => {
    expect(() => registry.get("a")).toThrow(NothingComposedError);
  });

  it("reads the composition's entries by key and in order", () => {
    runInComposition(composing([C, A]), () => {
      expect(registry.get("a")).toBe(A);
      expect(registry.has("b")).toBe(false);
      expect(registry.keys()).toEqual(["c", "a"]);
    });
  });

  it("answers `defined` from the units the composition knows, a disabled one's too", () => {
    runInComposition(composing([A], [A, B]), () => {
      expect(registry.get("b")).toBeUndefined();
      expect(registry.defined("b")).toBe(B);
      expect(registry.defined("c")).toBeUndefined();
    });
    expect(() => registry.defined("a")).toThrow(NothingComposedError);
  });

  it("answers a test's own entry anywhere, and nothing else where nothing is composed", () => {
    const own = { key: "own" };
    registry.addForTests([own], (entry) => entry.key);
    try {
      expect(registry.defined("own")).toBe(own);
      expect(() => registry.defined("a")).toThrow(NothingComposedError);
      expect(runInComposition(composing([A]), () => registry.keys())).toEqual(["a", "own"]);
    } finally {
      registry.removeForTests(["own"]);
    }
  });
});

describe("a registry that still has its list", () => {
  it("answers from it where nothing is composed, as before D76.4", () => {
    const keysOf = composedDerived<Entry, string[]>("dashboardWidgets", [A, B], (entries) =>
      entries.map((entry) => entry.key),
    );
    expect(keysOf()).toEqual(["a", "b"]);
    expect(keysOf.every).toEqual(["a", "b"]);
  });
});
