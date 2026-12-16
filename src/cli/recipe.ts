import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  applyRecipe,
  planRecipe,
  RecipeFailedError,
  RecipeRefusedError,
  removeRecipe,
  type RecipeLoader,
} from "../recipes/engine.js";
import { runInComposition } from "../modules/composed.js";
import type { ModuleSelection } from "../modules/selection.js";
import {
  DEFAULT_REPAIR_ROUNDS,
  draftRecipe,
  providerAsk,
  RecipeDraftRefusedError,
  type DraftAsk,
  type DraftPlanner,
} from "../recipes/draft.js";
import { firstPartyRecipes, loadFirstPartyRecipe } from "../recipes/first-party.js";
import type { Recipe, RecipeInput } from "../recipes/types.js";
import { describeProblems, validateRecipeText } from "../recipes/validate.js";
import { applySummary, describeApply, describePlan, describeRemove } from "./describe.js";
import { instanceComposition } from "./instance-composition.js";
import { EXIT } from "./reporter.js";
import { parse, RECIPE_USAGE, UsageError, type Command } from "./command.js";

/**
 * `quarkino recipe list | plan | apply | remove | draft` (M71 T71.8's engine,
 * M74 T74.6; `draft`, #1270). A recipe is named by its id when the modules ship it, or by its
 * file; a recipe it requires is read from `<id>.recipe.json` beside that file,
 * then from the ones the modules ship.
 */

/** A file is named by its path; anything else is a recipe id. */
export const isRecipeFile = (target: string) => target.endsWith(".json") || /[\\/]/.test(target);

export async function readRecipeFile(file: string): Promise<Recipe> {
  const checked = validateRecipeText(await readFile(file, "utf8"));
  if (!checked.ok) {
    throw new RecipeRefusedError([
      `${file} is not a valid recipe:`,
      ...describeProblems(checked.problems),
    ]);
  }
  return checked.recipe;
}

