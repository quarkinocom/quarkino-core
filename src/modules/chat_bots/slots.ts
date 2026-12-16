import {
  assertChatUpdateHandler,
  assertOneHandlerPerProvider,
  type ChatUpdateHandler,
} from "../../services/chat-bots/define.js";
import { declareSlot, type DeclaredSlot } from "../declared-slots.js";

/**
 * The extension point of the `chat_bots` module's own domain (M81 T81.16,
 * D81.8): what a bot says. Declared where its entries are defined, composed
 * where the module is, and filled by a module that depends on it.
 */
declare module "../contributions.js" {
  interface Contributions {
    /**
     * What answers a bot's conversation (`defineChatUpdateHandler`): one
     * handler for the chats of one identity provider.
     */
    readonly chatUpdateHandlers?: readonly ChatUpdateHandler[];
  }
}

export const CHAT_BOTS_SLOTS: readonly DeclaredSlot[] = [
  declareSlot<ChatUpdateHandler>({
    slot: "chatUpdateHandlers",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertChatUpdateHandler(entry),
    // One identity provider has one handler, whichever units declared them.
    check: (entries) => assertOneHandlerPerProvider(entries),
    info: {
      definedIn: "src/services/chat-bots/define.ts",
      entry: "ChatUpdateHandler",
      task: "M81 T81.16",
      contractTest: "test/contract/chat-update-handlers.test.ts",
      fromOutside: "test/contract/chat-update-handlers.test.ts",
    },
  }),
];
