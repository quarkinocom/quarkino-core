import type { Contributions } from "../contributions.js";
import { couponEffects } from "../../services/coupon/rules/effects.js";
import { couponGates } from "../../services/coupon/rules/gates.js";
import { manualProvider } from "../../services/shipping/carriers/manual.provider.js";
import { shippingGates } from "../../services/shipping/rules/gates.js";
import { shippingRates } from "../../services/shipping/rules/rates.js";

/**
 * Commerce's providers (M72 T72.4): the carrier integration, and the rule
 * types shipping methods and coupons are built from. Every one is listed here,
 * in the one place a reader looks, and nothing registers itself by being
 * imported. The payment gateways are the payments module's (M81 T81.7).
 */
export const COMMERCE_PROVIDERS = {
  shippingProviders: [manualProvider],
  shippingRules: [...shippingGates, ...shippingRates],
  couponRules: [...couponGates, ...couponEffects],
} satisfies Contributions;
