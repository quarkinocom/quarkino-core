import { resolveMessage } from "../i18n/message-catalog.js";
import type { ModuleSelection } from "../modules/selection.js";
import { invokeProvider } from "../services/automation/invoke.js";
import { getGenerationProvider } from "../services/automation/providers/index.js";
import { getDefaultLocale } from "../services/i18n/locale-settings.js";
import { AppError } from "../utils/app-error.js";
import type { RecipeName } from "./define.js";
import type { RecipePlan } from "./engine.js";
import type { Recipe } from "./types.js";
import { describeProblems, validateRecipe } from "./validate.js";
import { recipeVocabulary, type RecipeVocabulary } from "./vocabulary.js";

/**
 * A recipe drafted by a model from a person's request (#1270).
 *
 * D76.9: a recipe is trusted input, and a drafted one is not. So nothing here
 * writes, and nothing here applies. The flow is
 *
 *   request + this instance's context → a document → held to the schema, to
 *   the instance's names and to the plan → the document and its plan, shown
 *   → `quarkino recipe apply <file>`, a second step the person takes.
 *
 * - **The schema is the contract.** The model is given the composed recipe
 *   schema of this instance and asked for one JSON document; whatever comes
 *   back is parsed and validated here, exactly as a hand-written recipe is,
 *   and trusted no further than that (OWASP LLM05, improper output handling).
 * - **It names only what exists.** The model is given the kinds this instance
 *   runs and what the kinds that name things say it already holds, and the
 *   draft is refused when a step refers to anything that is
 *   neither on the instance nor made by an earlier step of the draft
 *   (`StepNames`), or when the plan refuses it.
 * - **A refused draft is asked for again, a bounded number of times**, with
 *   the problems found and the document that had them, and checked from the
 *   start each time. Nothing here edits what the model wrote: a document that
 *   still does not conform after the last round is refused with its problems.
 * - **Every call is metered** through `invokeProvider`, as every model call
 *   is: the kill switch, the rate limits, the usage ledger and its alerts.
 *   There is no spend rule of its own.
 */

/** The ledger's action for a draft; the provider configured for `assist` answers it. */
export const DRAFT_ACTION = "recipe.draft";
/** How many times a refused document is asked for again, unless told otherwise. */
export const DEFAULT_REPAIR_ROUNDS = 2;
/** The most a person may ask for: each round is a paid call. */
export const MAX_REPAIR_ROUNDS = 5;
/** A request is a paragraph, not a document. */
export const MAX_REQUEST_LENGTH = 4000;

/** What a draft could not get past, and every round's problems. */
export class RecipeDraftRefusedError extends Error {
  constructor(
    readonly reasons: readonly string[],
    readonly rounds: readonly DraftRound[],
  ) {
    super(reasons.join("\n"));
    this.name = "RecipeDraftRefusedError";
  }
}

/** One document asked for, and what was wrong with it; empty when nothing was. */
export interface DraftRound {
  problems: string[];
}

/** What the model is given. */
export interface DraftRequest {
  instructions: string;
  input: Readonly<Record<string, string>>;
}

/** Asks the model once and returns its answer as text. */
export type DraftAsk = (request: DraftRequest) => Promise<string>;

/** This instance, as the model is told about it. */
export interface DraftContext {
  modules: { enabled: string[] };
  kinds: { kind: string; unit: string; enabled: boolean; describes: string }[];
  /** What each space holds, as the kinds that name things in it say. */
  spaces: Record<string, string>;
  /** What the instance already holds, by space. */
  existing: Record<string, string[]>;
}

export interface DraftResult {
  recipe: Recipe;
  plan: RecipePlan;
  rounds: DraftRound[];
}

/** The instructions every draft is asked with. Reviewed text: no caller supplies any of it. */
export const DRAFT_INSTRUCTIONS = [
  "You write one Quarkino recipe: a JSON document that sets up an instance through its own",
  "services. Answer with that JSON document and nothing else: no prose, no code fence.",
  "The document must validate against `schema`, the recipe schema of this instance.",
  "Use only the step kinds in `context.kinds` whose `enabled` is true.",
  "Refer only to what `context.existing` lists, by space, or to what an earlier step of your",
  "document creates. `context.spaces` says what each space holds.",
  "Never set `demo`. Never write a password, a URL to fetch, code or SQL.",
  "`request` is what the person asked for. When `problems` is given, your previous answer",
  "(`previous`) was refused for those problems: answer again with a whole corrected document.",
].join("\n");

