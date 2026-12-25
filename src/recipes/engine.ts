import { prisma } from "../database/prisma.js";
import { grantSystemRolesNow } from "../data/bootstrap/accounts.js";
import { canonical } from "../data/reference/ledger.js";
import { Prisma } from "../generated/prisma/client.js";
import type { RecipeApplicationStatus } from "../generated/prisma/enums.js";
import { resolveMessage } from "../i18n/message-catalog.js";
import { withRequestContext } from "../lib/request-context.js";
import {
  moduleSelectionFor,
  type ModuleChoice,
  type ModuleSelection,
} from "../modules/selection.js";
import { AuditAction, AuditTargetType, recordAudit } from "../services/audit/audit.service.js";
import type { AuditActionValue } from "../services/audit/audit.service.js";
import { SYSTEM_ACTOR_ID } from "../services/history/constants.js";
import { ROOT_ORGANIZATION_ID } from "../services/organization/constants.js";
import { AppError } from "../utils/app-error.js";
import type { Owned } from "../modules/compose-registry.js";
import type { RecordSpec, RemovalContext, StepContext, StepKind } from "./define.js";
import { assertDemoAllowed } from "./guard.js";
import { inputDefaults, inputValueProblem, resolveRecipe, type InputValue } from "./inputs.js";
import { loadFirstPartyRecipe } from "./first-party.js";
import { contentHash } from "./records.js";
import { isPlaceholderAsset } from "../services/media/placeholder-assets.js";
import { assetIdOf, RecipeStepError } from "./refs.js";
import { assertGrantable } from "./role-ceiling.js";
import type { Recipe, RecipeStep } from "./types.js";
import { describeProblems, validateRecipe } from "./validate.js";
import { recipeVocabulary, type RecipeVocabulary } from "./vocabulary.js";
import { kindDef } from "./compose.js";
import { localizeStepData, type LocalizedText, type RecipeLanguages } from "./localized-text.js";
import { getDefaultLocale, getEnabledLocales } from "../services/i18n/locale-settings.js";

/**
 * The recipe engine: plan, apply and remove (M71 T71.8, D71.3).
 *
 * - **`planRecipe`** reads, and says what applying would do to each step:
 *   `create`, `exists` (this application did it already), `conflict` (a row
 *   with the step's natural key is somebody else's), `blocked` (its module is
 *   disabled), `skipped` (optional, or told to skip a conflict) or `invalid`
 *   (it could never apply). It writes nothing.
 * - **`applyRecipe`** refuses unless the plan is clean, then applies the
 *   recipes it requires, then each step, through the handler's service, as the
 *   system. Every row a step writes goes into the ledger with a hash of how
 *   the step left it. A step the service refuses is taken back, the
 *   application is marked failed at it, and the next run resumes there.
 * - **`removeRecipe`** walks the ledger backwards and takes back what still
 *   matches its hash and holds nothing it did not make. Everything else is
 *   kept, and said why.
 *
 * One application per recipe id, in `recipe_applications`. Its id is also the
 * history batch of every row it wrote, and the target of its audit entries.
 *
 * The kinds and the record specs are the ones the units the composition here
 * knows contribute, enabled or not (M76 D76.9): a step of a disabled module's
 * kind plans as blocked, and a row a disabled module declares is taken back
 * through its spec, as its data outlives the switch.
 */

/** A recipe the engine will not run, and every reason why. */
export class RecipeRefusedError extends Error {
  constructor(
    readonly reasons: readonly string[],
    readonly plan?: RecipePlan,
  ) {
    super(reasons.join("\n"));
    this.name = "RecipeRefusedError";
  }
}

/** A step a service refused; the steps before it stay applied. */
export class RecipeFailedError extends Error {
  constructor(
    readonly recipeId: string,
    readonly step: string,
    readonly reason: string,
    readonly report: ApplyReport,
  ) {
    super(`${recipeId}#${step}: ${reason}`);
    this.name = "RecipeFailedError";
  }
}

/** A recipe this one requires, by id, when it has not been applied yet. */
export type RecipeLoader = (id: string) => Recipe | null | Promise<Recipe | null>;

export interface RecipeOptions {
  /** Input values by name. One not given takes its default; one the recipe does not declare is refused. */
  inputs?: Readonly<Record<string, unknown>>;
  /** The modules this instance runs. Default: what `QUARKINO_MODULES` selects, as at boot. */
  modules?: ModuleChoice | ModuleSelection;
  /** Where a required recipe that is not applied yet comes from. Default: the first-party recipes. */
  load?: RecipeLoader;
}

export interface ApplyOptions extends RecipeOptions {
  /** Default: `process.env.NODE_ENV`. */
  nodeEnv?: string;
  /** Apply a demo recipe in production. */
  allowDemo?: boolean;
}

