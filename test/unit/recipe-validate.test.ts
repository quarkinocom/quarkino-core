import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { inputDefaults, resolveRecipe } from "../../src/recipes/inputs.js";
import type { Recipe } from "../../src/recipes/types.js";
import {
  MAX_RECIPE_BYTES,
  MAX_RECIPE_DEPTH,
  describeProblems,
  nestingDepth,
  validateRecipe,
  validateRecipeText,
  type RecipeProblem,
} from "../../src/recipes/validate.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";

/**
 * `validateRecipe` (M71 T71.7): table-driven over one valid recipe and the
 * ways a recipe goes wrong. Every invalid case is the valid fixture with one
 * thing changed, so a case fails for its own reason and no other.
 *
 * Against the first-party vocabulary, handed in: the kinds are the units'
 * (M76 D76.9), and this file composes no app.
 */

const VOCABULARY = recipeVocabulary(firstPartyComposition());
const KINDS = [...VOCABULARY.kinds.keys()];

const REPO = join(import.meta.dirname, "../..");
const FIXTURE = join(REPO, "test/fixtures/recipes/every-kind.recipe.json");
const base = (): Recipe => JSON.parse(readFileSync(FIXTURE, "utf8")) as Recipe;

/** Every `*.recipe.json` under `dir`. */
function recipeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated" && entry.name !== "node_modules")
        out.push(...recipeFiles(path));
    } else if (entry.name.endsWith(".recipe.json")) out.push(relative(REPO, path));
  }
  return out.sort();
}

function problemsOf(recipe: unknown): RecipeProblem[] {
  const result = validateRecipe(recipe, VOCABULARY);
  return result.ok ? [] : result.problems;
}

/** The fixture, changed by `edit`. */
function edited(edit: (recipe: Recipe & Record<string, unknown>) => void): Recipe {
  const recipe = base() as Recipe & Record<string, unknown>;
  edit(recipe);
  return recipe;
}

const stepNamed = (recipe: Recipe, key: string) => recipe.steps.find((step) => step.key === key)!;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a valid recipe (M71 T71.7)", () => {
  it("passes: every kind, every input type", () => {
    expect(problemsOf(base())).toEqual([]);
    // Reach: the fixture holds every kind, so a kind the schema gains is exercised here.
    expect([...new Set(base().steps.map((step) => step.kind))].sort()).toEqual([...KINDS].sort());
  });

  it("every first-party recipe in the tree validates (AC1)", () => {
    // T71.9 adds the four; any recipe anywhere under src/ is held to the schema.
    const files = recipeFiles(join(REPO, "src"));
    for (const file of files) {
      const result = validateRecipeText(readFileSync(join(REPO, file), "utf8"), VOCABULARY);
      expect(result.ok ? [] : describeProblems(result.problems), file).toEqual([]);
    }
    // Reach: the walk does find a recipe where there is one.
    expect(recipeFiles(join(REPO, "test/fixtures/recipes"))).toContain(
      "test/fixtures/recipes/every-kind.recipe.json",
    );
  });

  it("resolves a placeholder in text as text, and a whole one as its input's type", () => {
    const recipe = base();
    const resolved = resolveRecipe(recipe, inputDefaults(recipe));
    expect((stepNamed(resolved, "page-home").data as { title: string }).title).toBe(
      "Welcome to Example Site",
    );
    const tax = stepNamed(resolved, "tax-home").data as {
      rates: Array<{ name: string; percent: unknown }>;
    };
    expect(tax.rates[0]).toMatchObject({ name: "VAT 22%", percent: 22 });
    expect(
      (stepNamed(resolved, "zone-home").data as { countryCodes: string[] }).countryCodes,
    ).toEqual(["DE"]);
    // Nothing outside the steps is resolved, and the recipe itself is not changed.
    expect(
      (stepNamed(recipe, "tax-home").data as { rates: Array<{ percent: unknown }> }).rates[0]!
        .percent,
    ).toBe("{{inputs.vatRate}}");
  });
});

