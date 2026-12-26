import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { findAssetById, markAssetIntentsUsed } from "../../repositories/media/asset.repository.js";
import { findPaymentMethodsByKeys } from "../../repositories/payments/payment-method.repository.js";
import {
  claimPaymentTransaction,
  findPaymentTransactionById,
} from "../../repositories/payments/payment-transaction.repository.js";
import type { PayActor } from "../../modules/payments/public/payables.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { ASSET_INTENT_KIND, assetIntent, assetReferenceRefusal } from "../media/asset-intent.js";
import { acceptUpload } from "../media/media.service.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { payableKind } from "./payable-registry.js";
import { notifyOpsOfReceipt } from "./payment-notify.js";

/**
 * The payer's proof of an offline payment, for a payment of any kind
 * (M81 T81.8): the receipt's bytes, and the claim that moves the attempt from
 * PENDING to CLAIMED for an operator to confirm. Until 2.0.0 both were written
 * against an order (`/checkout/{orderId}/offline-payment…`), so nothing else
 * could be paid by a transfer.
 *
 * The receipt is bound to ONE payment (#1091): its upload intent is
 * `payment_receipt:<transactionId>`, so a receipt uploaded for one payment
 * cannot be claimed on another, and it is spent when it is claimed. The shop's
 * order routes keep the intent they had (`payment_receipt:<orderId>`) and pass
 * it in.
 */

/** The intent a receipt for this payment is uploaded and claimed under. */
export const receiptIntentFor = (transactionId: string): string =>
  assetIntent(ASSET_INTENT_KIND.PaymentReceipt, transactionId);

const paymentNotFound = () => new NotFoundError({ messageKey: "payments.payment_not_found" });

/**
 * Whether the attempt is one a receipt is the proof of: started through an
 * offline method, where a person pays outside any gateway. A gateway's attempt
 * is settled by the gateway's word and never by a payer's claim.
 */
export async function awaitsReceipt(transaction: PaymentTransaction): Promise<boolean> {
  if (transaction.status !== "PENDING" && transaction.status !== "CLAIMED") return false;
  if (transaction.direction !== "IN") return false;
  if (transaction.methodKey) {
    // The method the payer started it through, trashed or not (F-168): a method
    // an operator has since put in the trash still names the payments made
    // through it, and a payer who already holds the instructions is not turned
    // away. A key changed since is carried to the attempts by the rename itself.
    const [method] = await findPaymentMethodsByKeys([transaction.methodKey]);
    return method ? method.isOffline : transaction.providerKey === "offline";
  }
  return transaction.providerKey === "offline";
}

/**
 * The attempt, for the person it belongs to. Another person's and an unknown
 * one are the same 404. `authorised`: the calling module has decided who may
 * act on the record (a guest holding an order's own token has no account for
 * the attempt to name).
 */
export async function ownPayment(
  transactionId: string,
  actor: PayActor,
  authorised = false,
): Promise<PaymentTransaction> {
  const transaction = await findPaymentTransactionById(transactionId);
  if (!transaction || transaction.direction !== "IN") throw paymentNotFound();
  if (!authorised && (actor.userId === null || transaction.userId !== actor.userId)) {
    throw paymentNotFound();
  }
  return transaction;
}

async function receiptable(
  transactionId: string,
  actor: PayActor,
  authorised: boolean,
): Promise<PaymentTransaction> {
  const transaction = await ownPayment(transactionId, actor, authorised);
  if (!(await awaitsReceipt(transaction))) {
    throw new ConflictError({ messageKey: "payments.not_awaiting_receipt" });
  }
  return transaction;
}

export interface ReceiptOptions {
  /** See {@link ownPayment}. Never set from a request. */
  readonly authorised?: boolean;
  /** The intent the receipt was uploaded under, where it is not the payment's own. */
  readonly uploadIntent?: string;
}

export interface ReceiptUpload {
  body: Buffer;
  contentType: string;
  originalName: string;
}

/**
 * The receipt's bytes. 🔒 Private, images and PDFs, 10 MB: a transfer receipt
 * carries an account number, a name and an amount, so it is never served by
 * the public proxy. An operator who may review the payment reads it at the
 * desk, and nobody else does.
 */
export async function uploadReceipt(
  transactionId: string,
  file: ReceiptUpload,
  actor: PayActor,
  options: ReceiptOptions = {},
) {
  const transaction = await receiptable(transactionId, actor, options.authorised ?? false);
  // Beside the record it proves a payment for, where that has an organisation;
  // a payer has no acting organisation of their own (#707).
  const payable = transaction.relatedId
    ? await payableKind(transaction.relatedType)?.describe(transaction.relatedId)
    : null;
  return acceptUpload({
    organizationId: payable?.organizationId ?? ROOT_ORGANIZATION_ID,
    body: file.body,
    contentType: file.contentType,
    originalName: file.originalName,
    createdById: actor.userId,
    uploadIntent: options.uploadIntent ?? receiptIntentFor(transaction.id),
    policyKey: POLICY_KEY.PaymentReceipt,
  });
}

/**
 * The payer submits proof: a bank reference, an uploaded receipt, or both. The
 * attempt moves to CLAIMED, once, and the desk is told once. A second proof for
 * an attempt already claimed is kept on the row and moves nothing. Proof sent
 * in two steps adds up: a half that is given replaces the one before it, and a
 * half that is left out leaves it as it was (F-165).
 */
export async function submitReceipt(
  transactionId: string,
  input: { reference?: string | null; receiptAssetId?: string | null },
  actor: PayActor,
  options: ReceiptOptions = {},
): Promise<{ transaction: PaymentTransaction; changed: boolean }> {
  const transaction = await receiptable(transactionId, actor, options.authorised ?? false);

  const reference = input.reference?.trim() || null;
  const receiptAssetId = input.receiptAssetId?.trim() || null;
  if (!reference && !receiptAssetId) {
    throw new ValidationError(
      { receipt: "payment.receipt_required" },
      { messageKey: "payment.receipt_required" },
    );
  }
  if (receiptAssetId) {
    /*
     * 🔴 This checked that the row EXISTED and nothing else (#1091), so any
     * asset id in the instance could be attached to a payment as its proof,
     * and the operator who opens the payment to confirm it is shown that file.
     *
     * The reasons are deliberately collapsed into ONE message. A refusal that
     * distinguished "no such asset" from "not yours" from "another payment's"
     * would be an oracle for which ids exist.
     */
    const asset = await findAssetById(receiptAssetId);
    const intent = options.uploadIntent ?? receiptIntentFor(transaction.id);
    if (assetReferenceRefusal(asset, intent, actor.userId) !== null) {
      throw new ValidationError(
        { receiptAssetId: "payment.receipt_asset_not_found" },
        { messageKey: "payment.receipt_asset_not_found" },
      );
    }
    // The intent is single-use, so a receipt cannot be submitted a second time.
    await markAssetIntentsUsed([receiptAssetId]);
  }

  const claimed = await claimPaymentTransaction(transaction.id, {
    ...(reference ? { bankRef: reference } : {}),
    ...(receiptAssetId ? { receiptAssetId } : {}),
  });
  if (claimed.changed) await notifyOpsOfReceipt(claimed.transaction);
  return claimed;
}
