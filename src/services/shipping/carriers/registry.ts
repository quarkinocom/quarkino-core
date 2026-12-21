import { composedMap } from "../../../modules/composed.js";
import { defineShippingProvider } from "./define.js";
import { manualProvider } from "./manual.provider.js";
import type { ShippingProvider } from "./types.js";

/**
 * The shipping-provider registry (M29 T29.23) — the notification-provider
 * registry's twin. The carrier service only ever looks a provider up, so a real
 * integration is a new provider and nothing in the engine, the effects, or the
 * admin API changes.
 *
 * Since M72 T72.4 the set is what the composition holds: commerce contributes
 * `manual`, and a module may contribute a carrier. Where nothing was composed,
 * `manual` answers. Read on first use, like the payment gateways.
 */
function buildRegistry(
  providers: readonly ShippingProvider[],
): ReadonlyMap<string, ShippingProvider> {
  const map = new Map<string, ShippingProvider>();
  for (const provider of providers) {
    defineShippingProvider(provider);
    if (map.has(provider.key)) {
      throw new Error(`Two shipping providers claim the key "${provider.key}".`);
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap("shippingProviders", () => [manualProvider], buildRegistry);

export function getShippingProvider(key: string): ShippingProvider | undefined {
  return REGISTRY.get(key);
}

export function listShippingProviderKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Test seam: a provider every composition answers with as well. Not held to
 * the port, so a test can drive the service's handling of a broken one. Pair
 * with `removeTestShippingProvider`.
 */
export function addTestShippingProvider(provider: ShippingProvider): void {
  REGISTRY.addForTests([provider], (entry) => entry.key);
}

export function removeTestShippingProvider(key: string): void {
  REGISTRY.removeForTests([key]);
}

/** Every provider, in the order the registry holds them. */
export function listShippingProviders(): ShippingProvider[] {
  return [...REGISTRY.values()];
}
