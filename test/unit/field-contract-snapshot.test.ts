import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { allFieldTypes } from "../../src/services/fields/registry.js";
import { SURFACE_TYPES } from "../../src/services/fields/surfaces.js";

/**
 * The committed field-type contract (M35 T35.3c).
 *
 * A silent break made impossible. This document is compiled against by a panel
 * that lives in another repository and cannot be rebuilt with this one, so a
 * type disappearing, changing what it STORES, or quietly appearing on a new
 * surface has to be a line in a diff rather than a discovery in production.
 *
 * It snapshots the CONTRACT-relevant properties, not a payload — the risk the
 * task records is an over-broad snapshot that fails on every harmless change
 * and gets deleted a week later. `label` is deliberately absent: it is copy,
 * it is translatable, and a reworded label is not a contract break.
 */

const SNAPSHOT_PATH = fileURLToPath(
  new URL("../fixtures/field-type-contract.json", import.meta.url),
);
const SNAPSHOT = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as Record<
  string,
  Record<string, unknown>
>;

/** The same projection the snapshot was generated from. */
function contractOf(key: string): Record<string, unknown> | undefined {
  const type = allFieldTypes().find((t) => t.key === key);
  if (!type) return undefined;
  return {
    kind: type.kind,
    strictness: type.strictness,
    onEmpty: type.onEmpty,
    valueSchema: type.valueSchema,
    controls: type.controls ?? [],
    needs: type.needs ?? [],
    capabilities: type.capabilities ?? {},
    surfaces: Object.entries(SURFACE_TYPES)
      .filter(([, keys]) => keys.includes(key))
      .map(([surface]) => surface)
      .sort(),
  };
}

describe("the field-type contract does not move without saying so", () => {
  it("still has every type it promised, and no unrecorded one (AC3)", () => {
    const promised = Object.keys(SNAPSHOT).sort();
    const present = allFieldTypes()
      .map((t) => t.key)
      .sort();
    // Named both ways: a removal fails saying WHICH type went, and an addition
    // fails saying which arrived unrecorded — because a new type on an existing
    // surface widens what that surface accepts.
    expect(present).toEqual(promised);
  });

  it("still stores what it promised to store, per type", () => {
    const changed: string[] = [];
    for (const [key, promised] of Object.entries(SNAPSHOT)) {
      const actual = contractOf(key);
      if (JSON.stringify(actual) !== JSON.stringify(promised)) {
        changed.push(`${key}: promised ${JSON.stringify(promised)}, now ${JSON.stringify(actual)}`);
      }
    }
    // If this fails for a change you MEANT, regenerate the fixture in the same
    // commit — that is the diff a reviewer needs to see, and the whole point.
    expect(changed).toEqual([]);
  });

  it("snapshots the contract, not the copy", () => {
    // `label` is copy, it is translatable, and a reworded one is not a break.
    // An over-broad snapshot fails on every harmless change and gets deleted.
    for (const promised of Object.values(SNAPSHOT)) {
      expect(promised).not.toHaveProperty("label");
    }
  });
});
