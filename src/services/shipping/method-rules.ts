import type { ShippingMethod } from "../../generated/prisma/client.js";
import type { ShippingRule } from "./rules/types.js";

/**
 * How a stored method is read: by the quote, and by the operator's list that
 * says whether the quote will ever offer it (#222).
 */

/** The method's rules as stored, what is not a rule left out. */
export function readMethodRules(method: Pick<ShippingMethod, "rules">): ShippingRule[] {
  const raw = method.rules;
  if (!Array.isArray(raw)) return [];
  const rules: ShippingRule[] = [];
  for (const r of raw) {
    if (typeof r !== "object" || r === null || Array.isArray(r)) continue;
    const row = r as Record<string, unknown>;
    if (typeof row.type !== "string") continue;
    const config =
      typeof row.config === "object" && row.config !== null && !Array.isArray(row.config)
        ? (row.config as Record<string, unknown>)
        : {};
    rules.push({ type: row.type, config });
  }
  return rules;
}

/**
 * A pickup-style method charges nothing and is always available; a method that
 * charges a rate needs a matched zone (or a rate rule) to be priced. The
 * `deliveryType` half keeps a method created with only the legacy enum (and
 * default flags) behaving as pickup.
 */
export const isPickupStyle = (
  method: Pick<ShippingMethod, "requiresPickupLocation" | "chargesRate" | "deliveryType">,
): boolean =>
  method.requiresPickupLocation || !method.chargesRate || method.deliveryType === "PRIVATE_PICKUP";
