import {
  confirmByRelay,
  findOwnPayment,
  listPayableMethods,
  toPaymentRecord,
  type PayableMethod,
  type PaymentRecord,
  type RelayedConfirmation,
} from "../../../services/payments/my-payments.service.js";
import {
  submitReceipt,
  type ReceiptOptions,
} from "../../../services/payments/payment-receipt.service.js";
import {
  startPayment,
  type PaymentNextStep,
  type PaymentSession,
  type StartPaymentInput,
} from "../../../services/payments/payment-start.service.js";
import type { PayActor } from "./payables.js";

/**
 * The contract another module pays through (M81 T81.8; experimental since
 * 2.0.0).
 *
 * A module that depends on `payments` declares a payable kind for its record
 * (`payables.ts`) and calls this, and nothing else under payments, to take a
 * payment for it: the methods a payer may choose among, one attempt for what
 * the record owes, a receipt for an offline one, and a confirmation another
 * party handed the module. How an attempt ends reaches the module through its
 * kind (`onConfirmed`, `onClosed`), never as a return value here.
 *
 * `docs/payments.md` is its reference. It is `experimental`: a release may
 * change it with a note, until a second product has been built on it.
 */
export const paymentsApi = {
  /** The enabled methods that can take this currency, for this kind of record. */
  listMethods(input: { currencyCode: string; payableKind?: string | null }) {
    return listPayableMethods(input);
  },

  /**
   * Start one attempt for what the record owes now. The kind is asked what is
   * owed and whether the actor may pay; the amount is never the caller's.
   * Throws 404 `payments.payable_not_found`, 422 `payments.method_unavailable`
   * and `payments.currency_not_supported`, 409 `payments.already_paid` and
   * `payments.attempt_closed`, 410 `payments.payable_expired`.
   */
  start(input: StartPaymentInput): Promise<PaymentSession> {
    return startPayment(input);
  },

  /**
   * The payer's proof of an offline payment: PENDING to CLAIMED, once, and the
   * desk is told. `changed` is true when THIS call made the claim.
   */
  async submitReceipt(
    transactionId: string,
    receipt: { reference?: string | null; receiptAssetId?: string | null },
    actor: PayActor,
    options: ReceiptOptions = {},
  ): Promise<{ payment: PaymentRecord; changed: boolean }> {
    const claimed = await submitReceipt(transactionId, receipt, actor, options);
    return { payment: await toPaymentRecord(claimed.transaction), changed: claimed.changed };
  },

  /**
   * For a provider whose confirmation reaches a module, not a webhook of ours.
   * Compared with the attempt's amount and settled once, like every other.
   */
  confirmByRelay(input: RelayedConfirmation) {
    return confirmByRelay(input);
  },

  /** One of the actor's own payments, or null. */
  find(transactionId: string, actor: PayActor): Promise<PaymentRecord | null> {
    return findOwnPayment(transactionId, actor);
  },
} as const;

export type PaymentsApi = typeof paymentsApi;
export type {
  PayableMethod,
  PaymentNextStep,
  PaymentRecord,
  PaymentSession,
  ReceiptOptions,
  RelayedConfirmation,
  StartPaymentInput,
};