/** Beside the recipe named, by id; then the first-party ones. */
function loaderBeside(file: string): RecipeLoader {
  return async (id) => {
    try {
      return await readRecipeFile(join(dirname(file), `${id}.recipe.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return loadFirstPartyRecipe(id);
      throw error;
    }
  };
}

export async function recipeNamed(
  target: string,
  cwd: string,
): Promise<{ recipe: Recipe; load: RecipeLoader }> {
  if (isRecipeFile(target)) {
    const file = resolve(cwd, target);
    return { recipe: await readRecipeFile(file), load: loaderBeside(file) };
  }
  const recipe = loadFirstPartyRecipe(target);
  if (!recipe) {
    throw new RecipeRefusedError([
      `no recipe "${target}": name a file, or one of ${[...firstPartyRecipes().keys()].join(", ")}`,
    ]);
  }
  return { recipe, load: loadFirstPartyRecipe };
}

/** `name=value`, typed as the recipe declares the input; anything else is refused by the engine. */
export function inputsFrom(pairs: readonly string[], recipe: Recipe): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at < 1) throw new UsageError(`--input ${pair}: expected name=value`);
    const name = pair.slice(0, at);
    const raw = pair.slice(at + 1);
    const type: RecipeInput["type"] | undefined = recipe.inputs?.[name]?.type;
    inputs[name] =
      type === "integer" && /^-?\d+$/.test(raw)
        ? Number(raw)
        : type === "boolean" && (raw === "true" || raw === "false")
          ? raw === "true"
          : raw;
  }
  return inputs;
}

/** A refused or failed recipe, said, as the exit code. */
export function recipeFailure(error: unknown, reporter: Parameters<Command>[1]["reporter"]) {
  if (error instanceof RecipeFailedError) {
    describeApply(error.report, reporter);
    reporter.error(`✖ ${error.recipeId}#${error.step}: ${error.reason}`);
    reporter.warn("The steps before it stay applied. Run it again to continue from this step.");
    return EXIT.failed;
  }
  if (error instanceof RecipeRefusedError) {
    for (const reason of error.reasons) {
      reporter.error(reason.startsWith("  ") ? reason : `✖ ${reason}`);
    }
    return EXIT.failed;
  }
  return null;
}

/** The engine's plan for a draft, with the modules given and the first-party recipes to require. */
export function planForDraft(modules: ModuleSelection): DraftPlanner {
  return async (recipe) => {
    try {
      return { plan: await planRecipe(recipe, { modules, load: loadFirstPartyRecipe }) };
    } catch (error) {
      if (error instanceof RecipeRefusedError) return { refused: error.reasons };
      throw error;
    }
  };
}

export interface DraftCommandOptions {
  prompt?: string;
  promptFile?: string;
  out?: string;
  repairRounds?: string;
}

/**
 * `quarkino recipe draft`: a recipe a model drafts from a request, written to
 * a file with its plan shown, and applied by nobody (#1270, D76.9). There is
 * no `--apply`: the person reads the plan and runs `quarkino recipe apply`.
 * The file is never overwritten, and nothing is written when the draft is
 * refused.
 */
export async function runDraft(
  options: DraftCommandOptions,
  context: Parameters<Command>[1],
  modules: ModuleSelection,
  ask: DraftAsk,
) {
  if ((options.prompt === undefined) === (options.promptFile === undefined) || !options.out) {
    throw new UsageError(`usage: quarkino ${RECIPE_USAGE}`);
  }
  const rounds =
    options.repairRounds === undefined ? DEFAULT_REPAIR_ROUNDS : Number(options.repairRounds);
  if (!/^\d+$/.test(options.repairRounds ?? "0")) {
    throw new UsageError(`--repair-rounds ${options.repairRounds}: expected a whole number`);
  }
  const out = resolve(context.cwd, options.out);
  if (existsSync(out)) {
    context.reporter.error(`✖ ${options.out} exists: a draft never overwrites a file`);
    return { exitCode: EXIT.failed };
  }
  const request =
    options.prompt ?? (await readFile(resolve(context.cwd, options.promptFile!), "utf8"));
  try {
    const draft = await draftRecipe({
      request,
      ask,
      repairRounds: rounds,
      modules,
      plan: planForDraft(modules),
    });
    await writeFile(out, `${JSON.stringify(draft.recipe, null, 2)}\n`, { flag: "wx" });
    context.reporter.say(
      `Drafted ${draft.recipe.id} ${draft.recipe.version} in ${draft.rounds.length} round(s), ` +
        `written to ${options.out}. Nothing is applied. Its plan:`,
    );
    describePlan(draft.plan, context.reporter);
    context.reporter.say(
      `Read the file and the plan, then apply it yourself: quarkino recipe apply ${options.out}`,
    );
    return {
      exitCode: EXIT.ok,
      result: {
        file: options.out,
        recipeId: draft.recipe.id,
        rounds: draft.rounds,
        plan: draft.plan,
      },
    };
  } catch (error) {
    if (!(error instanceof RecipeDraftRefusedError)) throw error;
    for (const reason of error.reasons) {
      context.reporter.error(reason.startsWith("  ") ? reason : `✖ ${reason}`);
    }
    return { exitCode: EXIT.failed, result: { rounds: error.rounds } };
  }
}

export const recipeCommand: Command = async (args, context) => {
  const { positionals, values } = parse(args, {
    input: { type: "string", multiple: true, default: [] },
    "allow-demo": { type: "boolean", default: false },
    prompt: { type: "string" },
    "prompt-file": { type: "string" },
    out: { type: "string" },
    "repair-rounds": { type: "string" },
  });
  const [action, target, ...extra] = positionals;
  if (action === "draft" && target === undefined) {
    const { selection, composition } = instanceComposition(context.env);
    return runInComposition(composition, () =>
      runDraft(
        {
          prompt: values.prompt,
          promptFile: values["prompt-file"],
          out: values.out,
          repairRounds: values["repair-rounds"],
        },
        context,
        selection,
        providerAsk(),
      ),
    );
  }
  if (action === "list" && target === undefined) {
    const recipes = [...firstPartyRecipes().values()].map(({ recipe, owner }) => ({
      id: recipe.id,
      version: recipe.version,
      title: recipe.title,
      owner,
      demo: recipe.demo === true,
    }));
    for (const recipe of recipes) {
      context.reporter.say(
        `${recipe.id.padEnd(16)} ${recipe.version.padEnd(8)} ${recipe.title} (${recipe.owner})` +
          (recipe.demo ? ", demo" : ""),
      );
    }
    return { exitCode: EXIT.ok, result: { recipes } };
  }
  if (!target || extra.length > 0 || !["plan", "apply", "remove"].includes(action ?? "")) {
    throw new UsageError(`usage: quarkino ${RECIPE_USAGE}`);
  }
  // The engine runs on the application's client (`DATABASE_URL`), as the admin API does,
  // and in the instance's composition, with the modules it runs (M76 D76.4).
  const { selection, composition } = instanceComposition(context.env);
  try {
    return await runInComposition(composition, async () => {
      if (action === "remove") {
        const report = await removeRecipe(target);
        describeRemove(report, context.reporter);
        return { exitCode: EXIT.ok, result: report };
      }
      const { recipe, load } = await recipeNamed(target, context.cwd);
      const options = { inputs: inputsFrom(values.input, recipe), load, modules: selection };
      if (action === "plan") {
        const plan = await planRecipe(recipe, options);
        describePlan(plan, context.reporter);
        for (const refusal of plan.refusals) context.reporter.error(`✖ ${refusal}`);
        return { exitCode: plan.refusals.length === 0 ? EXIT.ok : EXIT.failed, result: plan };
      }
      const report = await applyRecipe(recipe, { ...options, allowDemo: values["allow-demo"] });
      describeApply(report, context.reporter);
      return { exitCode: EXIT.ok, result: applySummary(report) };
    });
  } catch (error) {
    const code = recipeFailure(error, context.reporter);
    if (code === null) throw error;
    return { exitCode: code };
  }
};
