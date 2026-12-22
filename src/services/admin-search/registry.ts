import { composedMap } from "../../modules/composed.js";
import { capabilitiesHoldPermission } from "../authz/permission-resolver.js";
import { CAPABILITIES, type AnyCapability } from "../authz/capabilities.js";
import type { AdminSearchProviderDefinition } from "./types.js";

/**
 * The admin search providers here (M72 T72.2, M76 D76.4). Which ones an
 * instance searches is its modules': each `*.search.ts` provider is
 * contributed by the manifest of the module owning the resource, and the
 * kernel lists none of them. A contributed provider is run through the same
 * capability filter below as the core's: there is no other door. Groups
 * answer in each provider's declared `order`.
 */
function buildRegistry(
  providers: readonly AdminSearchProviderDefinition[],
): Map<string, AdminSearchProviderDefinition> {
  const map = new Map<string, AdminSearchProviderDefinition>();
  // A stable sort: two at one order keep composition order.
  for (const provider of [...providers].sort((a, b) => a.order - b.order)) {
    if (map.has(provider.key)) {
      throw new Error(`Duplicate admin search provider key: "${provider.key}"`);
    }
    if (!CAPABILITIES.includes(provider.capability)) {
      throw new Error(
        `Admin search provider "${provider.key}" references an unknown capability: "${provider.capability}"`,
      );
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap("adminSearch", buildRegistry);

export function allSearchProviders(): AdminSearchProviderDefinition[] {
  return [...REGISTRY.values()];
}

/**
 * The providers an admin holding `capabilities` may run — the sole enforcement
 * point: a provider whose capability is absent never executes, so search can't
 * reveal a resource the admin can't reach.
 */
export function providersForCapabilities(
  capabilities: readonly AnyCapability[],
): AdminSearchProviderDefinition[] {
  const allowed = new Set(capabilities);
  return [...REGISTRY.values()].filter(
    (provider) =>
      allowed.has(provider.capability) ||
      (provider.permission !== undefined &&
        capabilitiesHoldPermission(allowed, provider.permission)),
  );
}

/** Test seam — build a registry from arbitrary providers to assert the guards. */
export { buildRegistry as buildSearchRegistryForTests };
