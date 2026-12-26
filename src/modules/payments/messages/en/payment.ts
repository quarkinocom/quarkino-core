/**
 * English catalog — payments (M81 T81.7): a provider, a method, a transaction and a
 * receipt. These were lines of commerce's `checkout.ts` while payments were a
 * part of the shop; the `payment` namespace is this module's now, and every
 * key and text is as it was.
 */
export const enPayment: Readonly<Record<string, string>> = {
  // Payment providers (T29.24).
  "payment.methods_instance_only":
    "The ways to pay are the whole instance's. Act in the instance's own organisation to work with them.",
  "payment.provider_not_registered": "This instance has no such payment provider.",
  "payment.provider_unknown": "That payment method isn't available.",
  "payment.transaction_not_found": "Payment record not found.",
  // Payment methods / paths (T29.25).
  "payment.method_not_found": "Payment method not found.",
  "payment.offline_provider_mismatch":
    "This payment method's offline flag does not match its provider: only the offline provider is offline.",
  "payment.method_key_exists": "A payment method with that key already exists.",
  // Offline / manual payments (T29.25(b)).
  "payment.method_not_offline": "This payment method isn't an offline payment path.",
  "payment.receipt_required": "Please provide a payment reference or upload a receipt.",
  "payment.receipt_asset_not_found": "That receipt file could not be found.",
  "payment.not_claimable": "This payment can no longer accept a receipt.",
  "payment.not_confirmable": "This payment can no longer be confirmed.",
  "payment.outgoing_not_confirmable":
    "This is money going out, not a receipt. It is settled by its refund, not confirmed here.",
  "payment.gateway_not_confirmed":
    "The payment provider has not confirmed this payment, so it cannot be confirmed here. Look it up at the provider.",
  "payment.not_rejectable": "This payment can no longer be rejected.",
};
