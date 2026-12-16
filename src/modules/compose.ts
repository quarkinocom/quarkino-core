import type { FastifyInstance } from "fastify";
import { featureGated } from "../plugins/require-feature.js";
import type { ModuleSelection } from "./selection.js";
import type { CompositionUnit, RouteGroup } from "./types.js";
import type { Composition } from "./composed.js";

/**
 * The app's routes and module lifecycles, composed from the manifests (M70
 * T70.4). What an instance serves is data now: the kernel's route groups,
 * then each enabled module's in dependency order, and nothing at all of a
 * module that is off — no route, no hook, no decorator, no rate-limit tier
 * (D-002 decision 5).
 *
 * Every group registers in a context of its own, as it did from the two route
 * indexes. The admin groups are handed to the kernel's `/admin` plugin, which
 * registers them INSIDE itself, under its step-up wall (D-002 decision 6: a
 * scope is a context, not a prefix).
 */

export interface OwnedGroup {
  readonly unit: CompositionUnit;
  readonly group: RouteGroup;
}

/** Which group declared a route, keyed by the route's `onRoute` options object. */
const ownerOfRoute = new WeakMap<object, OwnedGroup>();

/**
 * The group, and so the module, that declared a route. `route` is the options
 * object Fastify hands an `onRoute` hook. A route no group declared — the
 * API documentation, the CORS preflight — has none.
 */
export function groupOfRoute(route: object): OwnedGroup | undefined {
  return ownerOfRoute.get(route);
}

/**
 * The first segment of a path, lower-cased: the word a route takes at the
 * root. None for the root itself, or a path that begins with a parameter or a
 * wildcard, which takes no word of its own.
 */
export function rootSegment(path: string): string | undefined {
  const first = path.split("/").find((segment) => segment !== "");
  if (first === undefined || /^[:{*]/.test(first)) return undefined;
  return first.toLowerCase();
}

/**
 * The words the units' route groups take at the root, as declared (#1380): an
 * admin group's is `admin`, the context it registers in; a public or `me`
 * group's is its prefix's first segment. Read from every unit the process
 * KNOWS, enabled or not, so a word is held while its module is off and is
 * free when the module is turned on. A group with no prefix declares its own
 * paths and is read where it registers (`buildApp`'s `onRoute`).
 */
export function rootSegmentsOf(units: readonly CompositionUnit[]): Set<string> {
  const segments = new Set<string>();
  for (const unit of units) {
    for (const group of unit.routes) {
      const segment = group.scope === "admin" ? "admin" : rootSegment(group.prefix ?? "");
      if (segment !== undefined) segments.add(segment);
    }
  }
  return segments;
}

/** The selection's route groups, kernel first, then each module in dependency order. */
export function groupsOf(selection: ModuleSelection): OwnedGroup[] {
  return selection.units.flatMap((unit) => unit.routes.map((group) => ({ unit, group })));
}

/**
 * One group, in a context of its own. The context records the owner of every
 * route declared beneath it (an `onRoute` hook reaches the contexts inside
 * it), then registers the group exactly as the indexes did: behind its
 * feature gate when it has one, under its prefix when it has one.
 */
export async function registerGroup(parent: FastifyInstance, owned: OwnedGroup): Promise<void> {
  const { group } = owned;
  const plugin = group.feature ? featureGated(group.feature, group.plugin) : group.plugin;
  await parent.register(async function moduleRouteGroup(instance) {
    instance.addHook("onRoute", (route) => {
      ownerOfRoute.set(route, owned);
    });
    await instance.register(plugin, group.prefix === undefined ? {} : { prefix: group.prefix });
  });
}

/** Register every group of the selection that lives at the root: `public` and `me`. */
export async function composeRootGroups(
  app: FastifyInstance,
  selection: ModuleSelection,
): Promise<void> {
  for (const owned of groupsOf(selection)) {
    if (owned.group.scope === "public" || owned.group.scope === "me") {
      await registerGroup(app, owned);
    }
  }
}

/**
 * Run each enabled unit's lifecycle on the app's own hooks. A module that is
 * off has none registered, so its timers never start. Given a composition,
 * `verify` runs first, at `onReady`, against it: a refusal fails `ready()`, and
 * the app never serves.
 */
export function composeLifecycles(
  app: FastifyInstance,
  selection: ModuleSelection,
  verifyAgainst?: Composition,
): void {
  for (const unit of selection.units) {
    const lifecycle = unit.lifecycle;
    if (!lifecycle) continue;
    const composition = verifyAgainst;
    if (lifecycle.verify && composition) {
      app.addHook("onReady", async () => {
        await lifecycle.verify?.(composition);
      });
    }
    if (lifecycle.onReady) {
      app.addHook("onReady", async () => {
        await lifecycle.onReady?.(app);
      });
    }
    if (lifecycle.onClose) {
      app.addHook("onClose", async () => {
        await lifecycle.onClose?.(app);
      });
    }
  }
}