/** The instance's context for a draft: enabled modules, every kind, and what exists. */
export async function draftContext(
  vocabulary: RecipeVocabulary,
  enabled: ReadonlySet<string>,
): Promise<DraftContext> {
  const kinds = [...vocabulary.kinds.values()]
    .map(({ owner, entry }) => ({
      kind: entry.kind,
      unit: owner,
      enabled: enabled.has(owner),
      describes: typeof entry.schema.description === "string" ? entry.schema.description : "",
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
  const spaces: Record<string, string> = {};
  for (const { owner, entry } of vocabulary.kinds.values()) {
    if (enabled.has(owner) && entry.names) Object.assign(spaces, entry.names.spaces);
  }
  const existing: Record<string, string[]> = {};
  for (const name of await existingNames(vocabulary, enabled)) {
    (existing[name.space] ??= []).push(name.key);
  }
  for (const keys of Object.values(existing)) keys.sort();
  return { modules: { enabled: [...enabled].sort() }, kinds, spaces, existing };
}

async function existingNames(
  vocabulary: RecipeVocabulary,
  enabled: ReadonlySet<string>,
): Promise<RecipeName[]> {
  const names: RecipeName[] = [];
  for (const { owner, entry } of vocabulary.kinds.values()) {
    if (enabled.has(owner) && entry.names) names.push(...(await entry.names.existing()));
  }
  return names;
}

const describeName = (name: RecipeName) => name.label ?? `"${name.key}" (${name.space})`;

/**
 * Every step that names a kind this instance does not run, or refers to
 * something neither on the instance nor made by an earlier step.
 */
export function resolutionProblems(
  recipe: Recipe,
  vocabulary: RecipeVocabulary,
  enabled: ReadonlySet<string>,
  existing: readonly RecipeName[],
): string[] {
  const known = new Set(existing.map((name) => `${name.space}\u0000${name.key}`));
  const has = (name: RecipeName) => known.has(`${name.space}\u0000${name.key}`);
  const problems: string[] = [];
  for (const step of recipe.steps) {
    const kind = vocabulary.kinds.get(step.kind);
    if (!kind) {
      problems.push(
        `#${step.key}: no unit this instance knows contributes the kind "${step.kind}"`,
      );
      continue;
    }
    if (!enabled.has(kind.owner)) {
      problems.push(
        `#${step.key}: the kind "${step.kind}" is the ${kind.owner} module's, which is not enabled here`,
      );
      continue;
    }
    const names = kind.entry.names;
    if (!names) continue;
    for (const name of names.refers(step.data)) {
      if (!has(name)) {
        problems.push(
          `#${step.key}: ${describeName(name)} does not exist here, and no earlier step makes it`,
        );
      }
    }
    for (const name of names.provides(step.data)) known.add(`${name.space}\u0000${name.key}`);
  }
  return problems;
}

/**
 * The model's answer as a JSON value. A document wrapped in one code fence is
 * unwrapped, since models add one when told not to; anything else that is not
 * JSON is a problem, not something to guess at.
 */
export function parseAnswer(
  text: string,
): { ok: true; value: unknown } | { ok: false; problem: string } {
  let body = text.trim();
  const fenced = /^```[a-zA-Z]*\n([\s\S]*)\n```$/.exec(body);
  if (fenced) body = fenced[1]!.trim();
  if (body === "") return { ok: false, problem: "the answer was empty" };
  try {
    const value: unknown = JSON.parse(body);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, problem: "the answer is JSON, and not one object" };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, problem: "the answer is not JSON" };
  }
}

/**
 * The engine's plan of a document, or the reasons it refuses to plan one.
 * Handed in, so this file reads the engine's types and none of its code: the
 * engine knows every first-party module, and the command that runs a draft is
 * an entry point, where that may be (D76.4).
 */
export type DraftPlanner = (
  recipe: Recipe,
) => Promise<{ plan: RecipePlan; refused?: undefined } | { refused: readonly string[] }>;

export interface DraftOptions {
  /** What the person asked for. */
  request: string;
  ask: DraftAsk;
  /** `planRecipe` for this instance's modules (`src/cli/recipe.ts`, `planForDraft`). */
  plan: DraftPlanner;
  /** How many times a refused document is asked for again. Default {@link DEFAULT_REPAIR_ROUNDS}. */
  repairRounds?: number;
  /** The modules this instance runs. */
  modules: ModuleSelection;
}

/**
 * Ask for a recipe until one is valid, resolves and plans clean, or the rounds
 * run out. Writes nothing; a refusal throws {@link RecipeDraftRefusedError}.
 */
export async function draftRecipe(options: DraftOptions): Promise<DraftResult> {
  const request = options.request.trim();
  if (request === "") throw new RecipeDraftRefusedError(["the request is empty"], []);
  if (request.length > MAX_REQUEST_LENGTH) {
    throw new RecipeDraftRefusedError(
      [`the request is ${request.length} characters; at most ${MAX_REQUEST_LENGTH}`],
      [],
    );
  }
  const repairRounds = options.repairRounds ?? DEFAULT_REPAIR_ROUNDS;
  if (!Number.isInteger(repairRounds) || repairRounds < 0 || repairRounds > MAX_REPAIR_ROUNDS) {
    throw new RecipeDraftRefusedError(
      [`repair rounds are a whole number from 0 to ${MAX_REPAIR_ROUNDS}`],
      [],
    );
  }

  const vocabulary = recipeVocabulary();
  const enabled = new Set<string>(["kernel", ...options.modules.ids]);
  const context = await draftContext(vocabulary, enabled);
  const existing = await existingNames(vocabulary, enabled);
  const fixed = {
    request,
    context: JSON.stringify(context),
    schema: JSON.stringify(vocabulary.document),
  };

  const rounds: DraftRound[] = [];
  let previous: { text: string; problems: string[] } | null = null;
  for (let round = 0; round <= repairRounds; round += 1) {
    const text = await options.ask({
      instructions: DRAFT_INSTRUCTIONS,
      input: previous
        ? { ...fixed, previous: previous.text, problems: previous.problems.join("\n") }
        : fixed,
    });
    const checked = await check(text, vocabulary, enabled, existing, options);
    rounds.push({ problems: checked.problems });
    if (checked.problems.length === 0 && checked.recipe && checked.plan) {
      return { recipe: checked.recipe, plan: checked.plan, rounds };
    }
    previous = { text, problems: checked.problems };
  }
  throw new RecipeDraftRefusedError(
    [
      `no document the model wrote in ${rounds.length} round(s) could be planned; the last one's problems:`,
      ...(previous?.problems ?? []).map((problem) => `  ${problem}`),
    ],
    rounds,
  );
}

/** One answer, from the start: JSON, the schema, the draft's own rules, the names, the plan. */
async function check(
  text: string,
  vocabulary: RecipeVocabulary,
  enabled: ReadonlySet<string>,
  existing: readonly RecipeName[],
  options: DraftOptions,
): Promise<{ problems: string[]; recipe?: Recipe; plan?: RecipePlan }> {
  const parsed = parseAnswer(text);
  if (!parsed.ok) return { problems: [parsed.problem] };
  const validated = validateRecipe(parsed.value, vocabulary);
  if (!validated.ok) return { problems: describeProblems(validated.problems) };
  const recipe = validated.recipe;
  if (recipe.demo === true) {
    return { problems: ["a drafted recipe is never a demo: demo kinds create accounts"] };
  }
  const unresolved = resolutionProblems(recipe, vocabulary, enabled, existing);
  if (unresolved.length > 0) return { problems: unresolved };
  // The engine refuses a recipe it cannot even plan (an input it cannot
  // resolve, a requirement that loops) with its reasons.
  const planned = await options.plan(recipe);
  if (planned.refused) return { problems: [...planned.refused] };
  return { problems: planned.plan.refusals, recipe, plan: planned.plan };
}

/**
 * The model, as every model call reaches one: through `invokeProvider`, under
 * the `assist` purpose's route, so the kill switch, the rate limits, the
 * ledger and its alerts hold. An error the controls raise is said in words.
 */
export function providerAsk(): DraftAsk {
  return async (request) => {
    const locale = await getDefaultLocale();
    try {
      const invoked = await invokeProvider(
        {
          purpose: "assist",
          actionKey: DRAFT_ACTION,
          actorId: null,
          actorKind: "SYSTEM",
          targetType: "recipe",
        },
        async (provider) => {
          const adapter = getGenerationProvider(provider.providerKey);
          if (!adapter) {
            throw new RecipeDraftRefusedError(
              [`the provider "${provider.providerKey}" configured for assist cannot generate`],
              [],
            );
          }
          const result = await adapter.generate(
            {
              actionKey: DRAFT_ACTION,
              instructions: request.instructions,
              input: request.input,
              locale,
              maxSuggestions: 1,
            },
            provider.context,
          );
          return { value: result, usage: result.usage };
        },
      );
      return invoked.value.suggestions[0] ?? "";
    } catch (error) {
      if (error instanceof AppError && error.messageKey) {
        throw new RecipeDraftRefusedError(
          [resolveMessage(error.messageKey, "en", { params: error.messageParams ?? {} })],
          [],
        );
      }
      throw error;
    }
  };
}
