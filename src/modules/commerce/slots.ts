import { defineSalePanel } from "../../services/commerce/sale-rules/define.js";
import { buildSaleRegistry } from "../../services/commerce/sale-rules/registry.js";
import type { SalePanelDefinition } from "../../services/commerce/sale-rules/types.js";
import { defineCouponRule } from "../../services/coupon/rules/define.js";
import type { CouponRuleHandler } from "../../services/coupon/types.js";
import type { ClaimEffectDefinition } from "../../services/order/claim/claim-effects.js";
import type { OrderEffectDefinition } from "../../services/order/workflow/types.js";
import { defineShippingProvider } from "../../services/shipping/carriers/define.js";
import type { ShippingProvider } from "../../services/shipping/carriers/types.js";
import { defineShippingRule } from "../../services/shipping/rules/define.js";
import type { ShippingRuleHandler } from "../../services/shipping/rules/types.js";
import { assertEffectDefinition } from "../../services/workflow/effect-registry.js";
import { declareSlot, type DeclaredSlot } from "../declared-slots.js";

/**
 * The extension points of commerce's own domain (M76 T76.2, D76.8): declared
 * here, where their entries are defined, rather than in the kernel. Each is
 * composed where commerce is, after the kernel's slots; a module that fills
 * one depends on commerce.
 */
declare module "../contributions.js" {
  interface Contributions {
    /** Panels of a content type's sale rules (`defineSalePanel`). */
    readonly salePanels?: readonly SalePanelDefinition[];
    /** Guards and effects an order transition may name (`defineOrderEffect`). */
    readonly orderEffects?: readonly OrderEffectDefinition[];
    /** Guards and effects a claim transition may name (`defineClaimEffect`). */
    readonly claimEffects?: readonly ClaimEffectDefinition[];
    /** Carrier integrations a carrier row may name (`defineShippingProvider`). */
    readonly shippingProviders?: readonly ShippingProvider[];
    /** Gate and rate types a shipping method's rules may name (`defineShippingRule`). */
    readonly shippingRules?: readonly ShippingRuleHandler[];
    /** Gate and effect types a coupon's rules may name (`defineCouponRule`). */
    readonly couponRules?: readonly CouponRuleHandler[];
  }
}

/** The fixture module fills every slot but `models` there (M72 T72.10). */
const FROM_OUTSIDE = "test/contract/extension-slots.test.ts";

/** A domain slot of T72.3's, held by `domain-slots.test.ts`. */
const domain = (definedIn: string, entry: string) => ({
  definedIn,
  entry,
  task: "M72 T72.3",
  contractTest: "test/contract/domain-slots.test.ts",
  fromOutside: FROM_OUTSIDE,
});

/**
 * A provider slot of T72.4's, held by `provider-slots.test.ts`: each entry held
 * to its port, so a capability a provider declares is one it implements, found
 * at boot rather than in production.
 */
const provider = (definedIn: string, entry: string) => ({
  definedIn,
  entry,
  task: "M72 T72.4",
  contractTest: "test/contract/provider-slots.test.ts",
  fromOutside: FROM_OUTSIDE,
});

export const COMMERCE_SLOTS: readonly DeclaredSlot[] = [
  declareSlot<SalePanelDefinition>({
    slot: "salePanels",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineSalePanel(entry),
    // A field key is unique across every panel, a dependency resolves, and a
    // panel's feature is one the composed units declare.
    check: (entries, units) => {
      const features = new Set(units.flatMap((unit) => unit.features.map((f) => f.key)));
      void buildSaleRegistry(entries, (key) => features.has(key));
    },
    info: domain("src/services/commerce/sale-rules/define.ts", "SalePanelDefinition"),
  }),
  declareSlot<OrderEffectDefinition>({
    slot: "orderEffects",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertEffectDefinition("order", entry),
    info: domain("src/services/order/workflow/effect-registry.ts", "OrderEffectDefinition"),
  }),
  declareSlot<ClaimEffectDefinition>({
    slot: "claimEffects",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertEffectDefinition("claim", entry),
    info: domain("src/services/order/claim/claim-effects.ts", "ClaimEffectDefinition"),
  }),
  declareSlot<ShippingProvider>({
    slot: "shippingProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineShippingProvider(entry),
    info: provider("src/services/shipping/carriers/define.ts", "ShippingProvider"),
  }),
  declareSlot<ShippingRuleHandler>({
    slot: "shippingRules",
    keyOf: (entry) => entry.type,
    validate: (entry) => defineShippingRule(entry),
    info: provider("src/services/shipping/rules/define.ts", "ShippingRuleHandler"),
  }),
  declareSlot<CouponRuleHandler>({
    slot: "couponRules",
    keyOf: (entry) => entry.type,
    validate: (entry) => defineCouponRule(entry),
    info: provider("src/services/coupon/rules/define.ts", "CouponRuleHandler"),
  }),
];
