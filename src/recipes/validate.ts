import type { ErrorObject } from "ajv/dist/2020.js";
import { NEVER_A_KIND } from "./define.js";
import { inputDefaults, inputValueProblem, resolveRecipe } from "./inputs.js";
import type { Recipe } from "./types.js";
import { recipeVocabulary, type RecipeVocabulary } from "./vocabulary.js";

/**
 * `validateRecipe`: whether a recipe is one this instance can plan, and if
 * not, every reason why, each at its path (M71 T71.7, D71.3).
 *
 * A recipe will come from an operator's file, and later from an AI or an
 * upload, so it is treated as untrusted input from the first byte:
 *
 * 1. **Before parsing**: a size limit, and a nesting limit counted by a scan
 *    that never builds the tree, so a hostile file costs a linear pass and
 *    nothing more.
 * 2. **The version**, first and alone: a recipe written for a later schema
 *    gets one sentence saying which this instance supports, not a page of
 *    errors about fields it has never heard of.
 * 3. **The schema**: the kernel's envelope with every kind the units this
 *    process knows contribute (M76 D76.9), composed and compiled before any
 *    recipe is read. A step names one of them unless it is `optional`, and its
 *    data is that kind's.
 * 4. **What a schema cannot say**: step keys unique within the recipe; an
 *    override only of a recipe this one requires; a demonstration kind (`user`,
 *    `ugcPost`) only in a `demo` recipe; an enum input's default among its
 *    values; and every `{{…}}` exactly `{{inputs.<declared name>}}`, with no
 *    expression.
 *
 * Nothing here reads the database or the filesystem: a recipe is safe to
 * validate, and T71.8 plans it before writing anything.
 */

/** The envelope's version this instance reads. A kind comes with its unit, and moves it not (D76.9). */
export const RECIPE_SCHEMA_VERSION = 1;
/** 🔒 Larger than any first-party recipe by two orders of magnitude, and small enough to refuse unread. */
export const MAX_RECIPE_BYTES = 1024 * 1024;
/** 🔒 The deepest nesting a recipe needs is six; the limit leaves room without inviting a stack. */
export const MAX_RECIPE_DEPTH = 32;

export interface RecipeProblem {
  /** Where, as a JSON pointer into the recipe (`/steps/3/data/title`), or `""` for the whole of it. */
  path: string;
  /** The step's key, when the problem is inside a step. */
  step?: string;
  message: string;
}

export type RecipeValidation =
  { ok: true; recipe: Recipe } | { ok: false; problems: RecipeProblem[] };

/** The one placeholder a string may carry: `{{inputs.name}}`, nothing else inside the braces. */
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const INPUT_REFERENCE = /^inputs\.([a-z][a-zA-Z0-9]*)$/;

/**
 * The deepest nesting of `[` and `{` in `text`, outside strings, stopping as
 * soon as it passes `limit`. Linear, and allocates nothing per level.
 */
export function nestingDepth(text: string, limit = Number.POSITIVE_INFINITY): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charCodeAt(i);
    if (inString) {
      if (char === 0x5c /* \ */) i += 1;
      else if (char === 0x22 /* " */) inString = false;
      continue;
    }
    if (char === 0x22) inString = true;
    else if (char === 0x7b /* { */ || char === 0x5b /* [ */) {
      depth += 1;
      if (depth > deepest) deepest = depth;
      if (deepest > limit) return deepest;
    } else if (char === 0x7d /* } */ || char === 0x5d /* ] */) depth -= 1;
  }
  return deepest;
}

function stepKeyAt(recipe: unknown, path: string): string | undefined {
  const match = /^\/steps\/(\d+)(?:\/|$)/.exec(path);
  if (!match) return undefined;
  const steps = (recipe as { steps?: unknown[] } | null)?.steps;
  const key = (steps?.[Number(match[1])] as { key?: unknown } | undefined)?.key;
  return typeof key === "string" ? key : undefined;
}

/**
 * AJV's errors, as a reader needs them. An `if`/`then` pair reports its
 * failure twice, once as the wrapper and once as what actually failed; the
 * wrapper says nothing the inner error does not, so it goes.
 */
