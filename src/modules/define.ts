import type { Contributions } from "./contributions.js";
import type {
  CompositionUnit,
  KernelDefinition,
  ModuleDefinition,
  ModuleInput,
  RouteScope,
} from "./types.js";

/** Module ids are one snake_case token, like feature keys: `content`, `commerce`. */
const ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const SCOPES: readonly RouteScope[] = ["public", "me", "admin", "service"];
/** `/orders`, `/i18n/translation-memory`: lower-case segments, no trailing slash. */
const PREFIX_PATTERN = /^(\/[a-z0-9][a-z0-9-]*)+$/;

/** `chat:webhook:set`: at least two words, the first saying whose command it is. */
const COMMAND_NAME = /^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)+$/;

export const KERNEL_ID = "kernel";

/**
 * Freeze the manifest and every list and entry in it, so nothing can change a
 * module after the registry has validated it (T70.2 AC6). The plugins, worker
 * starters and feature definitions it points at are not frozen here: they are
 * the code's own objects (features are frozen by `defineFeature`).
 */
function freezeUnit<T extends CompositionUnit>(unit: T): T {
  for (const list of [
    unit.dependsOn,
    unit.brings,
    unit.features,
    unit.routes,
    unit.workers,
    unit.schedules,
    unit.jobs,
    unit.errorKeys,
  ]) {
    for (const entry of list) if (typeof entry === "object") Object.freeze(entry);
    Object.freeze(list);
  }
  if (unit.lifecycle) Object.freeze(unit.lifecycle);
  // Each list was copied and frozen by `copyContributions`.
  Object.freeze(unit.contributes);
  return Object.freeze(unit);
}

/**
 * The contributions, with every list copied and frozen so the caller's array
 * cannot change them later. Which slot a key names is checked where the units
 * are composed (M76 D76.8): a module declares the slots of its own domain, so
 * a manifest alone cannot know them. A key no unit known there declares, a
 * manifest written against a later core or a typo, is refused rather than
 * contributing nothing and saying nothing.
 */
function copyContributions(contributes: Contributions | undefined, what: string): Contributions {
  const out: Record<string, readonly unknown[]> = {};
  for (const [slot, list] of Object.entries(contributes ?? {})) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      throw new Error(`${what} contributes to "${slot}" something that is not a list.`);
    }
    out[slot] = Object.freeze([...(list as readonly unknown[])]);
  }
  return out;
}

/** The checks one manifest can make about itself, with nothing else loaded. */
function validateUnit(unit: CompositionUnit, what: string): void {
  if (!unit.label.trim()) throw new Error(`${what} needs a label.`);
  if (!unit.description.trim()) throw new Error(`${what} needs a description.`);

  const deps = new Set<string>();
  for (const dep of unit.dependsOn) {
    if (dep === unit.id) throw new Error(`${what} depends on itself.`);
    if (dep === KERNEL_ID) {
      throw new Error(`${what} names "${KERNEL_ID}" in dependsOn; every module has the kernel.`);
    }
    if (deps.has(dep)) throw new Error(`${what} lists "${dep}" in dependsOn twice.`);
    deps.add(dep);
  }
  for (const dep of unit.brings) {
    if (!deps.has(dep)) {
      throw new Error(
        `${what} brings "${dep}", which it does not depend on. \`brings\` names the ` +
          "dependencies that come with the module when a selection leaves them out.",
      );
    }
  }

  for (const group of unit.routes) {
    if (!SCOPES.includes(group.scope)) {
      throw new Error(`${what} has a route group in an unknown scope: "${String(group.scope)}".`);
    }
    if (typeof group.plugin !== "function") {
      throw new Error(
        `${what} has a route group with no plugin (prefix ${group.prefix ?? "none"}).`,
      );
    }
    if (group.scope === "me" && !(group.prefix === "/me" || group.prefix?.startsWith("/me/"))) {
      throw new Error(
        `${what} has a "me" route group under "${group.prefix ?? "no prefix"}": the account's own ` +
          'routes live under "/me".',
      );
    }
    if (
      group.scope !== "admin" &&
      (group.prefix === "/admin" || group.prefix?.startsWith("/admin/"))
    ) {
      // Spike S3 (D-002 decision 6): such a group produces the same OpenAPI
      // document and the same counts as an admin one, and none of the step-up
      // wall the admin context carries. Refused where it is written.
      throw new Error(
        `${what} has a ${group.scope} route group under "${group.prefix}": back-office routes ` +
          'belong in the "admin" scope, with a prefix relative to /admin, where the step-up ' +
          "wall is.",
      );
    }
    if (group.prefix !== undefined && !PREFIX_PATTERN.test(group.prefix)) {
      throw new Error(
        `${what} has a route prefix "${group.prefix}": it must start with "/", use lower-case ` +
          "segments, and not end with one.",
      );
    }
  }

  // A command is what an operator types (M81 T81.16): `noun:verb` words, said
  // once in its unit, with a usage line that begins with it.
  const commands = new Set<string>();
  for (const command of unit.commands ?? []) {
    if (!COMMAND_NAME.test(command.name) || commands.has(command.name)) {
      throw new Error(
        `${what} has a command "${command.name}": a command is lower-case words joined by ":" ` +
          "(`chat:webhook:set`), named once.",
      );
    }
    commands.add(command.name);
    if (!command.usage.startsWith(command.name) || typeof command.load !== "function") {
      throw new Error(
        `${what}'s command "${command.name}" needs a usage line that begins with its name, ` +
          "and a `load` that answers the command.",
      );
    }
  }

  // Every schedule answers whether a switch stops it (M72 T72.9): the feature
  // it serves, or why it runs regardless. There is no default, because a
  // default is a decision nobody made.
  for (const schedule of unit.schedules) {
    const serves = typeof schedule.feature === "string" && schedule.feature.trim() !== "";
    const always = typeof schedule.alwaysRuns === "string" && schedule.alwaysRuns.trim() !== "";
    if (serves === always) {
      throw new Error(
        `${what}'s schedule "${schedule.key}" declares ${serves ? "both" : "neither"} a ` +
          "`feature` and `alwaysRuns`: it names the feature it serves, so a run returns while " +
          "that feature is off, or says why it runs whatever the switches say.",
      );
    }
  }

  // A job on another unit's queue (M76 T76.2) is found by its queue and name,
  // and run by that queue's worker; one on the unit's own queue is its own
  // worker's to run, and a handler for it would never be asked.
  const ownQueues = new Set(unit.workers.map((worker) => worker.queue));
  for (const job of unit.jobs) {
    if (!job.queue?.trim() || !job.name?.trim() || typeof job.run !== "function") {
      throw new Error(`${what} declares a job without a queue, a name or a run function.`);
    }
    if (ownQueues.has(job.queue)) {
      throw new Error(
        `${what} declares the job "${job.name}" on its own queue "${job.queue}": its own ` +
          "worker runs it, so the handler would never be asked.",
      );
    }
  }
}

