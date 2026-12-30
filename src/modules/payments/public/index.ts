/**
 * What another module may use of payments (M81 T81.7).
 *
 * A module that depends on `payments` imports from here and from nowhere else
 * under payments (`deps:check` holds it). These are the functions the shop
 * called while payments were a part of it, under the names it called them by:
 * its checkout, its Stripe webhook, its refunds and its membership mandates
 * still start, record and settle a payment themselves. T81.8 puts a contract in
 * front of them (a registry of payable kinds, and one way to pay for any of
 * them), and they stay until the shop has moved onto it.
 *
 * Nothing here is a route or a handler, so a module's light half may import
 * it; those are in `routes.ts`, beside this file.
 */

// The providers: the one a key names, and the one that takes money by default.
export { getPaymentProvider } from "../../../services/payments/providers/registry.js";
export type {
  MandateChargeOutcome,
  PaymentProvider,
  RefundReference,
} from "../../../services/payments/providers/types.js";
export {
  DEFAULT_PAYMENT_PROVIDER,
  providerSupportsRefund,
  requirePaymentProvider,
  resolveDefaultPaymentProvider,
  resolveDefaultPaymentProviderKey,
} from "../../../services/payments/payment-provider.service.js";

// The methods an operator configured on them, as a payer chooses among them.
export { findPaymentMethodByKey } from "../../../repositories/payments/payment-method.repository.js";
export {
  checkoutPaymentMethodsQuerySchema,
  checkoutPaymentMethodsResponseSchema,
} from "../../../models/payments/payment-method.schemas.js";

// The ledger of attempts: one is recorded, tied to the gateway's reference,
// claimed with a receipt, and settled once.
export {
  attachProviderRef,
  claimPaymentTransaction,
  countClosedOrderAttemptsByMethod,
  countPaymentAttemptsForOrder,
  createPaymentTransaction,
  findLatestPaymentTransactionFor,
  findPaymentTransactionByProviderRef,
  hasClaimedPaymentFor,
  hasOpenPaymentFor,
  listPaymentTransactionsFor,
} from "../../../repositories/payments/payment-transaction.repository.js";

// Settling an attempt by the gateway's reference: compared with the attempt's
// amount, written once, and told to the payable kind it paid for (M81 T81.8).
export {
  NOT_APPLIED_FLAG,
  settlePaymentByProviderRef,
  type ClosureEvidence,
  type ConfirmationEvidence,
} from "../../../services/payments/payment-settlement.service.js";
// A browser back from a redirect gateway: asked of the gateway, then settled.
export {
  completeGatewayReturn,
  type GatewayReturn,
} from "../../../services/payments/payment-return.service.js";
export { STRIPE_WEBHOOK_SOURCE } from "../../../services/payments/stripe-webhook.service.js";
// A gateway's confirmation with no attempt in the ledger, for another amount
// than its record owes: recorded, refused and kept for an operator.
export {
  refuseUnrecordedConfirmation,
  type UnrecordedConfirmation,
} from "../../../services/payments/unrecorded-confirmation.service.js";

// The latest payment of a page of records, as their payer reads it.
export { latestPaymentRecordsFor } from "../../../services/payments/my-payments.service.js";
// Why an attempt ended without paying, as its payer is told.
export { paymentFailureSchema } from "../../../models/payments/payment.schemas.js";
export {
  PAYMENT_FAILURE_REASONS,
  paymentFailureMessageKey,
  tellPaymentFailure,
  type PaymentFailureReason,
} from "../../../services/payments/payment-failure.js";
// How the money of a page of records came in, and what each way is called.
export {
  incomingPaymentWaysFor,
  paymentWayNames,
  type PaymentWay,
} from "../../../services/payments/my-payments.service.js";

// The contract: the methods, one attempt for what a record owes, a receipt, a
// relayed confirmation, and a payer's own payment (M81 T81.8).
export {
  paymentsApi,
  type PayableMethod,
  type PaymentNextStep,
  type PaymentRecord,
  type PaymentSession,
  type PaymentsApi,
  type ReceiptOptions,
  type RelayedConfirmation,
  type StartPaymentInput,
} from "./api.js";

// What a payment can be for: a module declares a payable kind (M81 T81.8).
export {
  PAYABLE_KINDS,
  WALLET_DEPOSIT_KIND,
  definePayableKind,
  type ClosedPayment,
  type ConfirmedPayment,
  type DeclinedTry,
  type PayActor,
  type Payable,
  type PayableKind,
  type PayableReviewer,
  type PaymentNotApplied,
  type SettlementContext,
  type StartedPayment,
} from "./payables.js";

// Where another module answers for payments.
export {
  PAYMENTS_UNRECORDED_GATEWAY_EVENT,
  type HandleUnrecordedGatewayEvent,
  type PaymentActor,
  type UnrecordedGatewayEvent,
} from "./points.js";
