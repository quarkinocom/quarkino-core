import { composedMap } from "../../../modules/composed.js";
import {
  defineNotificationEvent,
  type NotificationEventDefinition,
  type ResolvedNotificationEventDefinition,
} from "./define.js";

/**
 * The event registry. Building the map enforces a hard uniqueness guard so two
 * events can never share a key.
 *
 * Which events an instance sends is its units' (M72 T72.3): each is contributed
 * by the manifest of the unit that sends it, and the registry holds the ones
 * the answering app composed, in composition order. The kernel keeps no list
 * of them (M76 D76.4): where nothing is composed a lookup is refused by name,
 * and "every event the core defines, running here or not" is read from the
 * units the composition knows. The kernel's reference data keeps a row for
 * every one of them, enabled here or not: a stored key of a disabled module is
 * kept, never deleted.
 */
function buildRegistry(
  definitions: readonly NotificationEventDefinition[],
): Map<string, ResolvedNotificationEventDefinition> {
  const map = new Map<string, ResolvedNotificationEventDefinition>();
  for (const def of definitions) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate notification event key registered: "${def.key}"`);
    }
    // Re-run the definition guard here as well as at the call site (M41 T41.1a).
    // It is idempotent — normalising an already-normalised channel list to its
    // kinds is a no-op — and it means a definition that reached this array
    // WITHOUT going through `defineNotificationEvent` is still validated. A
    // registry that trusts its inputs is a registry with an unclassified event
    // in it.
    map.set(def.key, defineNotificationEvent(def));
  }
  return map;
}

const REGISTRY = composedMap("notificationEvents", buildRegistry);

/** Every event composed where this runs, in composition order. */
export function allNotificationEvents(): readonly ResolvedNotificationEventDefinition[] {
  return REGISTRY.values();
}

/**
 * The keys of the events the core defines and this instance does not run: a
 * disabled module's (M72 T72.3). Their rows, routes, templates and every
 * preference naming them are kept; the operator's catalogue does not list
 * them, and a read by key answers as for a key that does not exist.
 */
export function eventKeysNotComposed(): readonly string[] {
  const held = new Set(REGISTRY.keys());
  return Object.freeze(
    everyNotificationEvent()
      .map((def) => def.key)
      .filter((key) => !held.has(key)),
  );
}

/**
 * What the kernel's reference data mirrors (M72 T72.3): every event the core
 * defines, enabled here or not, so a disabled module's rows are kept; and each
 * event a module outside the core contributes where the sync runs, so its
 * rows, routes and templates exist and `notify()` sends it.
 */
export function mirroredNotificationEvents(): readonly ResolvedNotificationEventDefinition[] {
  const every = everyNotificationEvent();
  const known = new Set(every.map((def) => def.key));
  return [...every, ...allNotificationEvents().filter((def) => !known.has(def.key))];
}

/**
 * Every event the core defines, enabled here or not: the events of every unit
 * the composition knows, in composition order.
 */
export function everyNotificationEvent(): readonly ResolvedNotificationEventDefinition[] {
  return REGISTRY.definedValues();
}

export function getEventDefinition(key: string): ResolvedNotificationEventDefinition | undefined {
  return REGISTRY.get(key);
}

export function hasEventDefinition(key: string): boolean {
  return REGISTRY.has(key);
}

/** Test seam — build a registry from arbitrary defs to assert the dup guard. */
export { buildRegistry as buildRegistryForTests };
