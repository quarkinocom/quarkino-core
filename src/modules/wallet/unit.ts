import { walletFeatures } from "../../services/features/wallet.features.js";
import { walletSettings } from "../../services/settings/reference-data.js";
import { WALLET_SHARED_SCHEMAS } from "../../models/wallet/shared.schemas.js";
import { WALLET_CURRENCY_USES } from "../../services/wallet/currency-uses.js";
import type { UnitInput } from "../types.js";
import { WALLET_BACK_OFFICE } from "./back-office.js";
import { WALLET_DOMAIN } from "./domain.js";
import { WALLET_CATALOGUES } from "./messages/index.js";
import { WALLET_MODELS } from "./models.js";

/**
 * The `wallet` module's light half (M80 T80.2, D80.2): who it is and what it
 * contributes, with none of its routes. `module.ts` spreads it.
 *
 * It depends on nothing but the kernel. A balance, a ledger and a hold are
 * useful to a project that sells nothing through a basket, so the shop is one
 * consumer of this module (`commerce` declares `dependsOn: ["wallet"]`) and not
 * its home.
 */
export const WALLET_UNIT = {
  id: "wallet",
  label: "Wallet",
  description:
    "A balance per customer and currency with an append-only ledger: credits, charges, holds that settle or release, and transfers between a customer's own wallets.",
  dependsOn: [],
  features: walletFeatures,
  contributes: {
    referenceData: [walletSettings],
    ...WALLET_BACK_OFFICE,
    ...WALLET_DOMAIN,
    messages: WALLET_CATALOGUES,
    models: WALLET_MODELS,
    sharedSchemas: WALLET_SHARED_SCHEMAS,
    currencyUses: WALLET_CURRENCY_USES,
  },
} satisfies UnitInput;
