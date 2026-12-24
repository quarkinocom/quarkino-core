/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enWalletEventLabels: Readonly<Record<string, string>> = {
  "wallet_event.wallet.credited.label": "Wallet credited",
  "wallet_event.wallet.debited.label": "Wallet debited",
  "wallet_event.wallet.hold_expired.label": "Wallet hold expired (ops)",
  "wallet_event.wallet.receipt_provider_refused.label": "A store refused the instance's key (ops)",
  "wallet_event.wallet.reconciliation_mismatch.label":
    "Wallet balance does not match its ledger (ops)",
  "wallet_event.wallet.top_up_refund_uncovered.label":
    "Refunded wallet top-up was already spent (ops)",
  "wallet_event.wallet.top_up_reversed.label": "Wallet top-up reversed after a refund (ops)",
};
