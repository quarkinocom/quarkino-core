import { MODULES } from "./index.js";
import { buildModuleRegistry, type ModuleRegistry } from "./registry.js";
import type { FeatureDefinition } from "../services/features/types.js";
import type { CompositionUnit, KernelDefinition, ModuleDefinition } from "./types.js";
import { buildInfo, type BuildInfo } from "../version.js";

/**
 * Which modules an instance runs (M70 T70.3, D70.2).
 *
 * Decided at install time by `QUARKINO_MODULES`, a comma-separated list of
 * module ids. Unset means every first-party module but the ones an instance
 * has only by naming them (`optIn`, M81 T81.16). The kernel is always present
 * and never named. The API and the worker call the same resolver, so
 * the two processes cannot disagree about what "the same value" means.
 *
 * Every refusal says how to fix it, and a dependency is never added silently:
 * an operator who wrote `commerce` is told that commerce needs content and
 * shown the value to set, rather than handed a content module nobody asked
 * for. Changing the set is an operator act: edit the variable, restart the API
 * and the worker, and run `quarkino upgrade` (M74), which syncs what a newly
 * enabled module needs.
 */

export const MODULES_VARIABLE = "QUARKINO_MODULES";

export interface ModuleSelection {
  readonly kernel: KernelDefinition;
  /** The enabled modules' ids, each after the modules it depends on. */
  readonly ids: readonly string[];
  /**
   * The ones among `ids` that were not named: each is a dependency a named
   * module brings with it (`brings`, M80 T80.2).
   */
  readonly implied: readonly string[];
  readonly modules: readonly ModuleDefinition[];
  /** The kernel, then `modules`: everything this app composes. */
  readonly units: readonly CompositionUnit[];
  /**
   * The modules the core has and this instance does not run. The worker
   * removes what they left in Redis (T70.5): a job scheduler outlives the
   * process that installed it.
   */
  readonly disabled: readonly ModuleDefinition[];
  /**
   * Every unit this selection was chosen from, enabled or not: the kernel,
   * then every module in dependency order (M76 D76.4). What "every entry the
   * core defines, running here or not" is read from, where no registry keeps
   * a list of its own.
   */
  readonly known: readonly CompositionUnit[];
  /** The features of `units`: the ones that exist where this selection runs (T70.6). */
  readonly features: readonly FeatureDefinition[];
}

/**
 * What a caller in code may pass: every first-party module, or a list naming
 * modules by id or by definition. A definition the core does not have — a
 * test's fixture module, later a project's own (M77) — is validated with the
 * first-party set before anything is selected.
 */
export type ModuleChoice = "all" | readonly (string | ModuleDefinition)[];

interface Source {
  /** How to write the fix, in the vocabulary of where the value came from. */
  fix(ids: readonly string[]): string;
  name: string;
}

const FROM_ENV: Source = {
  name: MODULES_VARIABLE,
  fix: (ids) => `set ${MODULES_VARIABLE}=${ids.join(",")}`,
};
const FROM_CODE: Source = {
  name: "modules",
  fix: (ids) => `pass modules: [${ids.map((id) => `"${id}"`).join(", ")}]`,
};

function select(
  requested: readonly string[],
  registry: ModuleRegistry,
  source: Source,
): ModuleSelection {
  const available = registry.modules;
  const byId = new Map(available.map((module) => [module.id, module] as const));
  const known = [...byId.keys()].sort();
  const wanted = [...new Set(requested.map((id) => id.trim().toLowerCase()).filter(Boolean))];

  if (wanted.includes("kernel")) {
    throw new Error(
      `${source.name} names "kernel", which is not a module: it is always present. ` +
        `List only modules: ${known.join(", ")}.`,
    );
  }
  const unknown = wanted.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `${source.name} names ${unknown.length === 1 ? "an unknown module" : "unknown modules"}: ` +
        `${unknown.join(", ")}. The modules this core has are: ${known.join(", ")}.`,
    );
  }

  // Every direct dependency must be named. Report each gap, and suggest the
  // whole closure, so one fix is enough.
  const gaps: string[] = [];
  const closure = new Set(wanted);
  const stack = [...wanted];
  while (stack.length > 0) {
    for (const dep of byId.get(stack.pop()!)!.dependsOn) {
      if (!closure.has(dep)) {
        closure.add(dep);
        stack.push(dep);
      }
    }
  }
  for (const id of wanted) {
    const module = byId.get(id)!;
    // A dependency the module brings comes with it (M80 T80.2); every other one
    // is named, so that what runs is what was written.
    const missing = module.dependsOn.filter(
      (dep) => !wanted.includes(dep) && !module.brings.includes(dep),
    );
    if (missing.length > 0) gaps.push(`${id} requires ${missing.join(" and ")}`);
  }
  // `available` is in dependency order (the registry's), so filtering it keeps that order.
  const ordered = available.filter((module) => closure.has(module.id));
  if (gaps.length > 0) {
    throw new Error(`${gaps.join("; ")} — ${source.fix(ordered.map((module) => module.id))}`);
  }
  const units = Object.freeze([registry.kernel, ...ordered]);
  return Object.freeze({
    kernel: registry.kernel,
    ids: Object.freeze(ordered.map((module) => module.id)),
    implied: Object.freeze(ordered.map((module) => module.id).filter((id) => !wanted.includes(id))),
    modules: Object.freeze(ordered),
    units,
    disabled: Object.freeze(available.filter((module) => !closure.has(module.id))),
    known: Object.freeze([registry.kernel, ...available]),
    features: Object.freeze(units.flatMap((unit) => unit.features)),
  });
}

