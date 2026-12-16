import { describe, expect, it } from "vitest";
import { defineFeature } from "../../src/services/features/define.js";
import {
  allFeatures,
  buildFeatureRegistryForTests,
  defaultFeatureStates,
  dependentsOf,
  dependenciesOf,
  getFeature,
  isCoreFeature,
} from "../../src/services/features/registry.js";
import type { FeatureDefinition } from "../../src/services/features/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const ok = (over: Partial<FeatureDefinition> = {}): FeatureDefinition =>
  defineFeature({
    key: "sample",
    label: "Sample",
    description: "A sample feature.",
    group: "content",
    defaultEnabled: true,
    ...over,
  });

describe("feature registry (M23 T23.1)", () => {
  describe("defineFeature guards", () => {
    it("freezes a valid def", () => {
      expect(Object.isFrozen(ok())).toBe(true);
    });
    it("rejects a non-snake_case key", () => {
      expect(() => ok({ key: "Bad-Key" })).toThrow(/snake_case/);
    });
    it("rejects an unknown capability", () => {
      expect(() => ok({ capability: "nope:manage" as never })).toThrow(/unknown capability/);
    });
    it("rejects a core feature that defaults off", () => {
      expect(() => ok({ core: true, defaultEnabled: false })).toThrow(/must default enabled/);
    });
    it("requires a label + description + group", () => {
      expect(() => ok({ label: " " })).toThrow(/needs a label/);
      expect(() => ok({ description: "" })).toThrow(/needs a description/);
      expect(() => ok({ group: "" })).toThrow(/needs a group/);
    });
  });

  describe("registry build guards", () => {
    it("throws on a duplicate key", () => {
      expect(() => buildFeatureRegistryForTests([ok(), ok()])).toThrow(/Duplicate/);
    });
    it("throws on an unknown dependency", () => {
      expect(() => buildFeatureRegistryForTests([ok({ dependsOn: ["ghost"] })])).toThrow(
        /unknown feature/,
      );
    });
    it("throws on a dependency cycle", () => {
      const a = ok({ key: "a", dependsOn: ["b"] });
      const b = ok({ key: "b", dependsOn: ["a"] });
      expect(() => buildFeatureRegistryForTests([a, b])).toThrow(/cycle/);
    });
    it("accepts a valid DAG", () => {
      const a = ok({ key: "a" });
      const b = ok({ key: "b", dependsOn: ["a"] });
      const c = ok({ key: "c", dependsOn: ["a", "b"] });
      expect(buildFeatureRegistryForTests([a, b, c]).size).toBe(3);
    });
  });

  describe("the real catalog", () => {
    it("registers core + optional features with unique keys", () => {
      const keys = allFeatures().map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toEqual(expect.arrayContaining(["content", "cases", "catalog", "two_factor"]));
    });
    it("marks the structural features core (and they default on)", () => {
      for (const k of ["auth", "content", "media", "users", "settings", "notifications"]) {
        expect(isCoreFeature(k)).toBe(true);
        expect(getFeature(k)?.defaultEnabled).toBe(true);
      }
    });
    it("wires the commerce + case dependency graph", () => {
      expect(dependenciesOf("checkout").sort()).toEqual(["cart", "shipping"]);
      expect(dependenciesOf("cart")).toEqual(["catalog"]);
      expect(dependenciesOf("cases")).toEqual(["forms"]);
      // disabling catalog would break cart + checkout + coupons (transitive)
      expect(dependentsOf("catalog").sort()).toEqual(["cart", "checkout", "coupons"]);
      // The wallet is its own module and needs no basket (M80 T80.2).
      expect(dependenciesOf("wallet")).toEqual([]);
    });
    it("default states force core on and default optional features on (opt-out model)", () => {
      const states = defaultFeatureStates();
      expect(states.content).toBe(true); // core
      expect(states.catalog).toBe(true); // optional, defaults on
      expect(states.cases).toBe(true); // optional, defaults on
    });
  });
});
