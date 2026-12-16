import { acceptUpload } from "../../media/media.service.js";
import { POLICY_KEY } from "../../media/policy-defaults.js";
import { claimEvidenceIntent } from "../../media/asset-intent.js";
import { loadMyOrder } from "../order-read.service.js";

/**
 * The door a return's evidence comes through (#1022).
 *
 * 🔴 It did not exist, and its absence is the reason the evidence requirement
 * could never be satisfied with real evidence. Three return reasons demand
 * photographs; `raiseClaim` enforced that by COUNTING the ids in the request,
 * and there was no endpoint through which a customer could produce an asset at
 * all — the only upload paths are a form field, a UGC attachment and the
 * operator's own media library. So the requirement was satisfiable only with a
 * string, which is exactly what it was being satisfied with.
 *
 * Adding the resolution and the owner check without adding this would have
 * refused every evidence-bearing claim instead of accepting a fake one. The
 * two halves land together.
 *
 * ## Scoped to the ORDER, not to the claim
 *
 * The evidence is uploaded BEFORE the claim exists: a customer photographs the
 * damage, then raises the return that cites it. So the upload is bound to the
 * order — which the caller must already own, by the same read the claim itself
 * uses — and `raiseClaim` refuses any id not stamped for that order.
 */
export interface ClaimEvidenceUpload {
  orderId: string;
  body: Buffer;
  contentType: string;
  originalName: string;
  userId: string;
}

export async function uploadClaimEvidence(input: ClaimEvidenceUpload) {
  // The same 404 the claim route gives for somebody else's order, and for the
  // same reason: an id oracle over orders is worth more to an attacker than
  // the upload is.
  const order = await loadMyOrder(input.userId, input.orderId);

  return acceptUpload({
    // The order's organisation, matching the claim the evidence will hang off
    // — a customer has no acting organisation of their own (#707).
    organizationId: order.organizationId,
    body: input.body,
    contentType: input.contentType,
    originalName: input.originalName,
    createdById: input.userId,
    uploadIntent: claimEvidenceIntent(order.id),
    // 🔒 Private, images and PDFs, 10 MB. A damage photograph is of somebody's
    // purchase and usually of their home, so it is never served by the public
    // proxy.
    policyKey: POLICY_KEY.ClaimEvidence,
  });
}