/** The modules an instance runs when `QUARKINO_MODULES` is unset: every one that is not opt-in. */
export function defaultModuleIds(registry: ModuleRegistry = MODULES): string[] {
  return registry.modules.filter((module) => !module.optIn).map((module) => module.id);
}

/**
 * The selection an environment variable describes. `raw` unset or blank means
 * every module that is not opt-in: a stack or a Compose file that hands the
 * variable on hands on an empty text where the operator set none. A list that
 * names nothing (`,`) is a mistake, and refused. Whitespace, letter case and
 * repetition are not meaning: `" Content , content "` is `content`.
 */
export function resolveModuleSelection(
  raw: string | undefined,
  registry: ModuleRegistry = MODULES,
): ModuleSelection {
  // What an instance runs when it says nothing: every module that is not
  // opt-in. An opt-in module is one an operator writes down (M81 T81.16).
  const every = defaultModuleIds(registry);
  if (raw === undefined || raw.trim() === "") return select(every, registry, FROM_ENV);
  const requested = raw.split(",");
  if (requested.every((id) => id.trim() === "")) {
    throw new Error(
      `${MODULES_VARIABLE} is set but names no module. Unset it to run the default modules, or ` +
        `list the ones this instance runs: ${every.join(",")}.`,
    );
  }
  return select(requested, registry, FROM_ENV);
}

/** The selection code asks for: `buildApp({ modules })`, the generators' `"all"`. */
export function selectModules(
  choice: ModuleChoice,
  registry: ModuleRegistry = MODULES,
): ModuleSelection {
  if (choice === "all") {
    return select(
      registry.modules.map((module) => module.id),
      registry,
      FROM_CODE,
    );
  }
  if (choice.length === 0) {
    throw new Error('modules names no module. Pass "all", or the modules this app runs.');
  }
  const known = new Set<ModuleDefinition>(registry.modules);
  const added = choice.filter(
    (entry): entry is ModuleDefinition => typeof entry !== "string" && !known.has(entry),
  );
  // A module the core does not have joins the set before selection, so every
  // guard the registry keeps — a duplicate id, a plugin or a queue claimed
  // twice — holds for it too.
  const widened =
    added.length === 0
      ? registry
      : buildModuleRegistry(registry.kernel, [...registry.modules, ...added]);
  return select(
    choice.map((entry) => (typeof entry === "string" ? entry : entry.id)),
    widened,
    FROM_CODE,
  );
}

/**
 * The selection a caller that runs outside the app means: what it names, or
 * what `QUARKINO_MODULES` selects, as at boot. The reference sync and the
 * recipe engine both take one this way.
 */
export function moduleSelectionFor(
  modules: ModuleChoice | ModuleSelection | undefined,
): ModuleSelection {
  if (modules === undefined) return resolveModuleSelection(process.env[MODULES_VARIABLE]);
  if (typeof modules === "string" || Array.isArray(modules)) {
    return selectModules(modules as ModuleChoice);
  }
  return modules as ModuleSelection;
}

/**
 * The one boot line both processes write, so the two can be compared: what
 * they run (M74 T74.5) and which modules.
 */
export function logModuleSelection(
  log: { info(object: object, message: string): void },
  selection: ModuleSelection,
  build: BuildInfo = buildInfo(),
): void {
  log.info(
    { version: build.version, commit: build.commit, modules: selection.ids },
    `version=${build.version} commit=${build.commit.slice(0, 12)} modules=[${selection.ids.join(",")}]`,
  );
  if (selection.implied.length > 0) {
    log.info(
      { modules: selection.implied },
      `enabled by dependency, not named: ${selection.implied.join(", ")}. ` +
        `Name them in ${MODULES_VARIABLE} to make the list say what runs.`,
    );
  }
}
