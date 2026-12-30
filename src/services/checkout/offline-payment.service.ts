import { assertMayActOnOrder } from "./order-access.js";
import {
  appendOrderEvent,
  findOrderById,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { paymentReceiptIntent } from "../media/asset-intent.js";
import {
  countClosedOrderAttemptsByMethod,
  findLatestPaymentTransactionFor,
  findPaymentMethodByKey,
  getPaymentProvider,
  paymentsApi,
  settlePaymentByProviderRef,
} from "../../modules/payments/public/index.js";
import { takesPayment } from "../order/order-balance.js";
import { wasSettled } from "../order/money-by-hand.js";
import { paymentAttemptsOf } from "../order/open-attempts.js";
import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * Offline / manual payments (M29 T29.25) — the path the money moves OUTSIDE a
 * gateway: the customer starts an attempt against an offline payment method,
 * pays by bank transfer, submits the receipt (moving the attempt to CLAIMED),
 * and an admin confirms it (CLAIMED → CONFIRMED), which drives the order to paid
 * through the SAME workflow the Stripe webhook uses. No money is created here —
 * confirmation is idempotent, so a double-click settles the order exactly once.
 *
 * This file is the customer's half, and the shop's: the claim is made against
 * an ORDER, at the routes under `/checkout` a shop's client already calls. The
 * attempt and the claim themselves are made through `paymentsApi`, as a
 * payment for any record is (M81 T81.8); what is kept here is who may act on
 * an order and the answers these routes have always given. The operator's
 * confirmation and refusal are the payments module's
 * (`services/payments/payment-settlement.service.ts`), which tells the order
 * through its payable kind.
 */

export interface OfflinePaymentView {
  transactionId: string;
  trackingCode: string | null;
  status: PaymentTransaction["status"];
  providerKey: string;
  amountMinor: number;
  currencyCode: string;
  /** How to pay — the method's description / bank details, shown to the customer. */
  instructions: string | null;
}

/**
 * The order, if this caller may act on it (#862).
 *
 * The rule is `assertMayActOnOrder` and lives in ONE place now. This function
 * used to carry its own sentence — "a guest order is authorised by its id alone"
 * — which was the same policy as `payment.service.ts` stated independently, and
 * the duplication is why `POST /checkout/{orderId}/offline-payment/receipt`
 * arrived behind it without the trade-off being re-examined. That endpoint is
 * where a caller asserts money has MOVED, and an operator's queue exists to act
 * on the assertion.
 */
/**
 * Exported since #1091: the receipt UPLOAD door needs the same answer to "may
 * this caller act on this order" as the receipt SUBMIT door, and two copies of
 * a rule about a money-moving action is the duplication `order-access.ts`'s own
 * header describes as how a third endpoint arrived behind it unexamined.
 */
export async function loadPayableOrder(
  orderId: string,
  requesterUserId: string | null,
  guestToken: string | null,
): Promise<OrderWithDetail> {
  const order = await findOrderById(orderId);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  await assertMayActOnOrder(order, { requesterUserId, guestToken });
  if (!(await takesPayment(order))) {
    throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  }
  return order;
}

/**
 * Begin an offline payment for an order against an offline method. Records a
 * PENDING transaction through the offline provider (which moves no money) and
 * mirrors the provider onto the order so a receipt and confirmation find it back.
 * Idempotent by `order-offline:<orderId>:<method>:<n>`, where `n` counts this
 * method's attempts that ended without money (#9: F-105): a repeat while one is
 * open returns it, a transfer that was refused can be sent again, and a second
 * transfer method is an attempt of its own. The key was `order-offline:<id>`,
 * so a refused transfer answered `payments.attempt_closed` for ever and the
 * second method got the first one's row.
 */
export async function startOfflinePaymentForOrder(
  orderId: string,
  requesterUserId: string | null,
  paymentMethodKey: string,
  /** The raw `cart_token` cookie — a guest's credential for their order (#862). */
  guestToken: string | null = null,
): Promise<OfflinePaymentView> {
  const order = await loadPayableOrder(orderId, requesterUserId, guestToken);

  const method = await findPaymentMethodByKey(paymentMethodKey.trim());
  if (!method || !method.enabled) {
    throw new NotFoundError({ messageKey: "payment.method_not_found" });
  }
  if (!method.isOffline) {
    throw new ValidationError(
      { paymentMethodKey: "payment.method_not_offline" },
      { messageKey: "payment.method_not_offline" },
    );
  }
  const provider = getPaymentProvider(method.providerKey);
  // 🔴 The fields map was EMPTY here (#932), which is a 422 promising a field
  // and delivering none — the one failure mode the `details.fields` contract
  // has. The provider key is the METHOD's stored column, not anything the
  // caller typed, so the honest field is the one they did type: they named a
  // payment method this instance has mis-configured.
  if (!provider) {
    throw new ValidationError(
      { paymentMethodKey: "payment.provider_unknown" },
      { messageKey: "payment.provider_unknown" },
    );
  }

  // Offline covers whatever store credit did not (parity with the card path).
  const payableCents = order.totalCents - order.walletAppliedCents - order.paidCents;
  if (payableCents <= 0) throw new ConflictError({ messageKey: "checkout.order_not_payable" });

  // One attempt for what the order owes, recorded through the offline provider
  // (which moves no money). Who may act on the order was decided above, a guest
  // holding its token included. The order mirrors the provider and its
  // reference through its payable kind, so a receipt and a confirmation find it
  // back.
  const session = await paymentsApi.start({
    payable: { kind: "order", id: order.id },
    methodKey: method.key,
    actor: { userId: requesterUserId, guestToken },
    authorised: true,
    idempotencyKey: `order-offline:${order.id}:${method.key}:${
      wasSettled(order)
        ? await nextBalanceTransfer(order.id, method.key, payableCents)
        : await countClosedOrderAttemptsByMethod(order.id, method.key)
    }`,
  });

  return {
    transactionId: session.transactionId,
    trackingCode: session.trackingCode,
    status: session.status,
    providerKey: provider.key,
    amountMinor: session.amountMinor,
    currencyCode: session.currencyCode,
    instructions: method.description ?? null,
  };
}

/**
 * The number of a transfer towards the balance of a settled order (#79). The
 * transfer that paid the order counts as well, or its row would be found under
 * this one's key. One still open is found again; one with no receipt yet, for
 * another amount than is owed now, is closed first and makes room for the right
 * one. A receipt already sent is the operator's to decide: it is found again.
 */
async function nextBalanceTransfer(
  orderId: string,
  methodKey: string,
  owedMinor: number,
): Promise<string> {
  const attempts = (await paymentAttemptsOf(orderId)).filter((one) => one.methodKey === methodKey);
  const open = attempts.find((one) => one.status === "PENDING" || one.status === "CLAIMED");
  if (!open) return `${attempts.length}`;
  if (open.status === "PENDING" && open.amountMinor !== owedMinor && open.providerRef) {
    await settlePaymentByProviderRef(
      open.providerRef,
      "CANCELLED",
      {
        source: "order-offline:amount-changed",
        reason: "The amount due changed; a new transfer was started for the balance.",
      },
      open.providerKey,
    );
    return `${attempts.length}`;
  }
  return `${attempts.length - 1}`;
}

/**
 * The customer submits proof of an offline payment — a bank reference and/or an
 * uploaded receipt image — moving the attempt to CLAIMED for an admin to confirm.
 * At least one proof is required; a referenced asset must exist.
 */
export async function submitOrderPaymentReceipt(
  orderId: string,
  requesterUserId: string | null,
  input: { reference?: string | null; receiptAssetId?: string | null },
  /** The raw `cart_token` cookie — a guest's credential for their order (#862). */
  guestToken: string | null = null,
): Promise<OfflinePaymentView> {
  const order = await loadPayableOrder(orderId, requesterUserId, guestToken);

  const reference = input.reference?.trim() || null;
  const receiptAssetId = input.receiptAssetId?.trim() || null;
  if (!reference && !receiptAssetId) {
    throw new ValidationError(
      { receipt: "payment.receipt_required" },
      { messageKey: "payment.receipt_required" },
    );
  }
  const transaction = await findLatestPaymentTransactionFor("order", order.id, "IN");
  if (!transaction || transaction.providerKey !== "offline") {
    throw new NotFoundError({ messageKey: "payment.transaction_not_found" });
  }
  if (transaction.status !== "PENDING" && transaction.status !== "CLAIMED") {
    throw new ConflictError({ messageKey: "payment.not_claimable" });
  }

  // The claim, as a receipt for any payment is claimed (M81 T81.8). The
  // receipt was uploaded for this ORDER (`payment-receipt-upload.service.ts`),
  // so its intent is the order's: an asset uploaded for another order, with no
  // intent, by somebody else or already spent is refused there with one
  // message (#1091), and the desk is told a receipt is waiting.
  const { payment, changed } = await paymentsApi.submitReceipt(
    transaction.id,
    { reference, receiptAssetId },
    { userId: requesterUserId, guestToken },
    { authorised: true, uploadIntent: paymentReceiptIntent(order.id) },
  );
  if (changed) {
    await appendOrderEvent(order.id, {
      type: "payment_receipt_submitted",
      messageKey: "order.event.payment_receipt_submitted",
    });
  }
  return {
    transactionId: payment.transactionId,
    trackingCode: transaction.trackingCode,
    status: payment.status,
    providerKey: transaction.providerKey,
    amountMinor: payment.amountMinor,
    currencyCode: payment.currencyCode,
    instructions: null,
  };
}
