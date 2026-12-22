import { composedMap } from "../../modules/composed.js";
import { capabilitiesHoldPermission } from "../authz/permission-resolver.js";
import { CAPABILITIES, type AnyCapability } from "../authz/capabilities.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * The bulk actions here (M72 T72.2, M76 D76.4). Which ones an instance offers
 * is its modules': each is contributed by the manifest of the module owning
 * its resource, so a label action on orders is commerce's and one on users the
 * kernel's, and the kernel lists none of them. A resource's actions answer in
 * composition order: the kernel's, then each module's, in dependency order.
 */
const keyOf = (resource: string, action: string): string => `${resource}:${action}`;

/** The key a bulk action is registered, and composed, under. */
export const bulkActionKey = (def: BulkActionDefinition): string => keyOf(def.resource, def.action);

function buildRegistry(
  actions: readonly BulkActionDefinition[],
): Map<string, BulkActionDefinition> {
  const map = new Map<string, BulkActionDefinition>();
  for (const def of actions) {
    const key = keyOf(def.resource, def.action);
    if (map.has(key)) throw new Error(`Duplicate bulk action registered: "${key}"`);
    if (!CAPABILITIES.includes(def.capability)) {
      throw new Error(`Bulk action "${key}" references an unknown capability: "${def.capability}"`);
    }
    map.set(key, def);
  }
  return map;
}

const REGISTRY = composedMap("bulkActions", buildRegistry);

export function getBulkAction(resource: string, action: string): BulkActionDefinition | undefined {
  return REGISTRY.get(keyOf(resource, action));
}

/** All actions registered for a resource (unfiltered). */
export function bulkActionsForResource(resource: string): BulkActionDefinition[] {
  return [...REGISTRY.values()].filter((def) => def.resource === resource);
}

/** Whether a capability set may run one action: its capability, or the route's permission. */
export function bulkActionAllowed(
  capabilities: ReadonlySet<AnyCapability>,
  def: BulkActionDefinition,
): boolean {
  return (
    capabilities.has(def.capability) ||
    (def.permission !== undefined && capabilitiesHoldPermission(capabilities, def.permission))
  );
}

/** The actions for a resource the admin holding `capabilities` may run. */
export function bulkActionsForAdmin(
  resource: string,
  capabilities: readonly AnyCapability[],
): BulkActionDefinition[] {
  const allowed = new Set(capabilities);
  return bulkActionsForResource(resource).filter((def) => bulkActionAllowed(allowed, def));
}

/** Test seam — build a registry from arbitrary actions to assert the guards. */
export { buildRegistry as buildBulkRegistryForTests };
