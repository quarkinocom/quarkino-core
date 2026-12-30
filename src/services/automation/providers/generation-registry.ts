import { composedMap } from "../../../modules/composed.js";
import { defineGenerationProvider } from "./define.js";
import { echoGenerationProvider } from "./echo-generation.provider.js";
import { httpJsonGenerationProvider } from "./http-json-generation.provider.js";
import { openaiCompatibleGenerationProvider } from "./openai-compatible.provider.js";
import type { GenerationProvider } from "./types.js";

/**
 * The generation-provider registry (M45 T45.3a).
 *
 * Its own map rather than a shared one keyed by purpose: a provider that can
 * translate is not thereby a provider that can generate, and one registry would
 * let a configuration name a translator for the assist purpose and fail at the
 * first invocation instead of at the configuration.
 *
 * Since M72 T72.4 the set is what the composition holds: the kernel contributes
 * the ones the core ships, and a module may contribute another. Where nothing
 * was composed, those answer. Registering a provider still does not enable it:
 * an `AutomationProvider` row has to name it and be switched on.
 */
function buildRegistry(
  providers: readonly GenerationProvider[],
): ReadonlyMap<string, GenerationProvider> {
  const map = new Map<string, GenerationProvider>();
  for (const provider of providers) {
    defineGenerationProvider(provider);
    if (map.has(provider.key)) {
      throw new Error(`Two generation providers claim the key "${provider.key}".`);
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap(
  "generationProviders",
  () => [openaiCompatibleGenerationProvider, httpJsonGenerationProvider, echoGenerationProvider],
  buildRegistry,
);

export function getGenerationProvider(key: string): GenerationProvider | undefined {
  return REGISTRY.get(key);
}

export function listGenerationProviders(): GenerationProvider[] {
  return [...REGISTRY.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function listGenerationProviderKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Test seam: a provider every composition answers with as well, a same key in
 * the shipped one's place. Pair with `removeTestGenerationProvider`.
 */
export function addTestGenerationProvider(provider: GenerationProvider): void {
  REGISTRY.addForTests([provider], (entry) => entry.key);
}

export function removeTestGenerationProvider(key: string): void {
  REGISTRY.removeForTests([key]);
}
