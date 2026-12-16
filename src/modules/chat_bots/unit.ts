import { chatBotsFeatures } from "../../services/chat-bots/features.js";
import type { UnitInput } from "../types.js";
import { CHAT_BOTS_DOMAIN } from "./domain.js";
import { CHAT_BOTS_CATALOGUES } from "./messages/index.js";
import { CHAT_BOTS_MODELS } from "./models.js";
import { CHAT_BOTS_SLOTS } from "./slots.js";

/**
 * The `chat_bots` module's light half (M81 T81.16, D81.8, D81.13): who it is
 * and what it contributes, with none of its routes or its worker.
 *
 * **Opt-in.** An instance has it only where `QUARKINO_MODULES` names it. Most
 * instances have no bot, and this module opens a route a messenger posts to
 * and holds a bot's token: neither is there by default.
 *
 * It depends on `payments` for the in-chat invoice, which is a payment
 * provider on that module's contract; `payments` depends on `wallet`, and an
 * operator names all three.
 */
export const CHAT_BOTS_UNIT = {
  id: "chat_bots",
  label: "Messenger bots",
  description:
    "A messenger's bot (Telegram, Bale) as a notification channel, a webhook that receives its updates once and in each chat's order, an identity provider per messenger, and the messenger's in-chat invoice as a payment provider. What a bot says is another module's handler.",
  dependsOn: ["payments"],
  optIn: true,
  features: chatBotsFeatures,
  contributes: {
    ...CHAT_BOTS_DOMAIN,
    messages: CHAT_BOTS_CATALOGUES,
    models: CHAT_BOTS_MODELS,
    slots: CHAT_BOTS_SLOTS,
  },
} satisfies UnitInput;