export type StepOutcome = "create" | "exists" | "conflict" | "blocked" | "skipped" | "invalid";

export interface StepPlan {
  key: string;
  kind: string;
  /** The unit the kind belongs to, or null when no unit this instance knows contributes it. */
  module: string | null;
  outcome: StepOutcome;
  /** Why, for every outcome but `create` and `exists`. */
  reason?: string;
}

export interface RecipePlan {
  recipeId: string;
  version: string;
  /** What the instance has recorded for it, or null when never applied. */
  status: RecipeApplicationStatus | null;
  /** The recipes it requires that are not applied yet, each applied first. */
  requires: RecipePlan[];
  steps: StepPlan[];
  /** Every reason `applyRecipe` would refuse, here and in `requires`. Empty: it proceeds. */
  refusals: string[];
}

export interface Credential {
  email: string;
  password: string;
}

export interface ApplyReport {
  recipeId: string;
  applicationId: string;
  requires: ApplyReport[];
  steps: Array<{ key: string; outcome: "created" | "exists" | "skipped"; reason?: string }>;
  /** Generated passwords, returned once. Nothing stores them. */
  credentials: Credential[];
}

export interface RemovedRecord {
  step: string;
  model: string;
  id: string;
}

export interface RemoveReport {
  recipeId: string;
  applicationId: string;
  removed: RemovedRecord[];
  /** Left in place: `modified`, `in use: …` or `refused: …`. */
  kept: Array<RemovedRecord & { reason: string }>;
  /** Nothing of the recipe is left: the application is REMOVED. */
  complete: boolean;
}

// --- preparing a recipe ------------------------------------------------------

interface Prepared {
  recipe: Recipe;
  values: Record<string, InputValue>;
  /** The steps to run: resolved, its own overriding steps left out, and its requirer's put in. */
  steps: RecipeStep[];
  /** Its steps that replace a required recipe's, by the recipe they replace in. */
  overriding: Map<string, RecipeStep[]>;
  /** The languages it is applied in (#305). */
  languages: RecipeLanguages;
  /** Each step's localized texts, by the JSON pointer of their field, before they became the default language's (#305). */
  texts: Map<string, Record<string, LocalizedText>>;
}

function refusedByProblems(recipeId: string, problems: Parameters<typeof describeProblems>[0]) {
  return new RecipeRefusedError([
    `${recipeId} is not a valid recipe:`,
    ...describeProblems(problems),
  ]);
}

/** The input values: the defaults, then what was given, each checked. */
function resolveInputs(
  recipe: Recipe,
  given: Readonly<Record<string, unknown>>,
): Record<string, InputValue> {
  const declared = recipe.inputs ?? {};
  const values = inputDefaults(recipe);
  const problems: string[] = [];
  for (const [name, value] of Object.entries(given)) {
    const input = declared[name];
    if (!input) {
      problems.push(`${recipe.id}: the input "${name}" is not one the recipe declares`);
      continue;
    }
    const problem = inputValueProblem(input, value);
    if (problem) problems.push(`${recipe.id}: the input "${name}" ${problem}`);
    else values[name] = value as InputValue;
  }
  if (problems.length > 0) throw new RecipeRefusedError(problems);
  return values;
}

/**
 * The inputs a required recipe is given: those of the requirer's it declares
 * under the same name, when they fit. `siteName` given once reaches both.
 */
function passedOn(required: Recipe, values: Readonly<Record<string, InputValue>>) {
  const declared = required.inputs ?? {};
  return Object.fromEntries(
    Object.entries(values).filter(
      ([name, value]) => declared[name] && inputValueProblem(declared[name], value) === null,
    ),
  );
}

