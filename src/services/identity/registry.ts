import { composedDerived } from "../../modules/composed.js";
import { isFeatureEnabled } from "../features/feature-state.js";
import type { IdentityProvider } from "./define.js";

/** The identity providers composed here (M81 T81.11), by key. */
const PROVIDERS = composedDerived<IdentityProvider, ReadonlyMap<string, IdentityProvider>>(
  "identityProviders",
  (providers) => new Map(providers.map((provider) => [provider.key, provider])),
);

/** The provider composed here under `key`, or undefined where no unit declares it. */
export function declaredIdentityProvider(key: string): IdentityProvider | undefined {
  return PROVIDERS().get(key);
}

/** Every provider composed here. */
export function declaredIdentityProviders(): readonly IdentityProvider[] {
  return [...PROVIDERS().values()];
}

/** Whether the provider's own switch, where it names one, is on. */
export async function identityProviderSwitchedOn(provider: IdentityProvider): Promise<boolean> {
  const own = provider.feature;
  return own === undefined || isFeatureEnabled(own);
}
