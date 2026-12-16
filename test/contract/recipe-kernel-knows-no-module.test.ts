import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { modelsDeclaredBy } from "../../src/data/models/known.js";
import { FIRST_PARTY_UNITS, firstPartyComposition } from "../../src/modules/first-party-units.js";
import type { RecipeSchemaDef, StepKind } from "../../src/recipes/define.js";
import envelope from "../../src/recipes/envelope.schema.json" with { type: "json" };
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";

/**
 * The recipe engine knows no module (M76 T76.2, D76.9): what a module's rows
 * are, what its kinds are called and how its rows are found lives with the
 * module, and the kernel's recipe code reaches it only through the slots.
 *
 * The dependency ratchet counts imports; it cannot see `refs.ts` read
 * content's tables through the kernel's Prisma client, or a kind's name
 * written as a string (D76.4's lesson). So `src/recipes/**` is read here for
 * what an import does not show: a Prisma delegate of a model a module
 * declares, and a string equal to a kind a module contributes or a model a
 * module declares. Every file is held to it: the list of files still holding a
 * module's kinds, which shrank commit by commit while they moved, is gone
 * with the last of them.
 */

const RECIPES = join(process.cwd(), "src/recipes");
const COMPOSITION = firstPartyComposition();

const kernelKinds = new Set(
  COMPOSITION.slot<StepKind>("recipeStepKinds")
    .owned.filter((owned) => owned.owner === "kernel")
    .map((owned) => owned.entry.kind),
);
const MODULE_KINDS = new Set(
  [...recipeVocabulary(COMPOSITION).kinds.keys()].filter((kind) => !kernelKinds.has(kind)),
);
const MODULE_MODELS = new Set(
  modelsDeclaredBy(FIRST_PARTY_UNITS).map(({ declaration }) => declaration.model),
);
const MODULE_DELEGATES = new Set(
  [...MODULE_MODELS].map((model) => model[0]!.toLowerCase() + model.slice(1)),
);
const MODULE_DEFS = new Set(
  COMPOSITION.slot<RecipeSchemaDef>("recipeSchemaDefs")
    .owned.filter((owned) => owned.owner !== "kernel")
    .map((owned) => owned.entry.name),
);

/** What a file of `src/recipes/` says about a module, as `<what>` strings. */
function findings(file: string): string[] {
  const text = readFileSync(join(RECIPES, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (MODULE_KINDS.has(node.text)) found.push(`the kind "${node.text}"`);
      if (MODULE_MODELS.has(node.text)) found.push(`the model "${node.text}"`);
      for (const def of MODULE_DEFS) {
        if (node.text === def || node.text.endsWith(`/$defs/${def}`)) {
          found.push(`the definition "${def}"`);
        }
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "prisma" || node.expression.text === "tx") &&
      MODULE_DELEGATES.has(node.name.text)
    ) {
      found.push(`${node.expression.text}.${node.name.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Every TypeScript file under `src/recipes/`, relative to it. */
const FILES = readdirSync(RECIPES, { recursive: true, encoding: "utf8" })
  .filter((entry) => entry.endsWith(".ts"))
  .sort();

describe("the kernel's recipe code knows no module (M76 D76.9)", () => {
  it("reads what it scans: the engine, and the vocabulary a module's rows are named in", () => {
    // Reach: the corpus the scan compares with is not empty, and holds a name of each sort.
    expect(FILES).toEqual(expect.arrayContaining(["engine.ts", "validate.ts", "vocabulary.ts"]));
    expect(MODULE_KINDS.has("product")).toBe(true);
    expect(MODULE_MODELS.has("Entry")).toBe(true);
    expect(MODULE_DELEGATES.has("menuItem")).toBe(true);
  });

  it.each(FILES)(
    "%s names no module's kind, model or definition, and reads no module's table",
    (file) => {
      expect(findings(file)).toEqual([]);
    },
  );

  it("keeps in the envelope only the kernel's definitions", () => {
    const own = Object.keys(envelope.$defs).filter((name) => name !== "input" && name !== "step");
    expect(own.sort()).toEqual(
      [
        "amountMinor",
        "country",
        "currency",
        "key",
        "locale",
        "object",
        "percent",
        "placeholder",
        "recipeId",
        "slug",
        "text",
      ].sort(),
    );
  });
});