function prepare(
  raw: Recipe,
  given: Readonly<Record<string, unknown>>,
  replacements: readonly RecipeStep[],
  vocabulary: RecipeVocabulary,
  languages: RecipeLanguages,
): Prepared {
  const checked = validateRecipe(raw, vocabulary);
  if (!checked.ok) throw refusedByProblems(raw.id, checked.problems);
  const values = resolveInputs(raw, given);
  const resolved = resolveRecipe(raw, values);
  const again = validateRecipe(resolved, vocabulary);
  if (!again.ok) throw refusedByProblems(raw.id, again.problems);

  const own = resolved.steps.filter((step) => step.overrides === undefined);
  const byKey = new Map(own.map((step) => [step.key, step]));
  const problems: string[] = [];
  const replacing = new Map<string, RecipeStep>();
  for (const step of replacements) {
    const target = step.overrides!.split("#")[1]!;
    const original = byKey.get(target);
    if (!original) {
      problems.push(`${step.overrides}: ${raw.id} has no step "${target}" to override`);
    } else if (original.kind !== step.kind) {
      problems.push(
        `${step.overrides}: is a ${original.kind} step, and an override keeps its kind (not ${step.kind})`,
      );
    } else {
      // The replaced step's key: the ledger and a resume know it by that.
      replacing.set(target, { ...step, key: target, overrides: undefined });
    }
  }
  if (problems.length > 0) throw new RecipeRefusedError(problems);

  const overriding = new Map<string, RecipeStep[]>();
  for (const step of resolved.steps) {
    if (step.overrides === undefined) continue;
    const target = step.overrides.split("#")[0]!;
    overriding.set(target, [...(overriding.get(target) ?? []), step]);
  }
  // A localized text becomes the default language's words, so a kind's find,
  // its plan and its apply read a string as they always did (#305).
  const defs = (vocabulary.document as { $defs: Record<string, Record<string, unknown>> }).$defs;
  const texts = new Map<string, Record<string, LocalizedText>>();
  const steps = own.map((step) => {
    const chosen = replacing.get(step.key) ?? step;
    const localized = localizeStepData(
      chosen.data,
      defs[kindDef(chosen.kind)],
      defs,
      languages.default,
    );
    if (Object.keys(localized.texts).length === 0) return chosen;
    texts.set(chosen.key, localized.texts);
    return { ...chosen, data: localized.data };
  });
  return { recipe: raw, values, steps, overriding, languages, texts };
}

// --- planning ----------------------------------------------------------------

interface Planned {
  prepared: Prepared;
  plan: RecipePlan;
  requires: Planned[];
  vocabulary: RecipeVocabulary;
}

async function planPrepared(
  prepared: Prepared,
  enabled: ReadonlySet<string>,
  vocabulary: RecipeVocabulary,
  load: RecipeLoader | undefined,
  chain: readonly string[],
): Promise<Planned> {
  const { recipe, values } = prepared;
  const application = await prisma.recipeApplication.findUnique({
    where: { recipeId: recipe.id },
    select: { status: true, appliedSteps: true, inputs: true },
  });
  const standing = application && application.status !== "REMOVED" ? application : null;
  const applied = new Set(standing?.appliedSteps ?? []);
  const refusals: string[] = [];

  if (standing && applied.size > 0 && canonical(standing.inputs) !== canonical(values)) {
    refusals.push(
      `${recipe.id} was applied with other inputs; remove it before applying it with these`,
    );
  }

  const requires: Planned[] = [];
  const willApply = new Set<string>();
  for (const id of recipe.requires?.recipes ?? []) {
    if (chain.includes(id)) {
      refusals.push(
        `${recipe.id} requires ${id}, which requires it: ${[...chain, recipe.id, id].join(" → ")}`,
      );
      continue;
    }
    const existing = await prisma.recipeApplication.findUnique({
      where: { recipeId: id },
      select: { status: true },
    });
    if (existing?.status === "APPLIED") continue;
    const source = load ? await load(id) : null;
    if (!source) {
      refusals.push(`${recipe.id} requires ${id}, which is neither applied nor available`);
      continue;
    }
    const required = await planPrepared(
      prepare(
        source,
        passedOn(source, values),
        prepared.overriding.get(id) ?? [],
        vocabulary,
        prepared.languages,
      ),
      enabled,
      vocabulary,
      load,
      [...chain, recipe.id],
    );
    requires.push(required);
    willApply.add(id);
  }

  const missingModules = (recipe.requires?.modules ?? []).filter((id) => !enabled.has(id));
  const steps: StepPlan[] = [];
  for (const step of prepared.steps) {
    steps.push(await planStep(step, { applied, enabled, missingModules, values, vocabulary }));
  }
  // The steps that replace a required recipe's are applied there; here they
  // say where, or that it is too late to.
  for (const [target, replaced] of prepared.overriding) {
    for (const step of replaced) {
      steps.push({
        key: step.key,
        kind: step.kind,
        module: vocabulary.kinds.get(step.kind)?.owner ?? null,
        outcome: "skipped",
        reason: willApply.has(target)
          ? `applied as ${step.overrides}`
          : `${target} was applied before this recipe, so its step stands`,
      });
    }
  }

  for (const step of steps) {
    if (step.outcome === "blocked" || step.outcome === "conflict" || step.outcome === "invalid") {
      refusals.push(`${recipe.id}#${step.key}: ${step.reason}`);
    }
  }
  return {
    prepared,
    requires,
    vocabulary,
    plan: {
      recipeId: recipe.id,
      version: recipe.version,
      status: application?.status ?? null,
      requires: requires.map((required) => required.plan),
      steps,
      refusals: [...requires.flatMap((required) => required.plan.refusals), ...refusals],
    },
  };
}

