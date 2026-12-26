import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { defineModule } from "../../src/modules/define.js";
import { KERNEL, MODULES } from "../../src/modules/index.js";
import type { CompositionUnit } from "../../src/modules/types.js";
import { currentComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { firstPartyRecipes } from "../../src/recipes/first-party.js";
import { buildRecipeRegistry } from "../../src/recipes/registry.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";

// The recipe kinds are the units' (M76 D76.9). This file composes nothing for
// the process: the first-party recipes are read where nothing is, as a
// command's parsing reads them, and a registry built here is handed the kinds.
const VOCABULARY = recipeVocabulary(firstPartyComposition());
const registryOf = (units: readonly CompositionUnit[]) => buildRecipeRegistry(units, VOCABULARY);

/**
 * The first-party recipe registry (M71 T71.9): what the manifests ship, and
 * the mistakes it refuses before any step runs.
 */

const REPO = join(import.meta.dirname, "../..");

/** Every `*.recipe.json` under `src/`. */
function recipeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : recipeFiles(path);
    return entry.name.endsWith(".recipe.json") ? [relative(REPO, path)] : [];
  });
}

const recipe = (id: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  id,
  version: "1.0.0",
  title: id,
  description: `The ${id} test recipe.`,
  steps: [{ key: "title", kind: "setting", data: { key: "site_title", value: id } }],
  ...extra,
});

const unit = (id: string, recipes: object[], dependsOn: string[] = []): CompositionUnit =>
  defineModule({
    id,
    label: id,
    description: `The ${id} module.`,
    dependsOn,
    contributes: { recipes },
  });

describe("the first-party recipes (M71 T71.9)", () => {
  it("are the six, each shipped by the unit it belongs to, read where nothing is composed", () => {
    expect(currentComposition()).toBeUndefined();
    expect([...firstPartyRecipes()].map(([id, { owner }]) => [id, owner]).sort()).toEqual([
      ["corporate-site", "content"],
      ["demo-users", "kernel"],
      ["divisions-ir", "kernel"],
      ["divisions-ir-tehran-neighbourhoods", "kernel"],
      ["shop", "commerce"],
      ["showcase", "content"],
    ]);
  });

  it("include every recipe file under src/: a file no manifest ships is one nothing can apply", () => {
    const files = recipeFiles(join(REPO, "src"));
    expect(files.length).toBe(firstPartyRecipes().size);
    for (const file of files) {
      const onDisk = JSON.parse(readFileSync(join(REPO, file), "utf8")) as { id: string };
      expect(firstPartyRecipes().get(onDisk.id)?.recipe, file).toEqual(onDisk);
    }
  });

  it("are read from every unit, enabled or not: a disabled module's recipe plans as blocked", () => {
    expect(registryOf(MODULES.units).size).toBe(firstPartyRecipes().size);
  });
});

describe("buildRecipeRegistry refuses (M71 T71.9)", () => {
  it("a recipe the schema refuses, naming the recipe and the problem", () => {
    const broken = recipe("broken", { steps: [{ key: "x", kind: "teleport", data: {} }] });
    expect(() => registryOf([KERNEL, unit("content", [broken])])).toThrow(
      /^The recipe "broken" of "content" is not valid:\n {2}✖ step "x" \/steps\/0\/kind is "teleport", which no unit this instance knows contributes; it knows /,
    );
  });

  it("an id shipped twice", () => {
    const one = recipe("site", { requires: { modules: ["content"] } });
    const two = recipe("site", { requires: { modules: ["commerce"] } });
    expect(() =>
      registryOf([KERNEL, unit("content", [one]), unit("commerce", [two], ["content"])]),
    ).toThrow('The recipe "site" is shipped twice: by "content" and by "commerce".');
  });

  it("a module's recipe that does not require its module", () => {
    expect(() => registryOf([KERNEL, unit("content", [recipe("site")])])).toThrow(
      'The recipe "site" of "content" does not require "content", so disabling the module would not block it.',
    );
  });

  it("a required recipe nothing ships", () => {
    const shop = recipe("shop", { requires: { modules: ["commerce"], recipes: ["site"] } });
    expect(() => registryOf([KERNEL, unit("commerce", [shop])])).toThrow(
      'The recipe "shop" of "commerce" requires "site", which nothing ships.',
    );
  });

  it("nothing, for the kernel's own recipe, which requires no module", () => {
    expect(registryOf([KERNEL, unit("content", [])]).size).toBe(
      (KERNEL.contributes.recipes ?? []).length,
    );
  });
});

describe("a page's translations in the first-party recipes (#190)", () => {
  it("🔴 have a path of their own, which the sitemap warns about otherwise", () => {
    const sisters = [...firstPartyRecipes().values()].flatMap(({ recipe: { steps } }) =>
      steps.flatMap(({ kind, data }) => {
        const { type, slug, translationOf } = data as Record<string, string | undefined>;
        return kind === "entry" && translationOf ? [{ own: `${type}/${slug}`, translationOf }] : [];
      }),
    );
    expect(sisters.length).toBeGreaterThan(5);
    expect(sisters.filter(({ own, translationOf }) => own === translationOf)).toEqual([]);
  });
});