/**
 * Validate and freeze one module manifest (T70.2). A mistake fails when the
 * manifest is loaded, never on a request — the rule `defineFeature` set.
 * What needs the other manifests (a duplicate id, an unknown dependency, a key
 * owned twice) is the registry's to check.
 */
export function defineModule(input: ModuleInput): ModuleDefinition {
  if (!ID_PATTERN.test(input.id)) {
    throw new Error(`Module id must be snake_case: "${input.id}"`);
  }
  if (input.id === KERNEL_ID) {
    throw new Error(`"${KERNEL_ID}" is not a module id: the kernel is defined by defineKernel.`);
  }
  const unit: ModuleDefinition = {
    id: input.id,
    label: input.label,
    description: input.description,
    dependsOn: [...(input.dependsOn ?? [])],
    brings: [...(input.brings ?? [])],
    ...(input.optIn ? { optIn: true } : {}),
    features: [...(input.features ?? [])],
    routes: (input.routes ?? []).map((group) => ({ ...group })),
    workers: (input.workers ?? []).map((worker) => ({ ...worker })),
    schedules: (input.schedules ?? []).map((schedule) => ({ ...schedule })),
    jobs: (input.jobs ?? []).map((job) => ({ ...job })),
    ...(input.commands?.length
      ? { commands: Object.freeze(input.commands.map((command) => Object.freeze({ ...command }))) }
      : {}),
    ...(input.lifecycle ? { lifecycle: { ...input.lifecycle } } : {}),
    errorKeys: [...(input.errorKeys ?? [])],
    contributes: copyContributions(input.contributes, `Module "${input.id}"`),
  };
  validateUnit(unit, `Module "${unit.id}"`);
  return freezeUnit(unit);
}

/** The kernel's manifest: the same shape, no id to choose, no dependencies. */
export function defineKernel(
  input: Omit<ModuleInput, "id" | "dependsOn" | "optIn" | "commands" | "errorKeys">,
): KernelDefinition {
  const unit: KernelDefinition = {
    id: KERNEL_ID,
    label: input.label,
    description: input.description,
    dependsOn: [],
    brings: [],
    features: [...(input.features ?? [])],
    routes: (input.routes ?? []).map((group) => ({ ...group })),
    workers: (input.workers ?? []).map((worker) => ({ ...worker })),
    schedules: (input.schedules ?? []).map((schedule) => ({ ...schedule })),
    jobs: (input.jobs ?? []).map((job) => ({ ...job })),
    ...(input.lifecycle ? { lifecycle: { ...input.lifecycle } } : {}),
    // The kernel's keys are the core's list, which every instance publishes.
    errorKeys: [],
    contributes: copyContributions(input.contributes, "The kernel"),
  };
  validateUnit(unit, "The kernel");
  return freezeUnit(unit);
}
