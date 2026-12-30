import { composedMap } from "../../../modules/composed.js";
import { defineTranslationProvider } from "./define.js";
import { echoTranslationProvider } from "./echo.provider.js";
import { httpJsonTranslationProvider } from "./http-json.provider.js";
import { openaiCompatibleTranslationProvider } from "./openai-compatible.provider.js";
import type { TranslationProvider } from "./types.js";

/**
 * The translation-provider registry (M45 T45.2a).
 *
 * The payment- and carrier-provider registries' twin: the service only ever
 * looks a provider up. Being a closed set SELECTED by data and never described
 * by it is what lets an owner add the domestic provider D45.4 leaves open
 * without any code above the port changing.
 *
 * Since M72 T72.4 the set is what the composition holds: the kernel contributes
 * the ones the core ships, and a module may contribute another. Where nothing
 * was composed, those answer. Registering a provider still does not enable it:
 * an `AutomationProvider` row has to name it and be switched on.
 */
function buildRegistry(
  providers: readonly TranslationProvider[],
): ReadonlyMap<string, TranslationProvider> {
  const map = new Map<string, TranslationProvider>();
  for (const provider of providers) {
    defineTranslationProvider(provider);
    if (map.has(provider.key)) {
      throw new Error(`Two translation providers claim the key "${provider.key}".`);
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap(
  "translationProviders",
  () => [openaiCompatibleTranslationProvider, httpJsonTranslationProvider, echoTranslationProvider],
  buildRegistry,
);

export function getTranslationProvider(key: string): TranslationProvider | undefined {
  return REGISTRY.get(key);
}

export function listTranslationProviders(): TranslationProvider[] {
  return [...REGISTRY.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function listTranslationProviderKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Test seam: a provider every composition answers with as well, a same key in
 * the shipped one's place. Pair with `removeTestTranslationProvider`.
 */
export function addTestTranslationProvider(provider: TranslationProvider): void {
  REGISTRY.addForTests([provider], (entry) => entry.key);
}

export function removeTestTranslationProvider(key: string): void {
  REGISTRY.removeForTests([key]);
}
