import { commerceFeatures } from "../../services/features/commerce.features.js";
import { customerGroups } from "../../services/commerce/reference-data.js";
import { taxClasses } from "../../services/commerce/tax/reference-data.js";
import { INVENTORY_REFERENCE_DATA } from "../../services/inventory/reference-data.js";
import { numberingSeries } from "../../services/numbering/reference-data.js";
import { orderStates, orderTransitions } from "../../services/order/reference-data.js";
import { CLAIM_REFERENCE_DATA } from "../../services/order/claim/reference-data.js";
import { shippingCarriers } from "../../services/shipping/reference-data.js";
import { productFields, productType } from "../../services/catalog/reference-data.js";
import { reminders } from "../../services/notifications/reminders/reference-data.js";
import { commerceSettings } from "../../services/settings/reference-data.js";
import shop from "./recipes/shop.recipe.json" with { type: "json" };
import { orderUpdatesPreference } from "../../services/account/preferences/notification.preferences.js";
import { COMMERCE_BACK_OFFICE } from "./back-office.js";
import { COMMERCE_DOMAIN } from "./domain.js";
import { COMMERCE_PROVIDERS } from "./providers.js";
import { COMMERCE_CATALOGUES } from "./messages/index.js";
import { COMMERCE_MODELS } from "./models.js";
import { COMMERCE_SLOTS } from "./slots.js";
import { COMMERCE_SHARED_SCHEMAS } from "../../models/commerce/shared.schemas.js";
import { COMMERCE_CURRENCY_USES } from "../../services/commerce/currency-uses.js";
import type { UnitInput } from "../types.js";

/**
 * The `commerce` module's light half (M76 T76.2, D76.4): who it is and what it
 * contributes, with none of its routes, workers or schedules. `module.ts`
 * spreads it.
 */
export const COMMERCE_UNIT = {
  id: "commerce",
  label: "Commerce",
  description:
    "Catalog, cart, checkout, orders and returns, invoices, shipping, tax, currency, coupons, inventory, membership and downloads. A product is a content entry.",
  dependsOn: ["content", "wallet", "payments"],
  // The wallet (M80 T80.2) and payments (M81 T81.7) were parts of this module
  // until 2.0.0: an instance that names commerce and was written before then
  // still gets both.
  brings: ["wallet", "payments"],
  features: commerceFeatures,
  contributes: {
    referenceData: [
      customerGroups,
      taxClasses,
      ...INVENTORY_REFERENCE_DATA,
      numberingSeries,
      orderStates,
      orderTransitions,
      ...CLAIM_REFERENCE_DATA,
      shippingCarriers,
      productFields,
      productType,
      reminders,
      commerceSettings,
    ],
    recipes: [shop],
    // M72 T72.1: silences order progress, which only commerce sends.
    preferences: [orderUpdatesPreference],
    // M72 T72.2: the shop's screens, searches, reports and files.
    ...COMMERCE_BACK_OFFICE,
    // M72 T72.3: what it notifies about, and the other registries its data names by key.
    ...COMMERCE_DOMAIN,
    // M72 T72.4: the carrier and the rule types, listed rather than registered
    // by import.
    ...COMMERCE_PROVIDERS,
    // M72 T72.6: its words, in every language it ships.
    messages: COMMERCE_CATALOGUES,
    // M72 T72.7: its tables, each classified in every registry that governs data.
    models: COMMERCE_MODELS,
    // M76 D76.8: the extension points of its own domain.
    slots: COMMERCE_SLOTS,
    // M76 T76.2: the shapes its routes name by `$ref`, listed as components.
    sharedSchemas: COMMERCE_SHARED_SCHEMAS,
    // M76 T76.2: what of its data holds a currency, asked by the kernel's
    // currency administration whether or not commerce is enabled.
    currencyUses: COMMERCE_CURRENCY_USES,
  },
} satisfies UnitInput;