async function planStep(
  step: RecipeStep,
  state: {
    applied: ReadonlySet<string>;
    enabled: ReadonlySet<string>;
    missingModules: readonly string[];
    values: Readonly<Record<string, InputValue>>;
    vocabulary: RecipeVocabulary;
  },
): Promise<StepPlan> {
  const known = state.vocabulary.kinds.get(step.kind);
  const module = known?.owner ?? null;
  const base = { key: step.key, kind: step.kind, module };
  if (state.missingModules.length > 0) {
    const which = state.missingModules.join(", ");
    return {
      ...base,
      outcome: "blocked",
      reason: `the recipe requires ${which}, which is disabled`,
    };
  }
  if (step.when && state.values[step.when.input] !== step.when.equals) {
    const { input, equals } = step.when;
    const actual = JSON.stringify(state.values[input]);
    return {
      ...base,
      outcome: "skipped",
      reason: `the input "${input}" is ${actual}, and the step applies when it is ${JSON.stringify(equals)}`,
    };
  }
  // Validation lets only an optional step name a kind no unit here
  // contributes: a module never installed is a module that is off (D76.9),
  // and the step's data is never handed to code.
  if (!known || module === null) {
    return {
      ...base,
      outcome: "skipped",
      reason: `no unit this instance knows contributes the kind "${step.kind}"`,
    };
  }
  if (!state.enabled.has(module)) {
    return step.optional
      ? { ...base, outcome: "skipped", reason: `the ${module} module is disabled` }
      : { ...base, outcome: "blocked", reason: `the ${module} module is disabled` };
  }
  if (state.applied.has(step.key)) return { ...base, outcome: "exists" };
  let found;
  try {
    found = await known.entry.find(step.data);
  } catch (error) {
    if (error instanceof RecipeStepError) {
      return { ...base, outcome: "invalid", reason: error.message };
    }
    throw error;
  }
  if (!found || known.entry.changesExisting) return { ...base, outcome: "create" };
  const what = `a ${found.model} with this step's key exists, and this recipe did not create it`;
  return step.onConflict === "skip"
    ? { ...base, outcome: "skipped", reason: `${what}; the step says to skip it` }
    : { ...base, outcome: "conflict", reason: what };
}

async function planFor(recipe: Recipe, options: RecipeOptions): Promise<Planned> {
  const selection = moduleSelectionFor(options.modules);
  const enabled = new Set<string>(["kernel", ...selection.ids]);
  const load = options.load ?? loadFirstPartyRecipe;
  const vocabulary = recipeVocabulary();
  const languages: RecipeLanguages = {
    default: await getDefaultLocale(),
    enabled: await getEnabledLocales(),
  };
  return planPrepared(
    prepare(recipe, options.inputs ?? {}, [], vocabulary, languages),
    enabled,
    vocabulary,
    load,
    [],
  );
}

/** What applying `recipe` would do, step by step. Reads only. */
export async function planRecipe(recipe: Recipe, options: RecipeOptions = {}): Promise<RecipePlan> {
  return (await planFor(recipe, options)).plan;
}

// --- one run at a time ----------------------------------------------------------

/** The advisory lock's name. Exported for the test that holds it from outside. */
export const RECIPE_LOCK = "recipes:run";

/** How long one apply or remove may hold the instance's recipe lock. */
const RUN_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Run `work` while holding the instance's recipe lock, or refuse at once.
 *
 * Two runs at the same moment (an install script and an operator, two
 * operators) would each read an application, each find a step not yet done,
 * and each apply it: a zone has no natural key, so nothing else refuses the
 * second. Idiom C′ in `docs/concurrency-contract.md`: an advisory lock on a
 * NAME, since there is no row to lock before the first run creates it.
 *
 * Transaction-scoped, in a transaction that does nothing else and stays open
 * for the run: a run that dies drops its connection, and the lock with it, so
 * nothing is left claiming an instance nobody is working on. The work itself
 * goes through the services on the pool's other connections, which is why the
 * pool needs two (`DATABASE_POOL_MAX` is 5 in the tests, unset in production).
 * `try` rather than wait: a second run should be told, not queued behind the
 * first for however long it takes.
 */
