import type { ProviderPurpose } from "../usage.service.js";
import {
  getTranslationProvider,
  listTranslationProviderKeys,
  listTranslationProviders,
} from "./registry.js";
import {
  getGenerationProvider,
  listGenerationProviderKeys,
  listGenerationProviders,
} from "./generation-registry.js";
import type { AutomationAdapter } from "./types.js";
import {
  getVisionProvider,
  listVisionProviderKeys,
  listVisionProviders,
} from "./vision-registry.js";

/**
 * Which registry answers for which purpose (#1002).
 *
 * ## The defect this file comes from
 *
 * There are three registries and the design is deliberate: `generation-registry.ts`
 * says so in as many words — "its own map rather than a shared one keyed by
 * purpose: a provider that can translate is not thereby a provider that can
 * generate, and one registry would let a configuration name a translator for
 * the assist purpose and fail at the first invocation instead of at the
 * configuration."
 *
 * That is exactly right, and `provider-config.service.ts` asked **only the
 * translation registry**, at all four of its lookups, whatever the row's
 * purpose. So the configuration surface got the failure mode the split exists
 * to prevent, with the sign flipped: instead of accepting a translator for
 * `assist` and failing later, it **refused** a real generation adapter with
 * `automation.provider_unknown` unless an unrelated translation adapter of the
 * same key happened to be registered beside it. Found while building fixtures,
 * which is the honest account of how it was found — nothing on the admin
 * surface could have told an operator why.
 *
 * The three registries stay three. What was missing is the one place that says
 * which of them a purpose asks, so no caller has to know and no caller can
 * guess wrong.
 */

/** The part of an adapter every purpose's contract shares. */
export type PurposeAdapter = AutomationAdapter;

/**
 * The adapter registered for this key under this purpose, or `undefined`.
 *
 * Deliberately NOT a fall-through to another registry: an adapter registered
 * for `translation` is not an answer to a question about `vision`, and
 * answering with one is the failure the split prevents.
 */
export function adapterForPurpose(
  purpose: ProviderPurpose,
  providerKey: string,
): PurposeAdapter | undefined {
  switch (purpose) {
    case "translation":
      return getTranslationProvider(providerKey);
    case "assist":
      return getGenerationProvider(providerKey);
    case "vision":
      return getVisionProvider(providerKey);
  }
}

/** Every key registered for a purpose — what a refusal names and a panel offers. */
export function providerKeysForPurpose(purpose: ProviderPurpose): string[] {
  switch (purpose) {
    case "translation":
      return listTranslationProviderKeys();
    case "assist":
      return listGenerationProviderKeys();
    case "vision":
      return listVisionProviderKeys();
  }
}

/** Every adapter registered for a purpose, by key: what a panel's form is drawn from. */
export function adaptersForPurpose(purpose: ProviderPurpose): PurposeAdapter[] {
  switch (purpose) {
    case "translation":
      return listTranslationProviders();
    case "assist":
      return listGenerationProviders();
    case "vision":
      return listVisionProviders();
  }
}

/** The purposes this key is registered under — what tells a wrong purpose from a wrong key. */
export function purposesRegisteredFor(providerKey: string): ProviderPurpose[] {
  const out: ProviderPurpose[] = [];
  if (getTranslationProvider(providerKey)) out.push("translation");
  if (getGenerationProvider(providerKey)) out.push("assist");
  if (getVisionProvider(providerKey)) out.push("vision");
  return out;
}
