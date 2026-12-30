import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Store-credit events (M29 T29.18). A customer must see when their wallet balance
 * moves — a top-up landed, a refund came back as credit, staff adjusted it, or a
 * transfer went out. Fired once per ledger entry (deduped by its id), so a
 * retried producer or a redelivered webhook never double-notifies. The payload
 * carries only the amount, currency and new balance — never a rule blob or a
 * secret.
 */
export const walletEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "wallet.credited",
    label: "Wallet credited",
    description: "Tells the customer store credit was added to a wallet.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["formattedAmount", "formattedBalance", "amount", "currency", "balance", "reason"],
    defaults: {
      subject: "{{formattedAmount}} added to your wallet",
      body: "<p>{{formattedAmount}} was added to your wallet. Your balance is now <strong>{{formattedBalance}}</strong>.</p>",
    },
  }),
  defineNotificationEvent({
    key: "wallet.debited",
    label: "Wallet debited",
    description: "Tells the customer store credit was spent from or moved out of a wallet.",
    audience: { user: true },
    group: "money",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["formattedAmount", "formattedBalance", "amount", "currency", "balance", "reason"],
    defaults: {
      subject: "{{formattedAmount}} used from your wallet",
      body: "<p>{{formattedAmount}} was used from your wallet. Your balance is now <strong>{{formattedBalance}}</strong>.</p>",
    },
  }),
  // M80 T80.3: the two things about a ledger an operator is told, because no
  // customer can see them and no request will surface them.
  defineNotificationEvent({
    key: "wallet.hold_expired",
    transactional: true,
    label: "Wallet hold expired (ops)",
    description:
      "A hold nobody captured or released in time was given back by the sweep. Names the hold, " +
      "the wallet, the amount and the record it was for: whether the person got what the hold was " +
      "to pay for is not something the wallet knows.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: ["holdId", "walletId", "amountMinor", "referenceType", "referenceId", "heldSince"],
    defaults: {
      subject: "A wallet hold expired and was released ({{referenceType}} {{referenceId}})",
      body:
        "<p>Hold <strong>{{holdId}}</strong> of {{amountMinor}} (minor units) on wallet " +
        "{{walletId}}, placed at {{heldSince}} for <strong>{{referenceType}} {{referenceId}}</strong>, " +
        "was neither captured nor released in time. It has been released: nothing was taken.</p>" +
        "<p>Check whether what it was to pay for was delivered.</p>",
    },
  }),
  defineNotificationEvent({
    key: "wallet.reconciliation_mismatch",
    transactional: true,
    label: "Wallet balance does not match its ledger (ops)",
    description:
      "The daily reconciliation found wallets whose stored balance is not the sum of their " +
      "ledger, or not what their last entry left. Nothing is frozen or corrected by the job.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: ["count", "wallets"],
    defaults: {
      subject: "{{count}} wallet balance(s) do not match the ledger",
      body:
        "<p>The wallet reconciliation found <strong>{{count}}</strong> wallet(s) whose stored " +
        "balance the ledger does not explain:</p><p>{{wallets}}</p>" +
        "<p>Nothing was changed. A write to such a wallet is refused until the two agree.</p>",
    },
  }),
  // M80 T80.5: a store took a purchase back after the wallet was credited for
  // it. Two outcomes, and an operator is told of both: nobody else can see them.
  defineNotificationEvent({
    key: "wallet.top_up_reversed",
    transactional: true,
    label: "Wallet top-up reversed after a refund (ops)",
    description:
      "A store refunded a purchase a wallet had been credited for, and the credit was debited " +
      "again. Names the deposit, the wallet, its owner, the amount and the store's purchase id.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: [
      "depositId",
      "walletId",
      "userId",
      "amountMinor",
      "currency",
      "providerKey",
      "purchaseId",
    ],
    defaults: {
      subject: "A wallet top-up was reversed after a refund (deposit {{depositId}})",
      body:
        "<p>{{providerKey}} reported purchase <strong>{{purchaseId}}</strong> as refunded. The " +
        "top-up it paid for (deposit {{depositId}}, {{amountMinor}} {{currency}} in minor " +
        "units) was debited again from wallet {{walletId}} of user {{userId}}.</p>",
    },
  }),
  defineNotificationEvent({
    key: "wallet.top_up_refund_uncovered",
    transactional: true,
    label: "Refunded wallet top-up was already spent (ops)",
    description:
      "A store refunded a purchase whose credit the wallet no longer holds. Nothing was taken " +
      "below zero: the wallet was frozen and is left for an operator to settle.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: [
      "depositId",
      "walletId",
      "userId",
      "amountMinor",
      "currency",
      "providerKey",
      "purchaseId",
    ],
    defaults: {
      subject: "A refunded wallet top-up was already spent (deposit {{depositId}})",
      body:
        "<p>{{providerKey}} reported purchase <strong>{{purchaseId}}</strong> as refunded, but " +
        "wallet {{walletId}} of user {{userId}} no longer holds the {{amountMinor}} " +
        "{{currency}} (minor units) that deposit {{depositId}} credited.</p>" +
        "<p>The wallet has been <strong>frozen</strong>. Settle it by hand, then unfreeze it.</p>",
    },
  }),
  defineNotificationEvent({
    key: "wallet.receipt_provider_refused",
    transactional: true,
    label: "A store refused the instance's key (ops)",
    description:
      "The store a top-up is bought in refused the key this instance holds for it: revoked, or " +
      "made for another app. No purchase can be verified, so no top-up bought there is credited, " +
      "until an operator replaces the key. Sent once a day while it lasts.",
    audience: { admin: true },
    group: "ops_platform",
    channels: ["EMAIL_SMTP"],
    variables: ["providerKey", "httpStatus"],
    defaults: {
      subject: "The store {{providerKey}} refused this instance's key",
      body:
        "<p>The store <strong>{{providerKey}}</strong> answered HTTP {{httpStatus}} to this " +
        "instance's key. Purchases made there cannot be verified, so their top-ups stay " +
        "pending and nothing is credited.</p>" +
        "<p>Make a new key in the store's developer panel and save it in the wallet's settings. " +
        "A pending top-up is confirmed by sending its receipt again.</p>",
    },
  }),
];
