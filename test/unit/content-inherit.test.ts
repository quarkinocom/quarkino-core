import { describe, expect, it } from "vitest";
import {
  mergeInherited,
  resolveEffectiveData,
  type InheritContext,
} from "../../src/services/content/content-inherit.service.js";
import type { InheritEntry } from "../../src/repositories/content/entry.repository.js";
import type { ContentTypeWithFields } from "../../src/repositories/content/content-type.repository.js";

// T14.3 — inheritance/override merge + resolver (pure, with a fake context).

describe("mergeInherited", () => {
  it("child present-and-non-null overrides; null/absent inherits", () => {
    expect(mergeInherited({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 });
    expect(mergeInherited({ a: 1, b: 2 }, { a: null, c: 3 })).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("an explicit empty string is an override (not an inherit)", () => {
    expect(mergeInherited({ a: "x" }, { a: "" })).toEqual({ a: "" });
  });

  it("arrays replace; nested objects deep-merge", () => {
    expect(mergeInherited({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
    expect(mergeInherited({ a: { x: 1, y: 2 } }, { a: { y: 3 } })).toEqual({ a: { x: 1, y: 3 } });
  });
});

/** An in-memory inheritance context over a small fixture graph. */
function fakeContext(entries: Record<string, InheritEntry>): InheritContext {
  const type = {
    config: { inheritsFrom: { fieldKey: "parent" } },
  } as unknown as ContentTypeWithFields;
  return {
    getType: () => Promise.resolve(type),
    getEntry: (id) => Promise.resolve(entries[id] ?? null),
  };
}

const entry = (id: string, data: Record<string, unknown>): InheritEntry => ({
  id,
  contentTypeId: "t",
  status: "PUBLISHED",
  data,
});

describe("resolveEffectiveData", () => {
  it("cascades top-down across a 3-level chain (a ← b ← c)", async () => {
    const ctx = fakeContext({
      a: entry("a", { x: "a", parent: null }),
      b: entry("b", { parent: "a", y: "b" }),
      c: entry("c", { parent: "b", z: "c" }),
    });
    const eff = await resolveEffectiveData(entry("c", { parent: "b", z: "c" }), ctx);
    expect(eff).toMatchObject({ x: "a", y: "b", z: "c" });
  });

  it("terminates on a cycle (a ↔ b) instead of looping", async () => {
    const ctx = fakeContext({
      a: entry("a", { parent: "b", av: 1 }),
      b: entry("b", { parent: "a", bv: 2 }),
    });
    const eff = await resolveEffectiveData(entry("a", { parent: "b", av: 1 }), ctx);
    // It resolves without hanging; both values are present from the bounded walk.
    expect(eff).toMatchObject({ av: 1, bv: 2 });
  });
});
