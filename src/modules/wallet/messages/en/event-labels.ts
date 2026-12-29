/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enWalletEventLabels: Readonly<Record<string, string>> = {
  "wallet_event.wallet.credited.label": "Wallet credited",
  "wallet_event.wallet.credited.description":
    "When store credit is added to a wallet. Sent to the wallet's owner.",
  "wallet_event.wallet.debited.label": "Wallet debited",
  "wallet_event.wallet.debited.description":
    "When store credit is spent from a wallet or moved out of it. Sent to the wallet's owner.",
  "wallet_event.wallet.hold_expired.label": "Wallet hold expired (ops)",
  "wallet_event.wallet.hold_expired.description":
    "When credit held in a wallet was neither used nor released in time, and is given back. Sent to the operations addresses.",
  "wallet_event.wallet.receipt_provider_refused.label": "A store refused the instance's key (ops)",
  "wallet_event.wallet.receipt_provider_refused.description":
    "When the store that sells top-ups refuses this instance's key, so no top-up bought there is credited. Once a day while it lasts. Sent to the operations addresses.",
  "wallet_event.wallet.reconciliation_mismatch.label":
    "Wallet balance does not match its ledger (ops)",
  "wallet_event.wallet.reconciliation_mismatch.description":
    "When the daily check finds wallets whose balance does not match their history; nothing is changed. Sent to the operations addresses.",
  "wallet_event.wallet.top_up_refund_uncovered.label":
    "Refunded wallet top-up was already spent (ops)",
  "wallet_event.wallet.top_up_refund_uncovered.description":
    "When a store refunds a top-up that was already spent, and the wallet is frozen for an operator to settle. Sent to the operations addresses.",
  "wallet_event.wallet.top_up_reversed.label": "Wallet top-up reversed after a refund (ops)",
  "wallet_event.wallet.top_up_reversed.description":
    "When a store refunds a top-up and its credit is taken out of the wallet again. Sent to the operations addresses.",
};
