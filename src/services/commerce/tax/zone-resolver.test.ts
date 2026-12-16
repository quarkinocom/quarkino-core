import { describe, expect, it } from "vitest";
import { matchLevel, resolveZone, type ZoneCandidate } from "./zone-resolver.js";
import { effectivePercent, orderComponents } from "./types.js";

/**
 * M29 T29.6 — zone precedence and component maths, both pure.
 *
 * "Which zone did this order use?" must have exactly ONE answer, forever, and it
 * must not depend on the order rows came back in — hence the ordering assertions
 * as much as the matching ones.
 */

function zone(overrides: Partial<ZoneCandidate> & { key: string }): ZoneCandidate {
  return {
    id: overrides.key,
    countryCodes: [],
    regionCodes: [],
    postcodePrefixes: [],
    priority: 0,
    isDefault: false,
    ...overrides,
  };
}

const world = zone({ key: "world", isDefault: true });
const italy = zone({ key: "it", countryCodes: ["IT"] });
const sicily = zone({ key: "sicily", countryCodes: ["IT"], regionCodes: ["IT-82"] });
const livigno = zone({ key: "livigno", countryCodes: ["IT"], postcodePrefixes: ["23030"] });
const all = [world, italy, sicily, livigno];

describe("zone matching", () => {
  it("matches a country zone for an address in that country", () => {
    expect(matchLevel(italy, { countryCode: "IT" })).toBe("country");
    expect(matchLevel(italy, { countryCode: "FR" })).toBeNull();
    expect(matchLevel(italy, { countryCode: "it" })).toBe("country"); // case-insensitive
  });

  it("only matches the catch-all when it names no countries", () => {
    expect(matchLevel(world, { countryCode: "JP" })).toBe("default");
    expect(matchLevel(zone({ key: "x" }), { countryCode: "JP" })).toBeNull();
  });

  it("treats a narrowed zone as no match when the narrowing misses", () => {
    // A region-scoped zone is NOT a country-level fallback for the rest of Italy.
    expect(matchLevel(sicily, { countryCode: "IT", regionCode: "IT-25" })).toBeNull();
    expect(matchLevel(sicily, { countryCode: "IT", regionCode: "IT-82" })).toBe("region");
    expect(matchLevel(livigno, { countryCode: "IT", postcode: "20100" })).toBeNull();
    expect(matchLevel(livigno, { countryCode: "IT", postcode: "23030" })).toBe("postcode");
  });

  it("ignores spacing in a postcode", () => {
    const uk = zone({ key: "uk", countryCodes: ["GB"], postcodePrefixes: ["SW1A"] });
    expect(matchLevel(uk, { countryCode: "GB", postcode: "sw1a 1aa" })).toBe("postcode");
  });
});

describe("zone precedence", () => {
  it("prefers postcode over region over country over the catch-all", () => {
    expect(
      resolveZone(all, { countryCode: "IT", regionCode: "IT-82", postcode: "23030" })?.zone.key,
    ).toBe("livigno");
    expect(resolveZone(all, { countryCode: "IT", regionCode: "IT-82" })?.zone.key).toBe("sicily");
    expect(resolveZone(all, { countryCode: "IT" })?.zone.key).toBe("it");
    expect(resolveZone(all, { countryCode: "JP" })?.zone.key).toBe("world");
  });

  it("does not depend on the order the zones arrive in", () => {
    const reversed = [...all].reverse();
    const address = { countryCode: "IT", regionCode: "IT-82" };
    expect(resolveZone(reversed, address)?.zone.key).toBe(resolveZone(all, address)?.zone.key);
  });

  it("separates two equally specific zones by priority, then by key", () => {
    const a = zone({ key: "a", countryCodes: ["IT"], priority: 1 });
    const b = zone({ key: "b", countryCodes: ["IT"], priority: 5 });
    expect(resolveZone([a, b], { countryCode: "IT" })?.zone.key).toBe("b");

    const c = zone({ key: "c", countryCodes: ["IT"] });
    const d = zone({ key: "d", countryCodes: ["IT"] });
    expect(resolveZone([d, c], { countryCode: "IT" })?.zone.key).toBe("c"); // alphabetical
  });

  it("returns null when nothing matches and there is no catch-all", () => {
    expect(resolveZone([italy], { countryCode: "JP" })).toBeNull();
    expect(resolveZone([], { countryCode: "IT" })).toBeNull();
  });

  it("reports HOW specifically it matched, for auditability", () => {
    expect(resolveZone(all, { countryCode: "IT", postcode: "23030" })?.level).toBe("postcode");
    expect(resolveZone(all, { countryCode: "JP" })?.level).toBe("default");
  });
});

describe("component maths", () => {
  it("sums plain components", () => {
    expect(effectivePercent([{ key: "vat", percent: 22 }])).toBeCloseTo(22, 10);
    expect(
      effectivePercent([
        { key: "a", percent: 10 },
        { key: "b", percent: 9 },
      ]),
    ).toBeCloseTo(19, 10);
  });

  it("compounds a component on top of the ones before it", () => {
    // Canada: 5% GST, then 9.975% QST on (net + GST) → 15.474%, not 14.975%.
    expect(
      effectivePercent([
        { key: "gst", percent: 5 },
        { key: "qst", percent: 9.975, compound: true },
      ]),
    ).toBeCloseTo(15.47375, 6);
  });

  it("applies components in priority order, then declaration order", () => {
    const ordered = orderComponents([
      { key: "late", percent: 1, priority: 9 },
      { key: "early", percent: 2, priority: 1 },
      { key: "middle", percent: 3, priority: 1 },
    ]);
    expect(ordered.map((c) => c.key)).toEqual(["early", "middle", "late"]);
  });

  it("treats an empty list as no tax", () => {
    expect(effectivePercent([])).toBe(0);
  });
});
