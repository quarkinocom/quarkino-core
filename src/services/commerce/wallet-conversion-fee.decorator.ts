import { defineDecorator } from "../decoration/define.js";
import { WALLET_CONVERSION_FEE } from "../../modules/wallet/public/index.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { resolveSaleRules } from "./sale-rules/resolve.js";

/**
 * What converting between a customer's wallets costs in a shop: the
 * `wallet_conversion_fee_percent` sale rule (M29 T29.17e), answered where the
 * wallet asks (M80 T80.2). The rule is commerce's because the sale rules are;
 * the wallet module charges nothing on its own.
 *
 * The wallet's own answer is asked first and kept when no rule is set, so a
 * shop that configured nothing charges what the wallet does: nothing.
 */
export const conversionFeeFromSaleRules = defineDecorator(WALLET_CONVERSION_FEE, {
  key: "commerce.wallet-conversion-fee",
  order: 100,
  decorate: (inner) => async () => {
    const base = await inner();
    const value = (await resolveSaleRules(PRODUCT_TYPE_KEY)).values.wallet_conversion_fee_percent;
    return typeof value === "number" && value > 0 ? value : base;
  },
});