function schemaProblems(recipe: unknown, errors: readonly ErrorObject[]): RecipeProblem[] {
  const seen = new Set<string>();
  const problems: RecipeProblem[] = [];
  // A value that fits none of an `anyOf`'s branches is reported once, by what
  // the field is, not once per branch it failed.
  const eitherAt = new Set(
    errors.filter((error) => error.keyword === "anyOf").map((error) => error.instancePath),
  );
  for (const error of errors) {
    if (error.keyword === "if") continue;
    if (eitherAt.has(error.instancePath) && error.keyword !== "anyOf") continue;
    let message = error.message ?? "is invalid";
    if (error.keyword === "anyOf") {
      const described = (error.parentSchema as { description?: string } | undefined)?.description;
      message = described
        ? `must be ${described[0]!.toLowerCase()}${described.slice(1).replace(/\.$/, "")}`
        : message;
    }
    if (error.keyword === "additionalProperties" || error.keyword === "unevaluatedProperties") {
      const name =
        (error.params as { additionalProperty?: string; unevaluatedProperty?: string })
          .additionalProperty ??
        (error.params as { unevaluatedProperty?: string }).unevaluatedProperty;
      message = `has "${name}", which is not a field here`;
    } else if (error.keyword === "enum") {
      const value = error.data;
      const allowed = (error.params as { allowedValues: unknown[] }).allowedValues
        .map((one) => JSON.stringify(one))
        .join(", ");
      message = !(/\/steps\/\d+\/kind$/.test(error.instancePath) && typeof value === "string")
        ? `must be one of ${allowed}`
        : NEVER_A_KIND.has(value.toLowerCase())
          ? neverAKind(value)
          : `is "${value}", which no unit this instance knows contributes; it knows ${allowed}`;
    } else if (error.keyword === "const" && error.instancePath === "/schemaVersion") {
      continue; // Answered before the schema runs.
    } else if (error.keyword === "const") {
      // A value a kind takes one of says why in its description, and the
      // refusal says it: a spelling a kind retired names what replaced it.
      const described = (error.parentSchema as { description?: string } | undefined)?.description;
      if (described) {
        message = `is ${JSON.stringify(error.data)}: ${described[0]!.toLowerCase()}${described.slice(1).replace(/\.$/, "")}`;
      }
    }
    const path = error.instancePath;
    const step = stepKeyAt(recipe, path);
    const id = `${path}\u0000${message}`;
    if (seen.has(id)) continue;
    seen.add(id);
    problems.push({ path, ...(step ? { step } : {}), message });
  }
  return problems;
}

const neverAKind = (kind: string) =>
  `is "${kind}": a recipe is data, and cannot run code, SQL or a request`;

