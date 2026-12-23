import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  matchZone,
  type Destination,
  type MatchableZone,
} from "../../src/services/shipping/zone-match.js";

/**
 * A shipping zone that can name a place (M54 T54.6, #723).
 *
 * ## What this is actually for
 *
 * Not a rate that could not be expressed before — a zone matching `"1001?"`
 * already reached Tehran. It is a rate a human can READ and AUDIT: `"1001?"`
 * requires somebody to know what it means, and six months later nobody does.
 *
 * ## The matrix, and the one row that is the regression
 *
 * division-only · division + postcode · two divisions at different depths ·
 * division + union · and **a destination with no division at all**. The last is
 * AC 4 and it is the row that would otherwise be found by a customer: every
 * address written before this milestone has no division, so if the fifth
 * dimension changed anything for them, it changed everything.
 */

const IRAN = "d_iran";
const TEHRAN_PROVINCE = "d_tehran_p";
const TEHRAN_CITY = "d_tehran_c";
const YOUSEF_ABAD = "d_yousef";

/** As `Destination.divisionPath` is built upstream: ancestors AND the place itself. */
const PATH_YOUSEF_ABAD = `/${IRAN}/${TEHRAN_PROVINCE}/${TEHRAN_CITY}/${YOUSEF_ABAD}/`;

function zone(over: Partial<MatchableZone> & { id: string }): MatchableZone {
  return {
    countryCodes: [],
    regionCodes: [],
    postcodePatterns: [],
    divisionIds: [],
    matchesUnion: false,
    sortOrder: 0,
    ...over,
  };
}

function dest(over: Partial<Destination> = {}): Destination {
  return {
    countryCode: "IR",
    regionCode: null,
    postcode: null,
    isUnionMember: false,
    divisionPath: PATH_YOUSEF_ABAD,
    ...over,
  };
}

