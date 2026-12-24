import { defineFeature } from "../features/define.js";
import type { FeatureDefinition } from "../features/types.js";

/**
 * The `chat_bots` module's feature (M81 T81.16).
 *
 * It switches what the module opens to the outside: the webhook a messenger
 * posts to, and the two identity providers a person signs in through from a
 * chat. Off, the webhook answers 404 and nobody is signed in by a messenger.
 * Whether a notification may be SENT to a chat is the kernel's switch for the
 * kind, `chat_notifications`, as for every other provider of it.
 */
export const CHAT_BOTS_FEATURE = "chat_bots";

export const chatBotsFeatures: FeatureDefinition[] = [
  defineFeature({
    key: CHAT_BOTS_FEATURE,
    label: "Messenger bots",
    labelKey: "chat_bots_feature.chat_bots.label",
    description:
      "Receive what people write to the instance's bots in a messenger (Telegram, Bale), sign a person in by their identity there, and take a payment by the messenger's in-chat invoice. Sending a notification to a chat is switched by chat notifications.",
    descriptionKey: "chat_bots_feature.chat_bots.description",
    group: "notifications",
    // Off by default: a webhook is opened after a bot is configured.
    defaultEnabled: false,
    capability: null,
  }),
];
