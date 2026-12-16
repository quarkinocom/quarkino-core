import { describe, expect, it } from "vitest";
import type { Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { selectModules } from "../../src/modules/selection.js";

/**
 * A composition knows every unit its process knows, enabled or not (M76
 * D76.4): the answer to "every entry the core defines, running here or not"
 * that a registry with no list of its own reads, where it once kept a list
 * importing every module. It serves only what is enabled.
 */

const keysOf = (composition: Composition, slot: "exporters" | "reports") =>
  composition.slot<{ key: string }>(slot).entries.map((entry) => entry.key);

const ALL = selectModules("all");
const NO_SHOP = selectModules(["content", "engagement"]);

describe("a composition with a module disabled", () => {
  const composition = composeUnits(NO_SHOP.units, NO_SHOP.known);

  it("serves the enabled units' entries, and knows every unit's, in the core's order", () => {
    expect(keysOf(composition, "exporters")).not.toContain("catalog.prices");
    expect(keysOf(composition, "exporters")).toEqual(
      keysOf(composeUnits(NO_SHOP.units), "exporters"),
    );
    expect(keysOf(composition.known!, "exporters")).toContain("catalog.prices");
    expect(keysOf(composition.known!, "exporters")).toEqual(
      keysOf(composeUnits(ALL.units), "exporters"),
    );
  });

  it("is composed once for the pair", () => {
    expect(composeUnits(NO_SHOP.units, NO_SHOP.known)).toBe(composition);
    // The known units are composed once as well, and are theirs alone.
    expect(composition.known).toBe(composeUnits(NO_SHOP.known));
  });

  it("refuses an enabled unit it does not know, naming it", () => {
    expect(() => composeUnits(NO_SHOP.units, NO_SHOP.known.slice(0, 1))).toThrow(
      "The enabled units content, engagement are not among the known units.",
    );
  });
});

describe("a composition with every module enabled", () => {
  it("is the one composed for its units alone, and knows nothing beside them", () => {
    const composition = composeUnits(ALL.units, ALL.known);
    expect(composition).toBe(composeUnits(ALL.units));
    expect(composition.known).toBeUndefined();
  });
});

describe("what a process installs (composeSelection)", () => {
  it("composes the selection with every unit it knows", () => {
    expect(composeSelection(NO_SHOP, undefined)).toBe(composeUnits(NO_SHOP.units, NO_SHOP.known));
    expect(composeSelection(ALL, undefined)).toBe(composeUnits(ALL.units));
  });
});
