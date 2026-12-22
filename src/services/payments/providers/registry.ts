import { composedMap } from "../../../modules/composed.js";
import { definePaymentProvider } from "./define.js";
import { offlinePaymentProvider } from "./offline.provider.js";
import { stripePaymentProvider } from "./stripe.provider.js";
import { zarinpalPaymentProvider } from "./zarinpal.provider.js";
import { IRANIAN_GATEWAYS } from "./iran/index.js";
import type { PaymentProvider } from "./types.js";

/**
 * The payment-provider registry (M29 T29.24) — the carrier- and
 * notification-provider registries' twin. The payment service only ever looks
 * a gateway up. Being a closed set selected by data (never described by it) is
 * the property that lets an owner switch or add a gateway without any code
 * above the port changing.
 *
 * Since M72 T72.4 the set is what the composition holds: the payments module
 * contributes the three the core ships (commerce did, until M81 T81.7), a
 * module may contribute another, and nothing registers one by being imported.
 * Where nothing was composed, every gateway the core ships answers. The list is read on first use, because a gateway
 * imports the services that look gateways up (`CoreEntries`).
 */
function buildRegistry(
  providers: readonly PaymentProvider[],
): ReadonlyMap<string, PaymentProvider> {
  const map = new Map<string, PaymentProvider>();
  for (const provider of providers) {
    definePaymentProvider(provider);
    const existing = map.get(provider.key);
    if (existing) {
      throw new Error(
        `Two payment providers claim the key "${provider.key}": "${existing.label}" and ` +
          `"${provider.label}".`,
      );
    }
    map.set(provider.key, provider);
  }
  return map;
}

const REGISTRY = composedMap(
  "paymentProviders",
  () => [
    stripePaymentProvider,
    offlinePaymentProvider,
    zarinpalPaymentProvider,
    ...IRANIAN_GATEWAYS,
  ],
  buildRegistry,
);

export function getPaymentProvider(key: string): PaymentProvider | undefined {
  return REGISTRY.get(key);
}

export function listPaymentProviders(): PaymentProvider[] {
  return [...REGISTRY.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function listPaymentProviderKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/**
 * Test seam: a gateway every composition answers with as well, a same key in
 * the shipped one's place. Not held to the port, so a test can put a
 * deliberately broken gateway in front of the runtime checks that guard
 * against one. Pair with `removeTestPaymentProvider`.
 */
export function addTestPaymentProvider(provider: PaymentProvider): void {
  REGISTRY.addForTests([provider], (entry) => entry.key);
}

export function removeTestPaymentProvider(key: string): void {
  REGISTRY.removeForTests([key]);
}
