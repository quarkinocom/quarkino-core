import {
  assertAcyclic,
  assertKnownDependencies,
  dependencyOrder,
  indexUniquely,
} from "../lib/registry/dependency-graph.js";
import { buildReferenceRegistry } from "../data/reference/registry.js";
import { KERNEL_ID } from "./define.js";
import type {
  CompositionUnit,
  KernelDefinition,
  ModuleDefinition,
  RouteGroup,
  RoutePlugin,
} from "./types.js";

/**
 * The kernel and the modules, validated as one set and frozen (M70 T70.2).
 *
 * `defineModule` checks what one manifest can know about itself. This checks
 * what only the whole set can: that ids are unique, dependencies exist and do
 * not loop (the feature registry's three guards, shared through
 * `lib/registry/dependency-graph.ts`), and that everything a manifest claims —
 * a feature, a route plugin, a queue, a schedule, a job on another's queue —
 * is claimed by exactly one unit. Every refusal names both claimants, so the
 * fix is in the message.
 *
 * A route PREFIX may be shared, and is: `/me` holds groups of the kernel, of
 * commerce and of engagement, `/content` of content and engagement, `/webhooks`
 * of the kernel and commerce. What may not be shared is a route PLUGIN — one
 * plugin in two groups is the same routes registered twice, which Fastify does
 * not report when the prefixes differ (#1148 AC6).
 */

export interface ModuleRegistry {
  kernel: KernelDefinition;
  /** Every module, each after the modules it depends on. */
  modules: readonly ModuleDefinition[];
  /** The kernel, then `modules`. */
  units: readonly CompositionUnit[];
  get(id: string): CompositionUnit | undefined;
}

function describeGroup(unit: CompositionUnit, group: RouteGroup): string {
  return `"${unit.id}" (${group.scope} ${group.prefix ?? "(no prefix)"})`;
}

function pluginName(plugin: RoutePlugin): string {
  return plugin.name || "an anonymous plugin";
}

/** Every unit `id` may rely on: itself, the kernel, and its dependencies, transitively. */
function reachable(id: string, byId: ReadonlyMap<string, CompositionUnit>): Set<string> {
  const out = new Set<string>([id, KERNEL_ID]);
  const stack = [id];
  while (stack.length > 0) {
    for (const dep of byId.get(stack.pop()!)?.dependsOn ?? []) {
      if (!out.has(dep)) {
        out.add(dep);
        stack.push(dep);
      }
    }
  }
  return out;
}

