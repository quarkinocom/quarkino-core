import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cruiseGraph, runtimeCycles } from "../../scripts/deps/measure.js";
import {
  COMPOSITION_ROOTS,
  LAYERS,
  MIXED_FOLDERS,
  MODULE_DOMAINS,
  MODULE_IDS,
} from "../../scripts/deps/owners.js";

/**
 * dependency-cruiser on a real tree (M76 T76.1): the graph `deps:check` reads,
 * built by the tool with the repository's own `.dependency-cruiser.cjs`, over
 * a fixture of four files. `a` and `b` import each other, `b` only for a type;
 * `c` and `d` import each other's values.
 */

const REPO = join(import.meta.dirname, "../..");
const FIXTURE = "test/fixtures/deps/src";
const file = (name: string) => `${FIXTURE}/${name}.ts`;

describe("the graph dependency-cruiser builds", () => {
  it("resolves a `.js` specifier to its `.ts` file, and marks an `import type` type-only (AC3)", async () => {
    const graph = await cruiseGraph(REPO, [FIXTURE]);
    expect([...graph.keys()].sort()).toEqual(["a", "b", "c", "d"].map(file));
    expect(graph.get(file("a"))).toEqual([{ to: file("b"), typeOnly: false }]);
    expect(graph.get(file("b"))).toEqual([{ to: file("a"), typeOnly: true }]);
  });

  it("finds the value cycle and not the one an `import type` closes (AC3)", async () => {
    expect(runtimeCycles(await cruiseGraph(REPO, [FIXTURE]))).toEqual([[file("c"), file("d")]]);
  });
});

describe("the ownership declaration names only what exists", () => {
  // A folder renamed away would leave its entry owning nothing, and every file
  // it held would fall to the kernel without a word: so each entry must name
  // a folder that is there.
  it("every module domain is a folder in at least one layer", () => {
    for (const id of MODULE_IDS) {
      expect(MODULE_DOMAINS[id].length, id).toBeGreaterThan(0);
      const missing = MODULE_DOMAINS[id].filter(
        (domain) => !LAYERS.some((layer) => existsSync(join(REPO, "src", layer, domain))),
      );
      expect(missing, `${id} owns folders that do not exist`).toEqual([]);
    }
  });

  it("every mixed folder holds files, every module has its manifest, and each root exists", () => {
    for (const folder of MIXED_FOLDERS) {
      expect(
        readdirSync(join(REPO, folder)).some((name) => name.endsWith(".ts")),
        folder,
      ).toBe(true);
    }
    for (const id of MODULE_IDS)
      expect(existsSync(join(REPO, `src/modules/${id}/module.ts`))).toBe(true);
    for (const root of COMPOSITION_ROOTS) expect(existsSync(join(REPO, root)), root).toBe(true);
  });

  it("no folder is owned twice", () => {
    const all = MODULE_IDS.flatMap((id) => MODULE_DOMAINS[id]);
    expect(all.filter((domain, index) => all.indexOf(domain) !== index)).toEqual([]);
  });
});
