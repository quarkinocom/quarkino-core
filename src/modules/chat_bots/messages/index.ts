import { defineCatalogue, type MessageCatalogue } from "../../../i18n/catalogue.js";
import { enChatBots } from "./en/chat-bots.js";
import { faChatBots } from "./fa/chat-bots.js";
import { enChatBotsFeatureLabels } from "./en/feature-labels.js";
import { faChatBotsFeatureLabels } from "./fa/feature-labels.js";

/**
 * The `chat_bots` module's message catalogues (M81 T81.16), loaded only where
 * it is composed. The `chat_bots` namespace is this module's.
 */
export const CHAT_BOTS_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "chat_bots",
    locale: "en",
    messages: { ...enChatBots, ...enChatBotsFeatureLabels },
  }),
  defineCatalogue({
    unit: "chat_bots",
    locale: "fa",
    messages: { ...faChatBots, ...faChatBotsFeatureLabels },
  }),
]);