export function buildModuleRegistry(
  kernel: KernelDefinition,
  modules: readonly ModuleDefinition[],
): ModuleRegistry {
  // The kernel is in the map so that nothing may claim its id, and so its
  // features and routes are counted for single ownership like any module's.
  const byId = indexUniquely<CompositionUnit>(
    [kernel, ...modules],
    (unit) => unit.id,
    (id, first, second) =>
      new Error(
        `Duplicate module id "${id}": "${first.label}" and "${second.label}" both claim it.`,
      ),
  );
  assertKnownDependencies(
    byId,
    (id, dep) => new Error(`Module "${id}" depends on an unknown module: "${dep}"`),
  );
  assertAcyclic(byId, (path) => new Error(`Module dependency cycle detected: ${path.join(" → ")}`));

  const featureOwner = new Map<string, string>();
  for (const unit of byId.values()) {
    for (const feature of unit.features) {
      const owner = featureOwner.get(feature.key);
      if (owner !== undefined) {
        throw new Error(`Feature "${feature.key}" is owned by both "${owner}" and "${unit.id}".`);
      }
      featureOwner.set(feature.key, unit.id);
    }
  }

  const pluginOwner = new Map<RoutePlugin, string>();
  const queueOwner = new Map<string, string>();
  const scheduleOwner = new Map<string, string>();
  const jobOwner = new Map<string, string>();
  const commandOwner = new Map<string, string>();
  for (const unit of byId.values()) {
    const mayUse = reachable(unit.id, byId);

    for (const group of unit.routes) {
      const claimed = pluginOwner.get(group.plugin);
      const here = describeGroup(unit, group);
      if (claimed !== undefined) {
        throw new Error(
          `Route plugin ${pluginName(group.plugin)} is claimed twice: by ${claimed} and by ${here}. ` +
            "One plugin in two groups registers its routes twice.",
        );
      }
      pluginOwner.set(group.plugin, here);

      if (group.feature !== undefined) {
        const owner = featureOwner.get(group.feature);
        if (owner === undefined) {
          throw new Error(`${here} is gated on "${group.feature}", which no unit declares.`);
        }
        if (!mayUse.has(owner)) {
          throw new Error(
            `${here} is gated on "${group.feature}", a feature of "${owner}", which ` +
              `"${unit.id}" does not depend on.`,
          );
        }
      }
    }

    for (const feature of unit.features) {
      for (const dep of feature.dependsOn ?? []) {
        const owner = featureOwner.get(dep);
        if (owner !== undefined && !mayUse.has(owner)) {
          throw new Error(
            `Feature "${feature.key}" of "${unit.id}" depends on "${dep}", a feature of ` +
              `"${owner}", which "${unit.id}" does not depend on.`,
          );
        }
      }
    }

    for (const command of unit.commands ?? []) {
      const owner = commandOwner.get(command.name);
      if (owner !== undefined) {
        throw new Error(
          `The command "${command.name}" is declared twice: by "${owner}" and by "${unit.id}".`,
        );
      }
      commandOwner.set(command.name, unit.id);
    }

    for (const worker of unit.workers) {
      const owner = queueOwner.get(worker.queue);
      if (owner !== undefined) {
        throw new Error(`Queue "${worker.queue}" has two workers: "${owner}" and "${unit.id}".`);
      }
      queueOwner.set(worker.queue, unit.id);
    }

    // A schedule serves, and an event belongs to, a feature its own unit, one
    // it depends on, or the kernel declares: the ones that exist wherever it
    // runs (M72 T72.9). An event's feature that is a function of its context
    // is read at send, and answers for itself there.
    const reachableFeature = (feature: string, subject: string) => {
      const owner = featureOwner.get(feature);
      if (owner === undefined || !mayUse.has(owner)) {
        throw new Error(
          `${subject} of "${unit.id}" serves "${feature}", which ` +
            (owner === undefined
              ? "no unit declares."
              : `is a feature of "${owner}", which "${unit.id}" does not depend on.`),
        );
      }
    };
    for (const event of unit.contributes.notificationEvents ?? []) {
      if (typeof event.feature === "string") {
        reachableFeature(event.feature, `Notification event "${event.key}"`);
      }
    }

    for (const schedule of unit.schedules) {
      if (schedule.feature !== undefined) {
        reachableFeature(schedule.feature, `Schedule "${schedule.key}"`);
      }
      const key = `${schedule.queue}/${schedule.key}`;
      const owner = scheduleOwner.get(key);
      if (owner !== undefined) {
        throw new Error(
          `Schedule "${schedule.key}" on queue "${schedule.queue}" is claimed by both ` +
            `"${owner}" and "${unit.id}".`,
        );
      }
      scheduleOwner.set(key, unit.id);
    }

    for (const job of unit.jobs) {
      const key = `${job.queue}/${job.name}`;
      const owner = jobOwner.get(key);
      if (owner !== undefined) {
        throw new Error(
          `Job "${job.name}" on queue "${job.queue}" is claimed by both "${owner}" and "${unit.id}".`,
        );
      }
      jobOwner.set(key, unit.id);
    }
  }

  // A job rides a queue some unit's worker consumes, and one the job's unit
  // may rely on (M76 T76.2): the kernel's, or a dependency's. Checked after
  // every worker is known, since the kernel need not come first here.
  for (const unit of byId.values()) {
    const mayUse = reachable(unit.id, byId);
    for (const job of unit.jobs) {
      const worker = queueOwner.get(job.queue);
      if (worker === undefined || !mayUse.has(worker)) {
        throw new Error(
          `Job "${job.name}" of "${unit.id}" rides queue "${job.queue}", which ` +
            (worker === undefined
              ? "no unit's worker consumes."
              : `"${worker}" consumes, and "${unit.id}" does not depend on "${worker}".`),
        );
      }
    }
  }

  const moduleById = new Map(modules.map((module) => [module.id, module] as const));
  const ordered = Object.freeze(dependencyOrder(moduleById).map((id) => moduleById.get(id)!));
  const units: readonly CompositionUnit[] = Object.freeze([kernel, ...ordered]);
  // Validated here, with everything else a manifest declares, so a broken
  // definition fails at load rather than halfway through an upgrade (T71.2).
  buildReferenceRegistry(units);
  return Object.freeze({
    kernel,
    modules: ordered,
    units,
    get: (id: string) => byId.get(id),
  });
}
