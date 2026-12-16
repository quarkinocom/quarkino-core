import { global_, purgeable } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * The table the `chat_bots` module owns, classified in every registry that
 * governs data (M81 T81.16). The registries read it whether or not the module
 * is composed: the table exists either way.
 */
export const CHAT_BOTS_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "ChatBotUpdate",
    scope: global_(
      "what a messenger posted to one of the instance's bots. A bot is a notification channel, " +
        "which is the instance's, and the sender is an account, which is instance-wide too: " +
        "there is no organisation to inherit.",
    ),
    personalData: {
      holds: "personal",
      // Filled when the update is handled, from the sender's identity. A row
      // whose sender no account holds names nobody here, and goes by its age.
      link: { by: "column", via: "userId" },
      export: "none",
      erase: "delete",
      reason:
        "the messenger's own copy of what the person wrote to a bot, kept thirty days so a " +
        "second delivery is known for one and an operator can see an update nobody could " +
        "handle. The person has the conversation in their messenger; what the bot did with it " +
        "is in the records that export it (an account, a payment).",
    },
    // Both rows of one person are that person's after a merge.
    merge: "moves",
    retention: purgeable(
      "the record that an update was already received, and what it said. It makes a redelivery " +
        "a no-op, so it is worth as long as a messenger may deliver again, and no longer: it " +
        "holds what a person wrote.",
      // The floor is what the dedupe needs. Both messengers keep an
      // undelivered update for 24 hours; purge inside that and a redelivered
      // payment notice is relayed a second time (the settlement would still
      // settle once, but a handler would answer twice).
      { by: "age", days: 30, floorDays: 2 },
    ),
    purge: {
      key: "chat_bots_updates",
      model: "ChatBotUpdate",
      column: "receivedAt",
      description:
        "What a messenger posted to a bot's webhook: kept so a second delivery of an update is " +
        "known for one, and so an operator can see an update nobody could handle.",
    },
  }),
]);
