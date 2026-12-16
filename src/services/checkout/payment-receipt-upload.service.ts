import { acceptUpload } from "../media/media.service.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { paymentReceiptIntent } from "../media/asset-intent.js";
import { loadPayableOrder } from "./offline-payment.service.js";

/**
 * The door a payment receipt comes through (#1091).
 *
 * 🔴 It did not exist. `POST /checkout/{orderId}/offline-payment/receipt` takes
 * a `receiptAssetId`, and `grep -rn "receipt" src/routes/` found the submit
 * route, the two admin confirm/reject routes, and nothing that accepts bytes.
 * So a customer could not produce a receipt id through any public surface at
 * all, and the field's only reachable values were ids they were never meant to
 * have — which the submit then accepted, because it checked existence and
 * nothing more. The feature was half-built and the half that existed was the
 * unguarded one.
 *
 * Adding the intent check without adding this would have refused every receipt
 * rather than accepting a borrowed one. The two halves land together, the same
 * way #1022's did one issue earlier.
 *
 * ## The same access rule as the submit, and it admits a GUEST
 *
 * `loadPayableOrder` is shared rather than re-derived: a guest holding the
 * order's `cart_token` may claim an offline payment, so a door only signed-in
 * customers could use would leave the guest half of the flow exactly where it
 * was. It also carries the payability check, which is the right shape for an
 * upload — there is no reason to accept bytes against an order that can no
 * longer be paid.
 *
 * ## What the actor check costs, stated rather than discovered
 *
 * `assetReferenceRefusal` binds the asset to the uploader: a guest (`null`) may
 * cite only an unowned upload, and a member only their own. A guest who
 * uploads a receipt and then SIGNS IN before submitting it is therefore refused
 * and has to upload again. That is the price of closing #898's second side —
 * a member claiming a guest's upload — and it is the trade-off the claim
 * evidence door already took. It is recoverable in one step; the alternative is
 * not recoverable at all.
 */
export interface PaymentReceiptUpload {
  orderId: string;
  body: Buffer;
  contentType: string;
  originalName: string;
  /** The verified session's user id, or null for a guest. */
  requesterUserId: string | null;
  /** The raw `cart_token` cookie — a guest's credential for their order (#862). */
  guestToken: string | null;
}

export async function uploadPaymentReceipt(input: PaymentReceiptUpload) {
  const order = await loadPayableOrder(input.orderId, input.requesterUserId, input.guestToken);

  return acceptUpload({
    // The ORDER's organisation, not the caller's: a customer has no acting
    // organisation of their own (#707), and the receipt belongs beside the
    // payment it proves.
    organizationId: order.organizationId,
    body: input.body,
    contentType: input.contentType,
    originalName: input.originalName,
    createdById: input.requesterUserId,
    uploadIntent: paymentReceiptIntent(order.id),
    // 🔒 Private, images and PDFs, 10 MB. A transfer receipt carries an account
    // number, a name and an amount, so it is never served by the public proxy.
    policyKey: POLICY_KEY.PaymentReceipt,
  });
}
