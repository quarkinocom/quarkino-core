import { assertConfigFieldShape } from "../../notifications/providers/define.js";
import type { ShippingProvider } from "./types.js";

/**
 * A carrier integration, held to the port before a carrier row can name it
 * (M72 T72.4). The composition runs this over every one a unit contributes, at
 * boot: a missing method would otherwise fail the first shipment an order
 * effect tried to create.
 */

const KEY = /^[a-z][a-z0-9_]*$/;
const METHODS = ["quote", "createShipment", "track", "cancel"] as const;

export function defineShippingProvider(provider: ShippingProvider): ShippingProvider {
  const name = `Shipping provider "${String(provider.key)}"`;
  if (typeof provider.key !== "string" || !KEY.test(provider.key)) {
    throw new Error(`${name}: its key must be lower snake_case.`);
  }
  for (const method of METHODS) {
    if (typeof provider[method] !== "function") {
      throw new Error(`${name} does not implement \`${method}\`, which every carrier must.`);
    }
  }
  // The settings it declares, held to the shape rules a notification field is (#145).
  const seen = new Set<string>();
  for (const field of provider.configFields ?? []) {
    if (seen.has(field.name)) {
      throw new Error(`${name} declares the setting "${field.name}" twice.`);
    }
    seen.add(field.name);
    assertConfigFieldShape(name, field, provider.configFields ?? []);
  }
  return provider;
}
