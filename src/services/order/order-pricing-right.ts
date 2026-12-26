import type { CapabilitySet } from "../authz/capabilities.js";
import { permissionGranted } from "../authz/catalog.js";
import { permissionsForCapabilities } from "../authz/permission-resolver.js";
import { ForbiddenError } from "../../utils/app-error.js";

/**
 * Refuses a price nobody published to an operator without the pricing right,
 * whichever door it comes through: a draft's line or discount, or a line put on
 * a placed order (#348).
 */
export function assertMayPrice(capabilities: CapabilitySet): void {
  if (!permissionGranted(permissionsForCapabilities(capabilities), "order_desk.discounts.create")) {
    throw new ForbiddenError({ messageKey: "order_desk.pricing_not_permitted" });
  }
}
