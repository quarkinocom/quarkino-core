import { defineDecorator } from "../decoration/define.js";
import { WALLET_TOP_UP_PAYMENT } from "../../modules/wallet/public/index.js";
import { startDepositPayment } from "./wallet-top-up.service.js";

/**
 * How a top-up the instance takes the money for is paid (M80 T80.5): a free
 * amount, and a product sold by a payment method (M81 T81.9), through the
 * method the buyer chose or the default payment provider, answered where the
 * wallet asks.
 *
 * The wallet serves `POST /me/wallets/{id}/deposits` and has no payment path of
 * its own. Commerce had the route while the payment was the only way to top a
 * wallet up; now that a product bought at a store is another, the route is the
 * wallet's and this is the half that takes the money. The wallet's own answer
 * is not asked: it is "nobody takes payments", and here somebody does.
 *
 * The payments module's since M81 T81.7, so a wallet is topped up in an
 * instance that has no shop, and keyed for the unit that contributes it.
 */
export const topUpPaidThroughAProvider = defineDecorator(WALLET_TOP_UP_PAYMENT, {
  key: "payments.wallet-top-up-payment",
  order: 100,
  decorate: () => (request) => startDepositPayment(request),
});