async function exclusively<T>(work: () => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ held: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${RECIPE_LOCK})) AS held`;
      if (!row?.held) {
        throw new RecipeRefusedError([
          "another recipe is being applied or removed on this instance; run this again when it finishes",
        ]);
      }
      return work();
    },
    { maxWait: 10_000, timeout: RUN_TIMEOUT_MS },
  );
}

// --- applying ------------------------------------------------------------------

interface Written {
  model: string;
  id: string;
  action: "CREATED" | "UPDATED";
  previous: unknown;
}

/** As the system, in the root organisation, with the application as the history batch. */
function asSystem<T>(applicationId: string, run: () => Promise<T>): Promise<T> {
  return withRequestContext(
    {
      actor: { id: SYSTEM_ACTOR_ID, kind: "SYSTEM" },
      organizationId: ROOT_ORGANIZATION_ID,
      batchId: applicationId,
    },
    run,
  );
}

/** A service's refusal in its own words, as the API would have answered it. */
export function describeError(error: unknown): string {
  if (error instanceof AppError) {
    const message = error.messageKey
      ? resolveMessage(error.messageKey, "en", {
          params: error.messageParams,
          fallback: error.message,
        })
      : error.message;
    const fields = (error.details as { fields?: Record<string, unknown> } | undefined)?.fields;
    if (!fields) return message;
    const each = Object.entries(fields).map(
      ([field, value]) =>
        `${field}: ${typeof value === "string" ? resolveMessage(value, "en", { params: error.messageParams, fallback: value }) : String(value)}`,
    );
    return `${message} (${each.join("; ")})`;
  }
  return error instanceof Error ? error.message : String(error);
}

async function audit(action: AuditActionValue, applicationId: string, metadata: object) {
  await recordAudit({
    actorId: SYSTEM_ACTOR_ID,
    action,
    targetType: AuditTargetType.RecipeApplication,
    targetId: applicationId,
    organizationId: ROOT_ORGANIZATION_ID,
    metadata: metadata,
  });
}

/**
 * The record spec of `model`: every model a kind writes has one (the
 * composition refuses a kind whose models nobody takes back), so a missing one
 * is a defect, and says so rather than reporting a row handled.
 */
function specOf(vocabulary: RecipeVocabulary, model: string): RecordSpec {
  const spec = vocabulary.records.get(model)?.entry;
  if (!spec) throw new Error(`No unit this instance knows reads back or takes back ${model}.`);
  return spec;
}

/** Take a row back as `spec` says: `restore` for one the recipe changed, `remove` for one it made. */
async function takeBack(
  spec: RecordSpec,
  action: "CREATED" | "UPDATED",
  id: string,
  row: Record<string, unknown>,
  previous: unknown,
): Promise<void> {
  if (action === "UPDATED") {
    if (!spec.restore) throw new Error(`The record spec of ${spec.model} cannot restore a row.`);
    await spec.restore(id, previous);
  } else {
    if (!spec.remove) throw new Error(`The record spec of ${spec.model} cannot remove a row.`);
    await spec.remove(id, row);
  }
}

async function snapshotHash(vocabulary: RecipeVocabulary, model: string, id: string) {
  return contentHash((await specOf(vocabulary, model).snapshot(id)) ?? {});
}

/** The ledger rows for what a step wrote, in the order it wrote them. */
async function ledgerRows(
  vocabulary: RecipeVocabulary,
  applicationId: string,
  stepKey: string,
  written: readonly Written[],
  from: number,
): Promise<Prisma.RecipeRecordCreateManyInput[]> {
  const rows: Prisma.RecipeRecordCreateManyInput[] = [];
  for (const [offset, record] of written.entries()) {
    rows.push({
      applicationId,
      stepKey,
      model: record.model,
      recordId: record.id,
      position: from + offset,
      action: record.action,
      ...(record.action === "UPDATED" ? { previous: record.previous ?? Prisma.JsonNull } : {}),
      contentHash: await snapshotHash(vocabulary, record.model, record.id),
    });
  }
  return rows;
}

/** Take back what a failed step wrote, newest first. Answers what could not be. */
async function takeBackStep(
  vocabulary: RecipeVocabulary,
  written: readonly Written[],
): Promise<Written[]> {
  const left: Written[] = [];
  for (const record of [...written].reverse()) {
    try {
      const spec = specOf(vocabulary, record.model);
      if (record.action === "UPDATED") {
        await takeBack(spec, "UPDATED", record.id, {}, record.previous);
      } else {
        const row = await spec.snapshot(record.id);
        if (row) await takeBack(spec, "CREATED", record.id, row, null);
      }
    } catch {
      left.push(record);
    }
  }
  return left.reverse();
}

/**
 * What a step reports through, held to what its kind declares (D76.9). A row of
 * a model the kind does not say it creates or changes fails the step, which is
 * taken back with whatever it made, that row included where its model can be;
 * so the ledger holds only what the kind declared, and the composition checked
 * that each of those can be taken back. A credential is refused from any kind
 * but a demonstration one: nothing else makes an account.
 */
function guardedContext(
  known: Owned<StepKind>,
  stepKey: string,
  vocabulary: RecipeVocabulary,
  written: Written[],
  credentials: Credential[],
  texts: Readonly<Record<string, LocalizedText>>,
  languages: RecipeLanguages,
): StepContext {
  const kind = known.entry;
  const undeclared = (model: string, verb: string) =>
    new Error(
      `the ${kind.kind} kind ${verb} a ${model}, which it does not declare it ${verb === "created" ? "creates" : "changes"}`,
    );
  return {
    stepKey,
    languages,
    texts: (pointer) => texts[pointer] ?? null,
    created(model, id) {
      const record = { model, id, action: "CREATED" as const, previous: null };
      if (kind.creates.includes(model)) return void written.push(record);
      if (vocabulary.records.has(model)) written.push(record);
      throw undeclared(model, "created");
    },
    changed(model, id, previous) {
      const record = { model, id, action: "UPDATED" as const, previous };
      if (kind.changes.includes(model)) return void written.push(record);
      if (vocabulary.records.has(model)) written.push(record);
      throw undeclared(model, "changed");
    },
    credential(email, password) {
      if (kind.demoOnly === undefined) {
        throw new Error(
          `the ${kind.kind} kind handed back a password, which only a demonstration kind may`,
        );
      }
      credentials.push({ email, password });
    },
    async grantSystemRoles(userId, roleKeys) {
      if (kind.demoOnly === undefined) {
        throw new Error(
          `the ${kind.kind} kind granted a role, which only a demonstration kind may`,
        );
      }
      const made = written.some(
        (record) => record.model === "User" && record.id === userId && record.action === "CREATED",
      );
      if (!made) {
        throw new Error(
          `the ${kind.kind} kind granted a role to an account this step did not create`,
        );
      }
      await assertGrantable(roleKeys);
      await grantSystemRolesNow(roleKeys.map((roleKey) => ({ userId, roleKey })));
    },
  };
}

async function openApplication(prepared: Prepared) {
  const { recipe, values } = prepared;
  const common = {
    version: recipe.version,
    inputs: values,
    requires: recipe.requires?.recipes ?? [],
    status: "RUNNING" as const,
    failedStep: null,
    error: null,
    startedAt: new Date(),
    finishedAt: null,
  };
  const existing = await prisma.recipeApplication.findUnique({
    where: { recipeId: recipe.id },
    select: { status: true },
  });
  if (!existing) {
    return prisma.recipeApplication.create({
      data: { recipeId: recipe.id, appliedSteps: [], ...common },
    });
  }
  // A removed recipe starts over; any other resumes after its last good step.
  return prisma.recipeApplication.update({
    where: { recipeId: recipe.id },
    data: { ...common, ...(existing.status === "REMOVED" ? { appliedSteps: [] } : {}) },
  });
}

async function execute(planned: Planned): Promise<ApplyReport> {
  const requires: ApplyReport[] = [];
  for (const required of planned.requires) requires.push(await execute(required));

  const { recipe, steps } = planned.prepared;
  const { vocabulary } = planned;
  // Applied already, and nothing new: the second run writes nothing at all,
  // not even the application's timestamps.
  const untouched = planned.plan.steps.every((step) => step.outcome !== "create");
  if (untouched && planned.plan.status === "APPLIED") {
    const standing = await prisma.recipeApplication.findUniqueOrThrow({
      where: { recipeId: recipe.id },
      select: { id: true },
    });
    return {
      recipeId: recipe.id,
      applicationId: standing.id,
      requires,
      steps: planned.plan.steps.map(({ key, outcome, reason }) => ({
        key,
        outcome: outcome === "exists" ? ("exists" as const) : ("skipped" as const),
        ...(reason ? { reason } : {}),
      })),
      credentials: [],
    };
  }
  const application = await openApplication(planned.prepared);
  const report: ApplyReport = {
    recipeId: recipe.id,
    applicationId: application.id,
    requires,
    steps: [],
    credentials: [],
  };
  const last = await prisma.recipeRecord.aggregate({
    where: { applicationId: application.id },
    _max: { position: true },
  });
  let position = (last._max.position ?? 0) + 1;
  const outcomes = new Map(planned.plan.steps.map((step) => [step.key, step]));
  const ranNow: string[] = [];

  for (const step of steps) {
    const planStep = outcomes.get(step.key)!;
    if (planStep.outcome === "exists" || planStep.outcome === "skipped") {
      report.steps.push({
        key: step.key,
        outcome: planStep.outcome,
        ...(planStep.reason ? { reason: planStep.reason } : {}),
      });
      continue;
    }
    const written: Written[] = [];
    // Planned as created, so its kind is one the vocabulary holds.
    const known = vocabulary.kinds.get(step.kind)!;
    const context = guardedContext(
      known,
      step.key,
      vocabulary,
      written,
      report.credentials,
      planned.prepared.texts.get(step.key) ?? {},
      planned.prepared.languages,
    );
    try {
      await asSystem(application.id, () => known.entry.apply(step.data, context));
    } catch (error) {
      const reason = describeError(error);
      // Whatever the step made before the refusal goes, so a re-run starts it
      // clean. What cannot be taken back is recorded, for `removeRecipe`.
      const left = await asSystem(application.id, () => takeBackStep(vocabulary, written));
      const rows = await ledgerRows(vocabulary, application.id, step.key, left, position);
      await prisma.$transaction([
        prisma.recipeRecord.createMany({ data: rows, skipDuplicates: true }),
        prisma.recipeApplication.update({
          where: { id: application.id },
          data: { status: "FAILED", failedStep: step.key, error: reason, finishedAt: new Date() },
        }),
      ]);
      await audit(AuditAction.RecipeFailed, application.id, {
        recipeId: recipe.id,
        version: recipe.version,
        step: step.key,
      });
      throw new RecipeFailedError(recipe.id, step.key, reason, report);
    }
    const rows = await ledgerRows(vocabulary, application.id, step.key, written, position);
    position += rows.length;
    // A row two steps changed keeps its first record: that one holds the
    // value from before the recipe.
    await prisma.$transaction([
      prisma.recipeRecord.createMany({ data: rows, skipDuplicates: true }),
      prisma.recipeApplication.update({
        where: { id: application.id },
        data: { appliedSteps: { push: step.key } },
      }),
    ]);
    ranNow.push(step.key);
    report.steps.push({ key: step.key, outcome: "created" });
  }

  // A later step may touch an earlier one's row (a translation joins its
  // original's group), so this run's rows are hashed again as the run leaves
  // them. Only this run's: an edit made between a failure and its resume is
  // an operator's, and is kept.
  const records = await prisma.recipeRecord.findMany({
    where: { applicationId: application.id, stepKey: { in: ranNow } },
    select: { id: true, model: true, recordId: true, contentHash: true },
  });
  for (const record of records) {
    const hash = await snapshotHash(vocabulary, record.model, record.recordId);
    if (hash !== record.contentHash) {
      await prisma.recipeRecord.update({ where: { id: record.id }, data: { contentHash: hash } });
    }
  }
  await prisma.recipeApplication.update({
    where: { id: application.id },
    data: { status: "APPLIED", finishedAt: new Date() },
  });
  await audit(AuditAction.RecipeApplied, application.id, {
    recipeId: recipe.id,
    version: recipe.version,
    steps: ranNow.length,
  });
  return report;
}

/** Every placeholder image some step's data names, wherever it sits in it. */
function placeholdersIn(data: unknown, found: Set<string>): void {
  if (Array.isArray(data)) for (const item of data) placeholdersIn(item, found);
  else if (data !== null && typeof data === "object") {
    const { asset } = data as { asset?: unknown };
    if (typeof asset === "string" && isPlaceholderAsset(asset)) found.add(asset);
    for (const value of Object.values(data)) placeholdersIn(value, found);
  }
}

/**
 * The images the steps to run will name, stored before the first of them
 * (#192). Storage is the one thing a recipe needs outside the database, and one
 * that does not work must refuse the recipe, not stop it half-way.
 */
async function storePlaceholders(nodes: readonly Planned[]): Promise<void> {
  const names = new Set<string>();
  for (const { plan, prepared } of nodes) {
    const toRun = new Set(plan.steps.filter((s) => s.outcome === "create").map((s) => s.key));
    for (const step of prepared.steps) if (toRun.has(step.key)) placeholdersIn(step.data, names);
  }
  for (const name of names) {
    try {
      await assetIdOf(name);
    } catch (error) {
      throw new RecipeRefusedError([describeError(error)]);
    }
  }
}

/**
 * Apply `recipe`, and before it whatever it requires. Refuses before writing
 * anything when the plan has a conflict, a blocked or an invalid step.
 */
export function applyRecipe(recipe: Recipe, options: ApplyOptions = {}): Promise<ApplyReport> {
  return exclusively(async () => {
    // Planned under the lock, so what it saw is still true when it writes.
    const planned = await planFor(recipe, options);
    if (planned.plan.refusals.length > 0) {
      throw new RecipeRefusedError(planned.plan.refusals, planned.plan);
    }
    const demo = { nodeEnv: options.nodeEnv ?? process.env.NODE_ENV, allowDemo: options.allowDemo };
    const every = (node: Planned): Planned[] => [node, ...node.requires.flatMap(every)];
    for (const node of every(planned)) assertDemoAllowed(node.prepared.recipe, demo);
    await storePlaceholders(every(planned));
    return execute(planned);
  });
}

// --- removing ------------------------------------------------------------------

type RecordRow = Awaited<ReturnType<typeof prisma.recipeRecord.findMany>>[number];

/** Take back one record, or say why it stays. */
async function takeBackRecord(
  spec: RecordSpec,
  record: RecordRow,
  removal: RemovalContext,
): Promise<{ kept: string } | { removed: true }> {
  const row = await spec.snapshot(record.recordId);
  if (row === null) return { removed: true };
  if (contentHash(row) !== record.contentHash) return { kept: "modified" };
  try {
    if (record.action === "UPDATED") {
      await takeBack(spec, "UPDATED", record.recordId, row, record.previous);
      return { removed: true };
    }
    const dependents = await spec.dependents?.(record.recordId, removal);
    if (dependents) return { kept: `in use: ${dependents}` };
    await takeBack(spec, "CREATED", record.recordId, row, null);
    return { removed: true };
  } catch (error) {
    return { kept: `refused: ${describeError(error)}` };
  }
}

/**
 * Take back what applying `recipeId` wrote, newest first, where it is still as
 * the recipe left it. A modified row becomes the operator's and leaves the
 * ledger; one in use or refused stays in it, so removing again retries it.
 */
export function removeRecipe(recipeId: string): Promise<RemoveReport> {
  return exclusively(() => removeUnderLock(recipeId));
}

async function removeUnderLock(recipeId: string): Promise<RemoveReport> {
  const application = await prisma.recipeApplication.findUnique({ where: { recipeId } });
  if (!application || application.status === "REMOVED") {
    throw new RecipeRefusedError([`${recipeId} is not applied`]);
  }
  const dependants = await prisma.recipeApplication.findMany({
    where: { requires: { has: recipeId }, status: { not: "REMOVED" } },
    select: { recipeId: true },
    orderBy: { recipeId: "asc" },
  });
  if (dependants.length > 0) {
    const names = dependants.map((row) => row.recipeId).join(", ");
    throw new RecipeRefusedError([`${recipeId} is required by ${names}; remove that first`]);
  }

  const records = await prisma.recipeRecord.findMany({
    where: { applicationId: application.id },
    orderBy: { position: "desc" },
  });
  // Every row is of a model a unit known here takes back, or nothing is
  // touched (D76.9). The owner of a row's parent is asked what hangs off it,
  // and knows nothing of a model no unit here declares: taking the parent
  // could take that row with it, or leave the ledger naming a row that is
  // gone. Terraform refuses a destroy the same way until the provider is back
  // (hashicorp/terraform#25908).
  const vocabulary = recipeVocabulary();
  const unknown = new Map<string, number>();
  for (const { model } of records) {
    if (!vocabulary.records.has(model)) unknown.set(model, (unknown.get(model) ?? 0) + 1);
  }
  if (unknown.size > 0) {
    const rows = [...unknown].map(([model, count]) => `${count} of ${model}`).join(", ");
    throw new RecipeRefusedError([
      `${recipeId} wrote rows (${rows}) of a model no unit this instance knows declares, so ` +
        "nothing was removed. Add back the module that declared it, remove the recipe, then " +
        "the module.",
    ]);
  }
  const ours = new Set(records.map((record) => `${record.model}:${record.recordId}`));
  const report: RemoveReport = {
    recipeId,
    applicationId: application.id,
    removed: [],
    kept: [],
    complete: false,
  };
  const leaveLedger: string[] = [];
  await asSystem(application.id, async () => {
    for (const record of records) {
      const outcome = await takeBackRecord(specOf(vocabulary, record.model), record, { ours });
      // Walked: a row hanging off an older one no longer counts as ours, so a
      // kept item keeps its menu.
      ours.delete(`${record.model}:${record.recordId}`);
      const named = { step: record.stepKey, model: record.model, id: record.recordId };
      if ("removed" in outcome) {
        report.removed.push(named);
        leaveLedger.push(record.id);
      } else {
        report.kept.push({ ...named, reason: outcome.kept });
        if (outcome.kept === "modified") leaveLedger.push(record.id);
      }
    }
  });

  await prisma.recipeRecord.deleteMany({ where: { id: { in: leaveLedger } } });
  const remaining = await prisma.recipeRecord.findMany({
    where: { applicationId: application.id },
    select: { stepKey: true },
    orderBy: { position: "asc" },
  });
  report.complete = remaining.length === 0;
  await prisma.recipeApplication.update({
    where: { id: application.id },
    data: report.complete
      ? { status: "REMOVED", appliedSteps: [], finishedAt: new Date() }
      : { appliedSteps: [...new Set(remaining.map((row) => row.stepKey))] },
  });
  await audit(AuditAction.RecipeRemoved, application.id, {
    recipeId,
    removed: report.removed.length,
    kept: report.kept.length,
  });
  return report;
}
