/** English catalog — customer wallet / store credit (M29 T29.17). */
export const enWallet: Readonly<Record<string, string>> = {
  // What a wallet the system opens is called (#243): read at each request in
  // the reader's language, and an override of it renames every such wallet.
  "wallet.title.store_credit": "Store credit",
  "wallet.code_taken_other_currency":
    "This customer already has a wallet with the code “{code}” in {currency}, not in the currency asked for.",
  "wallet.idempotency_key_mismatch":
    "The Idempotency-Key header and the body's idempotencyKey must be the same key.",
  "wallet.instance_only":
    "Wallets hold the whole instance's money, so only an operator who speaks for the instance may see them all.",
  "wallet.not_found": "Wallet not found.",
  "wallet.hold_not_found": "That wallet hold was not found.",
  "wallet.hold_not_active": "That wallet hold is no longer active.",
  "wallet.insufficient_funds": "This wallet does not have enough available balance.",
  "wallet.invalid_amount": "The amount must be a positive whole number.",
  "wallet.amount_too_large":
    "That amount, or the balance it would leave, is more than a wallet can hold.",
  "wallet.balance_drift": "The wallet balance is being recalculated — please try again.",
  "wallet.currency_mismatch": "The wallet currency does not match.",
  "wallet.transfer_same_wallet": "A transfer needs two different wallets.",
  "wallet.frozen": "This wallet is frozen and cannot be used right now.",
  "wallet.reason_required": "A reason is required for this adjustment.",
  "wallet.cannot_adjust_own":
    "You cannot adjust your own wallet. Ask another administrator to make this adjustment.",
  "wallet.deposit_not_found": "That top-up was not found.",
  "wallet.deposit_choose_one": "Send either an amount or a top-up product, not both.",
  "wallet.deposit_amount_unavailable": "A top-up of a free amount is not available here.",
  "wallet.deposit_products_unavailable": "Top-up products are not available here.",
  "wallet.top_up_product_not_found": "That top-up product was not found.",
  "wallet.top_up_product_key_taken": "A top-up product with that key already exists.",
  "wallet.top_up_product_currency": "That top-up product is in another currency than this wallet.",
  "wallet.top_up_product_unsellable":
    "A top-up product can be switched on only when it is sold at a connected store or through a payment method that is available here.",
  "wallet.top_up_store_incomplete": "A store needs both its provider and its product id.",
  "wallet.top_up_price_below_minimum": "The price is below the minimum of {minimum}.",
  "wallet.top_up_method_unavailable":
    "This top-up product cannot be bought through a payment method.",
  "wallet.top_up_method_required": "Choose a payment method to buy this top-up product.",
  "wallet.receipt_provider_unavailable": "No store is connected that can verify this purchase.",
  "wallet.deposit_not_by_receipt": "That top-up is not confirmed with a receipt.",
  "wallet.deposit_closed": "That top-up is closed.",
  "wallet.receipt_mismatch": "That receipt is not for this top-up.",
  "wallet.receipt_refunded": "That purchase was refunded.",
  "wallet.receipt_already_used": "That receipt was already used for a top-up.",
  "wallet.no_exchange_rate": "No exchange rate is available for that currency pair.",
  // The contract other modules call (M80 T80.3).
  "wallet.unknown_kind": 'No module declares the wallet entry kind "{kind}".',
  "wallet.kind_wrong_direction":
    'The wallet entry kind "{kind}" cannot be written as a {direction}.',
  "wallet.idempotency_mismatch":
    "That idempotency key was already used for a different wallet movement.",
  "wallet.charge_not_found": "No charge was made with that idempotency key.",
  "wallet.charge_timed_out": "The charge took too long and was released. Nothing was taken.",
  "wallet.no_wallet": "This account has no wallet in that currency.",
  "wallet.charge_in_progress": "A charge with that idempotency key is already running.",
  "wallet.idempotency_key_required": "A wallet movement needs an idempotency key.",
  "wallet.reference_required": "A wallet movement needs the record it is about: a type and an id.",
  "wallet.invalid_timeout": "The time a charge may take must be a positive number of milliseconds.",
  "wallet.entry_not_found": "That wallet entry was not found.",
  "wallet.invalid_range": "The range ends before it begins.",
  // What a statement calls each kind of entry the wallet writes by itself.
  "wallet.kind.admin_adjust": "Adjustment",
  "wallet.kind.deposit": "Top-up",
  "wallet.kind.transfer": "Transfer",
  "wallet.kind.deposit_reversal": "Top-up reversed",
  "wallet.kind.account_merge_out": "Moved to your merged account",
  "wallet.kind.account_merge_in": "Moved from your merged account",
  // The words the system itself writes as an entry's reason, one for each
  // sentence of WALLET_ENTRY_REASON (`src/modules/wallet/public/entry-reasons.ts`).
  "wallet.entry_reason.top_up": "Wallet top-up",
  "wallet.entry_reason.top_up_refunded": "Top-up refunded",
  "wallet.entry_reason.transfer": "Transfer between wallets",
  "wallet.entry_reason.conversion": "Conversion between wallets",
  "wallet.entry_reason.account_merge": "Accounts merged",
  "wallet.entry_reason.checkout": "Paid at checkout",
};