/** Every string in `value`, with its JSON pointer. */
function* strings(value: unknown, path: string): Generator<[string, string]> {
  if (typeof value === "string") yield [path, value];
  else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* strings(item, `${path}/${index}`);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      yield* strings(item, `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    }
  }
}

/** The rules that relate one part of a recipe to another, which a schema cannot state. */
function crossProblems(recipe: Recipe, vocabulary: RecipeVocabulary): RecipeProblem[] {
  const problems: RecipeProblem[] = [];
  const declared = new Set(Object.keys(recipe.inputs ?? {}));
  const required = new Set(recipe.requires?.recipes ?? []);

  for (const [name, input] of Object.entries(recipe.inputs ?? {})) {
    const wrong = inputValueProblem(input, input.default);
    if (wrong) problems.push({ path: `/inputs/${name}/default`, message: wrong });
  }

  const firstAt = new Map<string, number>();
  for (const [index, step] of recipe.steps.entries()) {
    const at = `/steps/${index}`;
    const earlier = firstAt.get(step.key);
    if (earlier !== undefined) {
      problems.push({
        path: `${at}/key`,
        step: step.key,
        message: `is the key of step ${earlier} too; a step key is unique within its recipe`,
      });
    } else firstAt.set(step.key, index);

    if (step.overrides !== undefined) {
      const [target] = step.overrides.split("#");
      if (target === recipe.id) {
        problems.push({
          path: `${at}/overrides`,
          step: step.key,
          message: "names this recipe; a recipe changes its own steps by editing them",
        });
      } else if (!required.has(target!)) {
        problems.push({
          path: `${at}/overrides`,
          step: step.key,
          message: `names "${target}", which this recipe does not require; add it to requires.recipes`,
        });
      }
    }

    // An optional step of a kind nobody here contributes passes the schema,
    // and is skipped; one of a kind nobody ever will is refused all the same.
    if (NEVER_A_KIND.has(step.kind.toLowerCase())) {
      problems.push({ path: `${at}/kind`, step: step.key, message: neverAKind(step.kind) });
    }
    const demoOnly = vocabulary.kinds.get(step.kind)?.entry.demoOnly;
    if (demoOnly !== undefined && recipe.demo !== true) {
      problems.push({
        path: `${at}/kind`,
        step: step.key,
        message: `${demoOnly}, which only a recipe marked "demo": true may do`,
      });
    }

    if (step.when !== undefined) {
      const input = recipe.inputs?.[step.when.input];
      if (!input) {
        problems.push({
          path: `${at}/when/input`,
          step: step.key,
          message: `names the input "${step.when.input}", which the recipe does not declare`,
        });
      } else {
        const wrong = inputValueProblem(input, step.when.equals);
        if (wrong) {
          problems.push({
            path: `${at}/when/equals`,
            step: step.key,
            message: `can never match: the input "${step.when.input}" ${wrong}`,
          });
        }
      }
    }

    for (const [path, text] of strings(step, at)) {
      for (const match of text.matchAll(PLACEHOLDER)) {
        const inside = match[1]!;
        const reference = INPUT_REFERENCE.exec(inside);
        if (!reference) {
          problems.push({
            path,
            step: step.key,
            message:
              `has "{{${inside}}}"; the only placeholder is {{inputs.<name>}}, with no ` +
              "spaces, expressions or filters",
          });
        } else if (!declared.has(reference[1]!)) {
          problems.push({
            path,
            step: step.key,
            message: `uses the input "${reference[1]}", which the recipe does not declare`,
          });
        }
      }
    }
  }
  return problems;
}

/**
 * Validate a parsed recipe against `vocabulary`: by default, the kinds the
 * units the composition here knows contribute.
 */
export function validateRecipe(
  recipe: unknown,
  vocabulary: RecipeVocabulary = recipeVocabulary(),
): RecipeValidation {
  const version = (recipe as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (
    recipe !== null &&
    typeof recipe === "object" &&
    !Array.isArray(recipe) &&
    version !== RECIPE_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      problems: [
        {
          path: "/schemaVersion",
          message:
            version === undefined
              ? `is missing; this instance supports recipe schema ${RECIPE_SCHEMA_VERSION}`
              : `is ${JSON.stringify(version)}; this instance supports recipe schema ${RECIPE_SCHEMA_VERSION}`,
        },
      ],
    };
  }
  const { check } = vocabulary;
  if (!check(recipe)) {
    return { ok: false, problems: schemaProblems(recipe, check.errors ?? []) };
  }
  const problems = crossProblems(recipe, vocabulary);
  if (problems.length > 0) return { ok: false, problems };
  // Once more with every input at its default: a placeholder the schema let
  // stand for a value must resolve to one that fits (an integer input where a
  // percent is wanted, not a country).
  const resolved = resolveRecipe(recipe, inputDefaults(recipe));
  if (!check(resolved)) {
    return {
      ok: false,
      problems: schemaProblems(resolved, check.errors ?? []).map((problem) => ({
        ...problem,
        message: `${problem.message} (with every input at its default)`,
      })),
    };
  }
  return { ok: true, recipe };
}

/** Validate a recipe as it arrives, as text: the limits first, then the parse, then the rest. */
export function validateRecipeText(text: string, vocabulary?: RecipeVocabulary): RecipeValidation {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_RECIPE_BYTES) {
    return {
      ok: false,
      problems: [
        {
          path: "",
          message: `is ${bytes} bytes; a recipe is at most ${MAX_RECIPE_BYTES}, and this one was not read`,
        },
      ],
    };
  }
  if (nestingDepth(text, MAX_RECIPE_DEPTH) > MAX_RECIPE_DEPTH) {
    return {
      ok: false,
      problems: [
        { path: "", message: `nests deeper than ${MAX_RECIPE_DEPTH} levels, and was not read` },
      ],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      problems: [
        {
          path: "",
          message: `is not JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return validateRecipe(parsed, vocabulary);
}

/** One line per problem, as a command prints them. */
export function describeProblems(problems: readonly RecipeProblem[]): string[] {
  return problems.map(
    ({ path, step, message }) =>
      `  ✖ ${step ? `step "${step}" ` : ""}${path === "" ? "the recipe" : path} ${message}`,
  );
}
