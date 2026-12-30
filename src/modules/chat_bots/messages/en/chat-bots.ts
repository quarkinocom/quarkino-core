/** English catalogue of the `chat_bots` module (M81 T81.16). */
export const enChatBots: Readonly<Record<string, string>> = {
  "chat_bots.invoice_provider": "In-chat invoice (messenger bot)",
  "chat_bots.provider": "Messenger bot (Telegram or Bale)",
  "chat_bots.channel.dialect": "Messenger (telegram or bale)",
  "chat_bots.channel.dialect_pattern": "Must be one of the supported messengers: telegram or bale.",
  "chat_bots.channel.token": "Bot token",
  "chat_bots.channel.wallet_token": "Payment token (the bot's wallet token)",
  "chat_bots.channel.webhook_secret": "Webhook secret (set by chat:webhook:set)",
  "chat_bots.channel.webhook_secret_before":
    "Earlier webhook secret (kept while the messenger has not answered)",
  "chat_bots.channel.webhook_url": "Webhook address (set by chat:webhook:set)",
  "chat_bots.identity.telegram": "Telegram",
  "chat_bots.identity.bale": "Bale",
  "chat_bots.invoice.not_payable": "This invoice can no longer be paid. Please ask for a new one.",
  "chat_bots.invoice.refund_unsupported":
    "A payment taken by a messenger's invoice is not refunded from here. Return it from the wallet it was received in.",
  "chat_bots.bots_are_the_instances":
    "The bots belong to the instance. Act in its main organisation.",
  "chat_bots.webhook.busy": "The webhook is being set by somebody else. Try again shortly.",
  "chat_bots.webhook.not_configured": "The bot has no messenger or no token yet.",
  "chat_bots.webhook.refused":
    "The messenger did not accept the webhook (code {code}). Nothing was changed.",
  "chat_bots.webhook.unanswered":
    "The messenger did not answer, so we don't know whether it took the change. Messages still come in. Try again to finish it.",
  "chat_bots.update.not_found": "No such update.",
  "chat_bots.update.not_retryable":
    "Only a failed or kept update can be tried again (this one is {status}).",
  "chat_bots.update.not_settleable":
    "Only a failed or kept update can be settled (this one is {status}).",
  "chat_bots.update.status_word.PENDING": "waiting for its turn",
  "chat_bots.update.status_word.HANDLED": "handled already",
  "chat_bots.update.status_word.FAILED": "failed",
  "chat_bots.update.status_word.KEPT": "kept",
  "chat_bots.update.status_word.UNHANDLED": "of a kind nothing handles",
  "chat_bots.update.status_word.SETTLED": "settled already",
};
