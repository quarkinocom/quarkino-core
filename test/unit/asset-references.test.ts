import { describe, expect, it } from "vitest";
import {
  ASSET_PROVENANCE_RELATIONS,
  ASSET_REFERENCE_RELATIONS,
  unreferencedWhereForTests,
} from "../../src/services/media/orphans.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * What counts as "something is using this asset" (M56 T56.4, #212).
 *
 * The orphan report's whole difficulty is that `Attachment` is ONE of six
 * inbound references to `Asset`, and a report built on the attachment join
 * alone would call every menu icon in the instance dead weight. So the list the
 * query uses is checked against `schema.prisma` here, rather than trusted:
 * a model that grows a reference to `Asset` next year must be considered, or
 * the report starts calling its rows orphans.
 *
 * The corpus is the schema and not the Prisma client, because a relation exists
 * in the schema before it exists anywhere else, and this is the file whose
 * change should trip the guard.
 *
 * ## Two lists, since M60, and the difference is not bookkeeping
 *
 * The guard's original premise was that every back-relation on `Asset` is
 * something USING it. That was true of all six. `UploadGrant` is the first that
 * records **provenance** — how the asset came to exist — and an asset whose
 * only inbound link is its own grant is an orphan, so listing it as a reference
 * would have made the report blind to every directly-uploaded asset while
 * leaving this file green.
 *
 * So a declared relation must be in one list or the other, and the question a
 * later reader answers is `is this a usage, or a record of origin?` rather than
 * `is this on the list?`. Only the usage list reaches `unreferencedWhere`.
 */

const SCHEMA = SCHEMA_DIR;

function blockOf(model: string): string {
  const source = readSchemaSources(SCHEMA);
  const match = source.match(new RegExp(`^model ${model} \\{[\\s\\S]*?^\\}`, "m"));
  if (!match) throw new Error(`no model ${model} in the schema`);
  return match[0];
}

describe("references to Asset", () => {
  /** Every back-relation Asset declares: `name  Model[]`. */
  function declaredOnAsset(): string[] {
    return [...blockOf("Asset").matchAll(/^\s{2}(\w+)\s+(\w+)\[\]/gm)]
      .map((match) => match[1]!)
      .sort();
  }

  it("considers every relation the schema declares on Asset (T56.4 AC3)", () => {
    const declared = declaredOnAsset();

    // Non-vacuity first: a regex that matched nothing would produce an empty
    // corpus, and the subtraction below would pass having measured nothing.
    expect(
      declared.length,
      "the schema parse found no relations on Asset — the pattern is wrong",
    ).toBeGreaterThan(0);

    const unconsidered = declared
      .filter((relation) => !(ASSET_REFERENCE_RELATIONS as readonly string[]).includes(relation))
      .filter((relation) => !(relation in ASSET_PROVENANCE_RELATIONS));
    expect(
      unconsidered,
      "the schema declares these relations to Asset and neither list considers them:\n  " +
        unconsidered.join("\n  ") +
        "\nAnswer the question the two lists ask — is this a USAGE (something is using the " +
        "asset, so it is not an orphan) or PROVENANCE (a record of how it came to exist, which " +
        "says nothing about use)? Usages go in ASSET_REFERENCE_RELATIONS and reach the query; " +
        "provenance goes in ASSET_PROVENANCE_RELATIONS with its reason and must NOT.\n" +
        "(src/services/media/orphans.ts — M56 T56.4, M60 T60.2)",
    ).toEqual([]);
  });

  it("a provenance relation is NOT in the query — listing one would blind the report", () => {
    // The dangerous direction, and it is the reason the second list exists
    // rather than being an exclusion. A provenance relation in
    // `unreferencedWhere` means every asset carrying one is never reported,
    // and the guard above would still be green.
    const where = unreferencedWhereForTests(new Date()) as Record<string, unknown>;
    for (const relation of Object.keys(ASSET_PROVENANCE_RELATIONS)) {
      expect(
        where[relation],
        `"${relation}" records provenance, not usage. In the query it makes every asset that ` +
          "has one permanently unreportable.",
      ).toBeUndefined();
    }
  });

  it("every provenance entry names a relation the schema still has, with a reason", () => {
    const declared = new Set(declaredOnAsset());
    for (const [relation, reason] of Object.entries(ASSET_PROVENANCE_RELATIONS)) {
      expect(
        declared,
        `ASSET_PROVENANCE_RELATIONS names "${relation}", which the schema no ` +
          "longer declares. Remove it — a list of excuses for relations that are gone is how the " +
          "second list becomes the first list's junk drawer.",
      ).toContain(relation);
      // A one-word list rots; a list where each line argues for itself does not.
      expect(reason.trim().length, `"${relation}" is excused with no reason`).toBeGreaterThan(40);
    }
  });

  it("names no relation the schema does not have", () => {
    const declared = new Set(declaredOnAsset());
    const stale = ASSET_REFERENCE_RELATIONS.filter((relation) => !declared.has(relation));
    expect(stale, `stale entries in ASSET_REFERENCE_RELATIONS:\n  ${stale.join("\n  ")}`).toEqual(
      [],
    );
  });

  it("agrees with the other side of every relation, counted independently", () => {
    // The corpus assertion, from the opposite direction. Prisma requires both
    // sides of a relation to be declared, so counting the fields TYPED `Asset`
    // across every other model must reach the same number — and it catches a
    // parse of Asset's own block that silently matched too few.
    const source = readSchemaSources(SCHEMA);
    const pointingAtAsset = [...source.matchAll(/^\s{2}\w+\s+Asset\??\s+@relation/gm)].length;
    expect(pointingAtAsset).toBe(
      ASSET_REFERENCE_RELATIONS.length + Object.keys(ASSET_PROVENANCE_RELATIONS).length,
    );
  });
  it("puts every declared reference into the query, not just into the list (T56.4)", () => {
    // The list being complete and the QUERY reading it are two things. A
    // relation named in `ASSET_REFERENCE_RELATIONS` and absent from the `where`
    // would be caught by neither the schema guard above — which only sees the
    // list — nor by a behavioural case for a reference kind nobody wrote a
    // fixture for.
    const where = unreferencedWhereForTests(new Date()) as Record<string, unknown>;

    for (const relation of ASSET_REFERENCE_RELATIONS) {
      expect(
        where[relation],
        `"${relation}" is declared but the query does not exclude it`,
      ).toEqual({ none: {} });
    }
    expect(where).toHaveProperty("createdAt");
  });
});
