import { composedMap } from "../../../modules/composed.js";
import { defineVisionProvider } from "./define.js";
import { echoVisionProvider } from "./echo-vision.provider.js";
import { httpJsonVisionProvider } from "./http-json-vision.provider.js";
import { openaiCompatibleVisionProvider } from "./openai-compatible.provider.js";
import type { VisionProvider } from "./types.js";

/**
 * The vision-provider registry (M61 T61.8).
 *
 * Its own map, exactly as generation has one: a provider that can translate or
 * generate is not thereby a provider that can see an image, and one registry
 * keyed by purpose would let a configuration name the wrong kind and fail at
 * the first invocation instead of at the configuration.
 *
 * Since M72 T72.4 the set is what the composition holds: the kernel contributes
 * the ones the core ships, and a module may contribute another. Where nothing
 * was composed, those answer. Registering a provider still does not enable it:
 * an `AutomationProvider` row has to name it and be switched on.
 */
function buildRegistry(providers: readonly VisionProvider[]): ReadonlyMap<string, VisionProvider> {
  const map = new Map<string, VisionProvider>();
  for (const provider of providers) {
    defineVisionProvider(provider);
    if (map.has(provider.key)) {
      throw new Error(`Two vision providers claim the key "${provider.key}".`);
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap(
  "visionProviders",
  () => [openaiCompatibleVisionProvider, httpJsonVisionProvider, echoVisionProvider],
  buildRegistry,
);

export function getVisionProvider(key: string): VisionProvider | undefined {
  return REGISTRY.get(key);
}

export function listVisionProviders(): VisionProvider[] {
  return [...REGISTRY.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function listVisionProviderKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Test seam: a provider every composition answers with as well, a same key in
 * the shipped one's place. Pair with `removeTestVisionProvider`.
 */
export function addTestVisionProvider(provider: VisionProvider): void {
  REGISTRY.addForTests([provider], (entry) => entry.key);
}

export function removeTestVisionProvider(key: string): void {
  REGISTRY.removeForTests([key]);
}
