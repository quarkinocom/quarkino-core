import type { Contributions } from "../contributions.js";
import { offlinePaymentProvider } from "../../services/payments/providers/offline.provider.js";
import { stripePaymentProvider } from "../../services/payments/providers/stripe.provider.js";
import { zarinpalPaymentProvider } from "../../services/payments/providers/zarinpal.provider.js";
import { IRANIAN_GATEWAYS } from "../../services/payments/providers/iran/index.js";
import { topUpPaidThroughAProvider } from "../../services/payments/wallet-top-up.decorator.js";
import { depositPaymentsFromTheLedger } from "../../services/payments/wallet-deposit-payments.decorator.js";
import { depositsTakeGatewayRefunds } from "../../services/payments/wallet-deposit-refund.decorator.js";
import { paymentsEvents } from "../../services/notifications/events/payments.events.js";
import { walletDepositKind } from "../../services/payments/wallet-deposit.payable.js";
import { PAYMENTS_CAPABILITIES } from "./back-office.js";
import { PAYABLE_KINDS } from "./public/payables.js";
import { PAYMENTS_UNRECORDED_GATEWAY_EVENT } from "./public/points.js";

/**
 * The payments module's domain registries (M81 T81.7): the gateways it ships,
 * the question of the wallet's it answers, what a payment can be for (T81.8),
 * and the one question it lets the shop answer.
 */
export const PAYMENTS_DOMAIN = {
  // M72 T72.4: every gateway is listed here, in the one place a reader looks,
  // and nothing registers itself by being imported. Declared in every instance,
  // and connected only where a payment method holds its credentials.
  paymentProviders: [
    stripePaymentProvider,
    offlinePaymentProvider,
    zarinpalPaymentProvider,
    // #157: the Iranian gateways beside ZarinPal, listed in one place.
    ...IRANIAN_GATEWAYS,
  ],
  // M80 T80.5: a top-up of a free amount is paid for through a payment
  // provider, which the wallet has none of.
  // M81 T81.10: and how a deposit was paid for, which the wallet's purchase
  // history shows and this module's ledger knows.
  decorators: [topUpPaidThroughAProvider, depositPaymentsFromTheLedger, depositsTakeGatewayRefunds],
  // F-163: and a refund of a top-up's payment, which is the wallet's credit to take back.
  // What a gateway says that names no attempt in the ledger: nobody takes it
  // here, and the shop takes what is about one of its orders.
  decoratables: [PAYMENTS_UNRECORDED_GATEWAY_EVENT],
  // M81 T81.8, D81.5: what a payment can be for. A module declares the kinds
  // of its records; a wallet top-up is the one this module declares itself.
  strategySlots: [PAYABLE_KINDS],
  strategies: [walletDepositKind],
  // M81 T81.8: who works the payments queue for what is not an order's.
  capabilities: PAYMENTS_CAPABILITIES,
  // What a payer and the desk are told about a receipt and a confirmation.
  notificationEvents: [...paymentsEvents],
} satisfies Contributions;