describe("refused (M71 T71.7)", () => {
  it.each(["sql", "code", "http", "SQL"])("a %s step, naming the step (AC2)", (kind) => {
    const problems = problemsOf(
      edited((recipe) => {
        (recipe.steps[0] as { kind: string }).kind = kind;
      }),
    );
    expect(problems).toContainEqual({
      path: "/steps/0/kind",
      step: "site-title",
      message: `is "${kind}": a recipe is data, and cannot run code, SQL or a request`,
    });
  });

  it("an unknown kind, naming the step, the kind and the kinds there are (AC2, D76.9)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (recipe.steps[2] as { kind: string }).kind = "webhook";
      }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ path: "/steps/2/kind", step: "reviews-on" });
    expect(problems[0]!.message).toBe(
      `is "webhook", which no unit this instance knows contributes; it knows ${KINDS.map((kind) => JSON.stringify(kind)).join(", ")}`,
    );
  });

  it("nothing for an optional step of a kind no unit knows, whose data is never read (D76.9)", () => {
    const recipe = edited((recipe) => {
      recipe.steps[2] = {
        key: "reviews-on",
        kind: "booking.service",
        optional: true,
        data: { any: [1] },
      };
    });
    expect(problemsOf(recipe)).toEqual([]);
    // Optional or not, a kind that runs code, SQL or a request never exists.
    const sql = edited((recipe) => {
      recipe.steps[2] = { key: "reviews-on", kind: "SQL", optional: true, data: {} };
    });
    expect(problemsOf(sql)).toEqual([
      {
        path: "/steps/2/kind",
        step: "reviews-on",
        message: 'is "SQL": a recipe is data, and cannot run code, SQL or a request',
      },
    ]);
  });

  it("a placeholder naming an input the recipe does not declare (AC3)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "page-home").data as { title: string }).title = "Hi {{inputs.nobody}}";
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/10/data/title",
        step: "page-home",
        message: 'uses the input "nobody", which the recipe does not declare',
      },
    ]);
  });

  it.each([
    ["an expression", "{{inputs.vatRate + 1}}"],
    ["a filter", "{{inputs.siteName | upper}}"],
    ["spaces", "{{ inputs.siteName }}"],
    ["no namespace", "{{siteName}}"],
  ])("a placeholder with %s (AC3)", (_, placeholder) => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "page-home").data as { title: string }).title = `x ${placeholder}`;
      }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toContain("the only placeholder is {{inputs.<name>}}");
  });

  it("a placeholder in a field that is not text and offers none (AC3)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "type-page").data as unknown as { isRoutable: string }).isRoutable =
          "{{inputs.published}}";
      }),
    );
    expect(problems).toEqual([
      { path: "/steps/6/data/isRoutable", step: "type-page", message: "must be boolean" },
    ]);
  });

  it("a placeholder whose input is the wrong type for its field, caught at the defaults (AC3)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        const tax = stepNamed(recipe, "tax-home").data as { rates: Array<{ percent: string }> };
        tax.rates[0]!.percent = "{{inputs.country}}";
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/18/data/rates/0/percent",
        step: "tax-home",
        message:
          "must be a percentage from 0 to 100, or an input (with every input at its default)",
      },
    ]);
  });

  it("🔒 a user step, or a post written as somebody, in a recipe that is not a demo (AC4)", () => {
    for (const demo of [false, undefined]) {
      const problems = problemsOf(
        edited((recipe) => {
          if (demo === undefined) delete recipe.demo;
          else recipe.demo = demo;
        }),
      );
      expect(problems).toEqual([
        {
          path: "/steps/19/kind",
          step: "demo-editor",
          message: 'creates a user, which only a recipe marked "demo": true may do',
        },
        {
          path: "/steps/22/kind",
          step: "review-home",
          message:
            'writes a review or a comment as somebody, which only a recipe marked "demo": true may do',
        },
      ]);
    }
  });

  it("a condition on an input the recipe does not declare (T71.9)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        stepNamed(recipe, "zone-home").when = { input: "freeShipping", equals: "eu" };
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/17/when/input",
        step: "zone-home",
        message: 'names the input "freeShipping", which the recipe does not declare',
      },
    ]);
  });

  it("a condition no value of its input can meet (T71.9)", () => {
    const cases: Array<[string, string | number | boolean]> = [
      ["region", "everywhere"],
      ["region", 1],
      ["vatRate", 101],
      ["published", "yes"],
    ];
    for (const [input, equals] of cases) {
      const problems = problemsOf(
        edited((recipe) => {
          stepNamed(recipe, "zone-home").when = { input, equals };
        }),
      );
      expect(problems, `${input} = ${JSON.stringify(equals)}`).toHaveLength(1);
      expect(problems[0]).toMatchObject({ path: "/steps/17/when/equals", step: "zone-home" });
      expect(problems[0]!.message).toMatch(new RegExp(`^can never match: the input "${input}" `));
    }
  });

  it("a condition that is an expression: the format has none (T71.9)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "zone-home") as unknown as Record<string, unknown>).when = {
          input: "region",
          equals: "eu",
          not: true,
        };
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/17/when",
        step: "zone-home",
        message: 'has "not", which is not a field here',
      },
    ]);
  });

  it("a spec key of a type a recipe does not write (T71.9)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        const data = stepNamed(recipe, "spec-sheet").data as {
          groups: Array<{ keys: Array<{ type: string }> }>;
        };
        data.groups[0]!.keys[0]!.type = "GROUP";
      }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      path: "/steps/21/data/groups/0/keys/0/type",
      step: "spec-sheet",
    });
  });

  it("🔒 a password on a user step: the field does not exist", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "demo-editor").data as { password?: string }).password =
          "hunter2hunter2";
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/19/data",
        step: "demo-editor",
        message: 'has "password", which is not a field here',
      },
    ]);
  });

  it("two steps with one key (AC5)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        recipe.steps[3]!.key = "site-title";
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/3/key",
        step: "site-title",
        message: "is the key of step 0 too; a step key is unique within its recipe",
      },
    ]);
  });

  it("an override of a recipe it does not require, or of itself (AC6)", () => {
    const notRequired = problemsOf(
      edited((recipe) => {
        stepNamed(recipe, "header-override").overrides = "shop#sample-products";
      }),
    );
    expect(notRequired).toEqual([
      {
        path: "/steps/20/overrides",
        step: "header-override",
        message: 'names "shop", which this recipe does not require; add it to requires.recipes',
      },
    ]);
    const itself = problemsOf(
      edited((recipe) => {
        stepNamed(recipe, "header-override").overrides = "every-kind#menu-header";
      }),
    );
    expect(itself[0]!.message).toBe(
      "names this recipe; a recipe changes its own steps by editing them",
    );
  });

  it("🔒 a recipe too large, before it is parsed (AC7)", () => {
    const parse = vi.spyOn(JSON, "parse");
    const padding = "x".repeat(5 * 1024 * 1024);
    const result = validateRecipeText(`{"description":"${padding}"}`);
    expect(result).toEqual({
      ok: false,
      problems: [
        {
          path: "",
          message: `is ${5 * 1024 * 1024 + 18} bytes; a recipe is at most ${MAX_RECIPE_BYTES}, and this one was not read`,
        },
      ],
    });
    expect(parse).not.toHaveBeenCalled();
  });

  it("🔒 a recipe nested too deep, before it is parsed (AC7)", () => {
    const parse = vi.spyOn(JSON, "parse");
    const deep = `${"[".repeat(MAX_RECIPE_DEPTH + 1)}${"]".repeat(MAX_RECIPE_DEPTH + 1)}`;
    expect(validateRecipeText(deep)).toEqual({
      ok: false,
      problems: [
        { path: "", message: `nests deeper than ${MAX_RECIPE_DEPTH} levels, and was not read` },
      ],
    });
    expect(parse).not.toHaveBeenCalled();
    // Brackets inside a string are text, not nesting.
    expect(nestingDepth(`{"a":"${"[".repeat(100)}\\"{"}`)).toBe(1);
    expect(nestingDepth(`${"[".repeat(MAX_RECIPE_DEPTH)}${"]".repeat(MAX_RECIPE_DEPTH)}`)).toBe(
      MAX_RECIPE_DEPTH,
    );
  });

  it("a schema version this instance does not read, in one sentence (AC8)", () => {
    expect(
      problemsOf(edited((recipe) => ((recipe as { schemaVersion: number }).schemaVersion = 2))),
    ).toEqual([
      { path: "/schemaVersion", message: "is 2; this instance supports recipe schema 1" },
    ]);
    expect(
      problemsOf(edited((recipe) => delete (recipe as Partial<Recipe>).schemaVersion)),
    ).toEqual([
      { path: "/schemaVersion", message: "is missing; this instance supports recipe schema 1" },
    ]);
  });

  it("text that is not JSON", () => {
    const result = validateRecipeText("{ not json");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems[0]!.message).toMatch(/^is not JSON: /);
  });

  it("a field no kind has, at its path", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "menu-header").data as { slug2?: string }).slug2 = "x";
        recipe.surprise = true;
      }),
    );
    expect(problems).toEqual([
      { path: "", message: 'has "surprise", which is not a field here' },
      {
        path: "/steps/12/data",
        step: "menu-header",
        message: 'has "slug2", which is not a field here',
      },
    ]);
  });

  it("the form pool, naming the kind that took its place (D76.9)", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "field-headline").data as { pool?: string }).pool = "form";
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/3/data/pool",
        step: "field-headline",
        message: 'is "form": a form\'s field is the formField kind, which takes no pool',
      },
    ]);
  });

  it("a field a form's field has and a content field does not", () => {
    const problems = problemsOf(
      edited((recipe) => {
        (stepNamed(recipe, "field-headline").data as { options?: unknown[] }).options = [];
      }),
    );
    expect(problems).toEqual([
      {
        path: "/steps/3/data",
        step: "field-headline",
        message: 'has "options", which is not a field here',
      },
    ]);
  });

  it.each([
    [
      "an enum default outside its values",
      "region",
      { default: "mars" },
      'must be one of "eu", "none"',
    ],
    [
      "an unknown currency",
      "currency",
      { default: "ABC" },
      '"ABC" is not a currency this runtime knows',
    ],
    [
      "an unknown locale",
      "locale",
      { default: "xx" },
      "must be a locale the platform knows (en, fa)",
    ],
    [
      "an unknown country",
      "country",
      { default: "QQ" },
      "must be an ISO 3166-1 alpha-2 country code",
    ],
    ["an integer default out of range", "vatRate", { default: 101 }, "must be at most 100"],
  ])("an input with %s", (_, name, change, message) => {
    const problems = problemsOf(
      edited((recipe) => {
        Object.assign(recipe.inputs![name]!, change);
      }),
    );
    expect(problems).toEqual([{ path: `/inputs/${name}/default`, message }]);
  });

  it("prints each problem with its step", () => {
    expect(
      describeProblems([
        { path: "/steps/0/kind", step: "a", message: "is wrong" },
        { path: "", message: "is too big" },
      ]),
    ).toEqual(['  ✖ step "a" /steps/0/kind is wrong', "  ✖ the recipe is too big"]);
  });
});
