import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const { ZONE_MATCH_DIMENSIONS, zoneCanMatch } =
  await import("../../../src/services/shipping/zone-match.js");

/**
 * The write-time refusal and the matcher agree about what a zone matches on
 * (#852).
 *
 * ## The sentence this file exists for
 *
 * > a zone with no country codes, no region codes, no postcode patterns, no
 * > division ids and `matchesUnion: false` is accepted with 201 and can never
 * > match any destination
 *
 * The refusal that closes that has to enumerate exactly what `matchLevel`
 * tests. If a sixth dimension is added to the matcher and not to the list, the
 * refusal starts rejecting zones that name the only kind of place they have —
 * a guard that is wrong in the direction of refusing correct work, which is the
 * failure mode that gets a guard deleted.
 *
 * So the list is checked against the matcher's own body, in BOTH directions:
 *
 * 1. Every `zone.<property>` `matchLevel` reads is in `ZONE_MATCH_DIMENSIONS`.
 *    A dimension the matcher tests and the guard does not know about is one a
 *    zone can be built entirely from and still be refused.
 * 2. Every declared dimension is read by `matchLevel`. A dimension the guard
 *    accepts and the matcher ignores is a zone the operator was told is fine
 *    and that still matches nothing — the defect, wearing the fix's clothes.
 *
 * ## Why a textual sweep and not a runtime probe
 *
 * A probe would have to invent a destination per dimension, and a dimension
 * whose probe is wrong reads as absent — the sweep sees the property access
 * itself, which is the thing that actually decides.
 */

const MATCHER = "src/services/shipping/zone-match.ts";

/** One function's body in `zone-match.ts`, brace-matched from its signature. */
function bodyOf(name: string): string {
  const source = readFileSync(MATCHER, "utf8");
  const start = source.search(new RegExp(`function ${name}\\(`));
  expect(start, `${MATCHER} no longer declares ${name}`).toBeGreaterThan(-1);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`${name}'s body is not brace-balanced`);
}

/**
 * `matchLevel`'s body **and the bodies of the helpers it calls**.
 *
 * 🔴 The first draft read `matchLevel` alone and reported that the matcher never
 * touches `divisionIds` — it does, through `divisionDepthOf(zone, dest)`. A
 * sweep over one function cannot see a dimension that lives one call away, and
 * the shape of that mistake is on the record: a registry inspecting NODES
 * cannot see a delegation in an EDGE. One level of delegation is resolved here,
 * by name, within the same module.
 */
function matchLevelBody(): string {
  const source = readFileSync(MATCHER, "utf8");
  const own = bodyOf("matchLevel");
  const called = new Set<string>();
  for (const match of own.matchAll(/\b([a-zA-Z_]\w*)\(/g)) {
    const name = match[1] ?? "";
    if (name && new RegExp(`function ${name}\\(`).test(source)) called.add(name);
  }
  return [own, ...[...called].map((name) => bodyOf(name))].join("\n");
}

/** Every `zone.<property>` the matcher reads, less the ones that rank rather than match. */
function dimensionsRead(): Set<string> {
  // `sortOrder` and `id` are how a match is RANKED and reported once it has
  // happened; they are not places, and a zone carrying only a sort order
  // matches nothing. They are excluded here by name, with that reason, rather
  // than by a pattern that would quietly swallow a sixth real dimension.
  const NOT_A_PLACE = new Set(["sortOrder", "id"]);
  const found = new Set<string>();
  for (const match of matchLevelBody().matchAll(/\bzone\.(\w+)/g)) {
    const property = match[1] ?? "";
    if (property && !NOT_A_PLACE.has(property)) found.add(property);
  }
  return found;
}

describe("a shipping zone's match dimensions are declared where they are read", () => {
  it("the guard on the guard: the sweep finds something", () => {
    // A brace-walker that silently returned an empty body would make every
    // assertion below vacuous, and the file would pass loudest when it had
    // stopped working.
    expect(matchLevelBody().length).toBeGreaterThan(200);
    expect(dimensionsRead().size).toBeGreaterThanOrEqual(5);
  });

  it("every dimension the matcher reads is declared", () => {
    const declared = new Set<string>(ZONE_MATCH_DIMENSIONS);
    for (const property of dimensionsRead()) {
      expect
        .soft(
          declared.has(property),
          `matchLevel reads \`zone.${property}\` and ZONE_MATCH_DIMENSIONS does not list it — ` +
            `a zone built entirely from ${property} would be refused as matching nothing. ` +
            `Add it in ${MATCHER}.`,
        )
        .toBe(true);
    }
  });

  it("every declared dimension is read by the matcher", () => {
    const read = dimensionsRead();
    for (const dimension of ZONE_MATCH_DIMENSIONS) {
      expect
        .soft(
          read.has(dimension),
          `ZONE_MATCH_DIMENSIONS lists "${dimension}" and matchLevel never reads it — ` +
            `a zone carrying only that would be accepted and still match nothing.`,
        )
        .toBe(true);
    }
  });

  it("each dimension ALONE makes a zone matchable, and all five empty does not", () => {
    // The predicate the refusal is built on, exercised per dimension: a guard
    // that happened to test only `countryCodes` would pass both set comparisons
    // above and still refuse a legitimate postcode-only zone.
    const EMPTY = {
      countryCodes: [],
      regionCodes: [],
      postcodePatterns: [],
      divisionIds: [],
      matchesUnion: false,
    };
    expect(zoneCanMatch(EMPTY), "a zone with nothing at all is matchable").toBe(false);
    for (const dimension of ZONE_MATCH_DIMENSIONS) {
      const only =
        dimension === "matchesUnion"
          ? { ...EMPTY, matchesUnion: true }
          : { ...EMPTY, [dimension]: ["x"] };
      expect.soft(zoneCanMatch(only), `a zone carrying only ${dimension} is refused`).toBe(true);
    }
  });

  it("the admin service builds its refusal from the declaration, not from a copy of it", () => {
    // AC4 read literally: the fields named in `details.fields` must come from
    // ZONE_MATCH_DIMENSIONS. A hand-written list would go stale exactly when
    // the matcher gains a dimension, which is the moment nobody is looking.
    const service = readFileSync("src/services/shipping/shipping-admin.service.ts", "utf8");
    expect(service).toContain("ZONE_MATCH_DIMENSIONS.map(");
    for (const dimension of ZONE_MATCH_DIMENSIONS) {
      expect
        .soft(
          service.includes(`"${dimension}"`),
          `the admin service names "${dimension}" literally — build the refusal from the declaration`,
        )
        .toBe(false);
    }
  });

  it("the matcher file is tracked, so this sweep is reading what ships", () => {
    const tracked = execFileSync("git", ["ls-files", MATCHER], { encoding: "utf8" }).trim();
    expect(tracked, `${MATCHER} is not tracked by git`).toBe(MATCHER);
  });
});
