import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format, resolveConfig } from "prettier";
import { applyPlaceholderSecrets } from "../test/setup/hermetic-env.js";
import {
  catalogueProblems,
  renderCatalogue,
  renderExtensionPoints,
  renderRecipeSchema,
} from "./extension-points/render.js";

/**
 * Writes `docs/extension-points.md` from the slot catalogue and the manifests
 * (M72 T72.1), and `src/recipes/recipe.schema.json` from the recipe kinds they
 * contribute (M76 D76.9), and `docs/extension-points.json`, the catalogue for a
 * machine (M76 T76.7); with `--check`, fails when any is stale. It writes
 * nothing while a point has no contract test, and lists each one.
 *
 *     npm run gen:extension-points
 *     npm run gen:extension-points:check   # the gate's generators group
 */
const DOC = resolve(import.meta.dirname, "../docs/extension-points.md");
const SCHEMA = resolve(import.meta.dirname, "../src/recipes/recipe.schema.json");
const CATALOGUE = resolve(import.meta.dirname, "../docs/extension-points.json");
const REPO = resolve(import.meta.dirname, "..");

async function main(): Promise<void> {
  // The manifests import the route plugins, and through them the env schema's
  // consumers; nothing here signs or connects, as in the other generators.
  applyPlaceholderSecrets();
  const { MODULES } = await import("../src/modules/index.js");

  const problems = catalogueProblems(MODULES.units, (path) => {
    const file = resolve(REPO, path);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  });
  if (problems.length > 0) {
    console.error("The catalogue of extension points is not written:");
    for (const problem of problems) console.error(`  ${problem}`);
    console.error(
      "  A point is held to its contract by a test that names it (`contractTest`), so the core " +
        "cannot stop calling it in silence.",
    );
    process.exit(1);
  }

  const pages: Array<[string, string, string]> = [
    [DOC, "docs/extension-points.md", renderExtensionPoints(MODULES.units)],
    [SCHEMA, "src/recipes/recipe.schema.json", renderRecipeSchema(MODULES.units)],
    [CATALOGUE, "docs/extension-points.json", renderCatalogue(MODULES.units)],
  ];
  const stale: string[] = [];
  for (const [file, name, rendered] of pages) {
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    const next = await format(rendered, { ...(await resolveConfig(file)), filepath: file });
    if (next === current) continue;
    stale.push(name);
    if (!process.argv.includes("--check")) writeFileSync(file, next);
  }

  if (process.argv.includes("--check")) {
    if (stale.length > 0) {
      for (const name of stale) {
        console.error(`${name} is out of date — run \`npm run gen:extension-points\`.`);
      }
      console.error("  A manifest's `contributes`, the slot catalogue or a recipe kind changed.");
      process.exit(1);
    }
    console.log("The extension points page, its catalogue and the recipe schema are up to date.");
    process.exit(0);
  }
  console.log(
    stale.length > 0 ? `Wrote ${stale.join(", ")}.` : "Nothing changed: all three are up to date.",
  );
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
