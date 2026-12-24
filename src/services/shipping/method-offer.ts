import type { ShippingMethod, ShippingZone } from "../../generated/prisma/client.js";
import {
  listAllZones,
  listRatesOfMethods,
} from "../../repositories/shipping/shipping.repository.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import { isPickupStyle, readMethodRules } from "./method-rules.js";
import { quotableCurrencies } from "./rate-currency.js";
import { getRule } from "./rules/registry.js";
import { liveAllowedMethodIds } from "./shipping.service.js";
import { zoneCanMatch } from "./zone-match.js";

/**
 * Whether a method can be offered to anybody, where, and from what price
 * (#222): what an operator's list of methods says beside each, so a method that
 * no customer will ever see is not found out by a customer.
 *
 * It is what can be told without a basket or a destination, read from the same
 * places the quote reads: a gate or a carrier may still refuse one order, and
 * `offerable` does not promise otherwise. It says no only where every order is
 * refused.
 */
export const METHOD_PRICED_BY = ["zones", "rules", "free"] as const;
export const METHOD_NOT_OFFERED_REASONS = [
  "disabled",
  "shipping_inactive",
  "not_allowed",
  "unknown_rule",
  "no_zone",
  "no_price",
] as const;

export interface MethodOffer {
  offerable: boolean;
  notOfferedReason: (typeof METHOD_NOT_OFFERED_REASONS)[number] | null;
  /** What sets its fee: its zones' rates, its own rate rules, or nothing to pay. */
  pricedBy: (typeof METHOD_PRICED_BY)[number] | null;
  /** The rates it has, one per zone. */
  rateCount: number;
  /** The zones it is priced in: those a destination can match, with a usable price. */
  zoneCount: number;
  /** The lowest zone rate in each currency; empty where the fee is not a zone's. */
  priceFrom: { currencyCode: string; amountMinor: number }[];
}

type Rate = { zoneId: string; amountMinor: number; currencyCode: string };

function offerOf(
  method: ShippingMethod,
  rates: Rate[],
  shop: {
    zones: ReadonlyMap<string, ShippingZone>;
    quotable: ReadonlyMap<string, boolean>;
    active: boolean;
    allowed: ReadonlySet<string> | null;
  },
): MethodOffer {
  const rules = readMethodRules(method);
  const handlers = rules.map((rule) => getRule(rule.type));
  const pickup = isPickupStyle(method);
  // As the quote reads them: rate rules replace the zone's rate, and a pickup's
  // fee without them is nothing.
  const byRules = handlers.some((handler) => handler?.kind === "rate");
  const usable =
    byRules || pickup
      ? []
      : rates.filter(
          (rate) => shop.zones.has(rate.zoneId) && shop.quotable.get(rate.currencyCode) === true,
        );
  const pricedBy = byRules ? "rules" : pickup ? "free" : usable.length > 0 ? "zones" : null;

  const lowest = new Map<string, number>();
  for (const rate of usable) {
    const known = lowest.get(rate.currencyCode);
    if (known === undefined || rate.amountMinor < known) {
      lowest.set(rate.currencyCode, rate.amountMinor);
    }
  }
  const reason = (): MethodOffer["notOfferedReason"] => {
    if (!method.enabled) return "disabled";
    if (!shop.active) return "shipping_inactive";
    if (shop.allowed && !shop.allowed.has(method.id)) return "not_allowed";
    if (handlers.includes(undefined)) return "unknown_rule";
    // A method that charges is offered only where some zone matches (AC11).
    if (!pickup && shop.zones.size === 0) return "no_zone";
    return pricedBy === null ? "no_price" : null;
  };
  const notOfferedReason = reason();
  return {
    offerable: notOfferedReason === null,
    notOfferedReason,
    pricedBy,
    rateCount: rates.length,
    zoneCount: byRules && !pickup ? shop.zones.size : usable.length,
    // One minimum per currency: two currencies are never compared.
    priceFrom: [...lowest]
      .map(([currencyCode, amountMinor]) => ({ currencyCode, amountMinor }))
      .sort((a, b) => a.currencyCode.localeCompare(b.currencyCode)),
  };
}

/** The offer of each method, read once for all of them. */
export async function withMethodOffers<T extends ShippingMethod>(
  methods: readonly T[],
): Promise<(T & MethodOffer)[]> {
  if (methods.length === 0) return [];
  const [rates, zones, sale] = await Promise.all([
    listRatesOfMethods(methods.map((method) => method.id)),
    listAllZones(),
    resolveSaleRules(PRODUCT_TYPE_KEY),
  ]);
  const [quotable, allowed] = await Promise.all([
    quotableCurrencies(rates.map((rate) => rate.currencyCode)),
    liveAllowedMethodIds(sale.values.shipping_allowed_methods),
  ]);
  const shop = {
    // A zone with nothing to match on matches no destination (#852).
    zones: new Map(zones.filter(zoneCanMatch).map((zone) => [zone.id, zone])),
    quotable,
    active: sale.values.shipping_active !== false,
    allowed,
  };
  const byMethod = new Map<string, typeof rates>();
  for (const rate of rates) {
    const known = byMethod.get(rate.methodId);
    if (known) known.push(rate);
    else byMethod.set(rate.methodId, [rate]);
  }
  return methods.map((method) => ({
    ...method,
    ...offerOf(method, byMethod.get(method.id) ?? [], shop),
  }));
}
