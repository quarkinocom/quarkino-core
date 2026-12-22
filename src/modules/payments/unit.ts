import {
  paymentMethodsNavItem,
  paymentTransactionsNavItem,
} from "../../services/admin-nav/payments.nav.js";
import { PAYMENTS_SHARED_SCHEMAS } from "../../models/payments/shared.schemas.js";
import { paymentsFeatures } from "../../services/features/payments.features.js";
import { PAYMENTS_CURRENCY_USES } from "../../services/payments/currency-uses.js";
import { paymentsSettings } from "../../services/settings/reference-data.js";
import type { UnitInput } from "../types.js";
import { PAYMENTS_DOMAIN } from "./domain.js";
import { PAYMENTS_CATALOGUES } from "./messages/index.js";
import { PAYMENTS_MODELS } from "./models.js";
import { PAYMENTS_SLOTS } from "./slots.js";

/**
 * The `payments` module's light half (M81 T81.7, D81.4): who it is and what it
 * contributes, with none of its routes. `module.ts` spreads it.
 *
 * It depends on the wallet and on nothing else. A project that is not a shop
 * takes a payment too (a top-up, and from T81.8 any record a module declares
 * payable), so the shop is one consumer of this module (`commerce` declares
 * `dependsOn: ["payments"]`) and not its home. The wallet is here because a
 * top-up is credited where its payment settles.
 *
 * Its feature, `payments`, gates what T81.8 added (paying for any record, by a
 * person) and nothing older: the routes it took over from the shop were never
 * gated while they were the shop's, and stay so.
 */
export const PAYMENTS_UNIT = {
  id: "payments",
  label: "Payments",
  description:
    "Payment providers and the methods configured on them, the ledger of payment attempts, the gateway webhook, and an operator's confirmation of a receipt. What a payment is for is another module's.",
  dependsOn: ["wallet"],
  features: paymentsFeatures,
  contributes: {
    referenceData: [paymentsSettings],
    ...PAYMENTS_DOMAIN,
    messages: PAYMENTS_CATALOGUES,
    models: PAYMENTS_MODELS,
    slots: PAYMENTS_SLOTS,
    navItems: [paymentTransactionsNavItem, paymentMethodsNavItem],
    sharedSchemas: PAYMENTS_SHARED_SCHEMAS,
    currencyUses: PAYMENTS_CURRENCY_USES,
  },
} satisfies UnitInput;