describe("a zone that names a place (M54 T54.6)", () => {
  // --- AC 2: the prefix comparison ----------------------------------------

  it("AC2 — a zone naming a PROVINCE matches an address four levels inside it", () => {
    const zones = [zone({ id: "province", divisionIds: [TEHRAN_PROVINCE] })];
    const match = matchZone(zones, dest());
    expect(match?.zone.id).toBe("province");
    expect(match?.specificity).toBe("division");
  });

  it("AC2 — a zone naming the address's OWN place matches it", () => {
    const zones = [zone({ id: "hood", divisionIds: [YOUSEF_ABAD] })];
    expect(matchZone(zones, dest())?.zone.id).toBe("hood");
  });

  it("AC2 — a zone naming a place the address is not inside does not match", () => {
    const zones = [zone({ id: "isfahan", divisionIds: ["d_isfahan"] })];
    expect(matchZone(zones, dest())).toBeNull();
  });

  it("AC2 — an id that is a SUBSTRING of a path segment does not match", () => {
    // The comparison is over path SEGMENTS, not over the raw string. A naive
    // `path.includes(id)` would match `d_tehran` against `/d_tehran_p/` and
    // quote a province rate for a place that is not in it.
    const zones = [zone({ id: "near-miss", divisionIds: ["d_tehran"] })];
    expect(matchZone(zones, dest())).toBeNull();
  });

  // --- AC 5: deeper wins ---------------------------------------------------

  it("AC5 — between two division zones, the DEEPER place wins — and still outranks a country zone", () => {
    // The country zone in this set is not decoration. Without it the assertion
    // only measures depth, and depth is compared within a rank — so demoting
    // `division` below `country` (the sabotage the task's definition of done
    // prescribes) would leave this test green while changing which zone is
    // quoted. It is here so the ONE fixture answers both halves of AC 5's
    // claim: deeper wins, and a named place is still more specific than the
    // country containing it.
    const zones = [
      zone({ id: "plain-country", countryCodes: ["IR"] }),
      zone({ id: "province", divisionIds: [TEHRAN_PROVINCE] }),
      zone({ id: "city", divisionIds: [TEHRAN_CITY] }),
      zone({ id: "country-place", divisionIds: [IRAN] }),
    ];
    expect(matchZone(zones, dest())?.zone.id).toBe("city");
  });

  it("AC5 — deeper wins even when the shallower zone sorts first", () => {
    // `sortOrder` is the tie-break WITHIN a depth, and it must not be able to
    // overturn specificity — a province rule sorted to the top would otherwise
    // silently beat the neighbourhood rule written for exactly this street.
    const zones = [
      zone({ id: "province", divisionIds: [TEHRAN_PROVINCE], sortOrder: -10 }),
      zone({ id: "hood", divisionIds: [YOUSEF_ABAD], sortOrder: 99 }),
    ];
    expect(matchZone(zones, dest())?.zone.id).toBe("hood");
  });

  it("AC5 — a zone naming SEVERAL places is scored by the deepest one that matched", () => {
    const zones = [
      zone({ id: "broad", divisionIds: [IRAN, YOUSEF_ABAD] }),
      zone({ id: "city", divisionIds: [TEHRAN_CITY] }),
    ];
    expect(matchZone(zones, dest())?.zone.id).toBe("broad");
  });

  it("ties at the same depth still break by sortOrder, deterministically", () => {
    const zones = [
      zone({ id: "second", divisionIds: [TEHRAN_CITY], sortOrder: 5 }),
      zone({ id: "first", divisionIds: [TEHRAN_CITY], sortOrder: 1 }),
    ];
    expect(matchZone(zones, dest())?.zone.id).toBe("first");
  });

  // --- AC 3: where `division` sits on the ladder ---------------------------

  it("AC3 — a postcode pattern still beats a named place, and the level is reported", () => {
    // The decision, asserted: a postcode pattern is the finest instrument here,
    // and a division may be a continent. Ranking division top would let a zone
    // naming "Asia" beat one naming `1001?`.
    const zones = [
      zone({ id: "post", postcodePatterns: ["1001?"] }),
      zone({ id: "hood", divisionIds: [YOUSEF_ABAD] }),
    ];
    const match = matchZone(zones, dest({ postcode: "10014" }));
    expect(match?.zone.id).toBe("post");
    expect(match?.specificity).toBe("postcode");
  });

  it("AC3 — a named place beats a region CODE for the same place", () => {
    // The readable form must win over the unreadable one, or the feature does
    // not deliver the property it exists for.
    const zones = [
      zone({ id: "region", regionCodes: ["IR-23"] }),
      zone({ id: "province", divisionIds: [TEHRAN_PROVINCE] }),
    ];
    const match = matchZone(zones, dest({ regionCode: "IR-23" }));
    expect(match?.zone.id).toBe("province");
    expect(match?.specificity).toBe("division");
  });

  it("AC3 — a named place beats a country zone and the union zone", () => {
    const zones = [
      zone({ id: "country", countryCodes: ["IR"] }),
      zone({ id: "union", matchesUnion: true }),
      zone({ id: "province", divisionIds: [TEHRAN_PROVINCE] }),
    ];
    expect(matchZone(zones, dest({ isUnionMember: true }))?.zone.id).toBe("province");
  });

  // --- AC 4 + AC 6: nothing that existed behaves differently ---------------

  it("AC4 — a destination with NO division matches exactly as it did before", () => {
    const zones = [
      zone({ id: "country", countryCodes: ["IR"] }),
      zone({ id: "province", divisionIds: [TEHRAN_PROVINCE] }),
    ];
    // Both the explicit null and the absent property, because every address
    // written before M54 is one or the other depending on the caller.
    for (const d of [dest({ divisionPath: null }), { ...dest(), divisionPath: undefined }]) {
      const match = matchZone(zones, d);
      expect(match?.zone.id).toBe("country");
      expect(match?.specificity).toBe("country");
    }
  });

  it("AC4 — a zone with no divisions is untouched by a destination that has one", () => {
    const zones = [zone({ id: "country", countryCodes: ["IR"] })];
    expect(matchZone(zones, dest())?.specificity).toBe("country");
  });

  it("AC6 — the union rule is untouched: it still reads the flag and nothing else", () => {
    const zones = [zone({ id: "union", matchesUnion: true })];
    const match = matchZone(zones, dest({ countryCode: "IT", isUnionMember: true }));
    expect(match?.zone.id).toBe("union");
    expect(match?.specificity).toBe("union");
    // And a non-member is still not in it, whatever its division says.
    expect(matchZone(zones, dest({ isUnionMember: false }))).toBeNull();
  });

  // --- AC 1: the module is still pure --------------------------------------

  it("AC1 — zone-match.ts performs no I/O and imports nothing that could", () => {
    // Structural, because purity is the property the whole shipping engine's
    // testability rests on, and the easy way to write the division level was to
    // resolve the path in here. The path is injected, exactly as
    // `isUnionMember` already is — the precedent was in the file.
    const source = readFileSync(join(process.cwd(), "src/services/shipping/zone-match.ts"), "utf8");
    expect(source).not.toMatch(/^import\s/m);
    expect(source).not.toMatch(/\bprisma\b|\brepositories\//);
    expect(source).not.toMatch(/\basync\b|\bawait\b/);
  });
});
