import { defineModule } from "../../../../src/modules/define.js";
import {
  defineChatUpdateHandler,
  type ChatBotClient,
  type ChatUpdate,
} from "../../../../src/modules/chat_bots/public/index.js";
import { identityApi } from "../../../../src/modules/kernel/public/identities.js";
import { defineNotificationEvent } from "../../../../src/services/notifications/events/define.js";

/**
 * A module that is only what a bot says (M81 T81.16): what a project writes
 * on top of `chat_bots`. It depends on that module, imports its public entry
 * and the kernel's, and contributes a handler for each messenger and one
 * event that is told by chat.
 *
 * The handler signs the sender in by their identity at the messenger and
 * answers through the client it is handed. Everything a test needs to see or
 * to steer is in `greeter`.
 */
export interface Turn {
  updateId: string;
  chatId: string;
  subject: string;
  kind: ChatUpdate["kind"];
  startedAt: number;
  endedAt: number | null;
  userId?: string;
  isNewUser?: boolean;
}

export const greeter: {
  turns: Turn[];
  /** Runs first in every turn: a test's delay, rendezvous or fault. */
  before: ((update: ChatUpdate, bot: ChatBotClient) => Promise<void> | void) | null;
  /** How many handlers are running now, and the most that ever ran at once per chat. */
  running: Map<string, number>;
  mostAtOnce: Map<string, number>;
} = { turns: [], before: null, running: new Map(), mostAtOnce: new Map() };

export function resetGreeter(): void {
  greeter.turns.length = 0;
  greeter.before = null;
  greeter.running.clear();
  greeter.mostAtOnce.clear();
}

const CREATION_CLOSED = "identity.account_creation_closed";

async function handle(provider: string, update: ChatUpdate, bot: ChatBotClient): Promise<void> {
  const turn: Turn = {
    updateId: update.updateId,
    chatId: update.chat.id,
    subject: update.from.subject,
    kind: update.kind,
    startedAt: Date.now(),
    endedAt: null,
  };
  greeter.turns.push(turn);
  const running = (greeter.running.get(turn.chatId) ?? 0) + 1;
  greeter.running.set(turn.chatId, running);
  greeter.mostAtOnce.set(turn.chatId, Math.max(greeter.mostAtOnce.get(turn.chatId) ?? 0, running));
  try {
    await greeter.before?.(update, bot);
    // The four checks before a sign-in (docs/chat-bots.md): it came through
    // the module's route (it is here), the sender is the chat, and nothing is
    // read from the text. A contact and a payment are checked where they are used.
    if (update.kind === "message" && update.chat.private) {
      let signedIn: { userId: string; isNewUser: boolean };
      try {
        signedIn = await identityApi.signIn(
          { provider, subject: update.from.subject },
          {
            profile: { displayName: update.from.displayName ?? "" },
            ...(update.from.locale ? { locale: update.from.locale } : {}),
          },
        );
      } catch (error) {
        // The instance takes no new account from this messenger (the provider
        // is not listed, or registration is closed: the M81 review's Q1). A
        // stranger is told so once; rethrown, the update would be tried again
        // and kept as a failure for an operator, for every stranger who writes.
        if ((error as { messageKey?: string }).messageKey !== CREATION_CLOSED) throw error;
        await bot.sendText(update.chat.id, "No new accounts are taken here.");
        return;
      }
      turn.userId = signedIn.userId;
      turn.isNewUser = signedIn.isNewUser;
      await bot.sendText(
        update.chat.id,
        signedIn.isNewUser ? `Welcome, *${update.from.displayName ?? "you"}*.` : "Hello again.",
        { format: "markdown" },
      );
    }
  } finally {
    turn.endedAt = Date.now();
    greeter.running.set(turn.chatId, (greeter.running.get(turn.chatId) ?? 1) - 1);
  }
}

export const greetOnTelegram = defineChatUpdateHandler({
  key: "chat_greeter.telegram",
  identityProvider: "telegram",
  handle: (update, bot) => handle("telegram", update, bot),
});

export const greetOnBale = defineChatUpdateHandler({
  key: "chat_greeter.bale",
  identityProvider: "bale",
  handle: (update, bot) => handle("bale", update, bot),
});

/** What the fixture tells a person, by chat. */
export const GREETER_PINGED = "chat_greeter.pinged";
export const greeterPinged = defineNotificationEvent({
  key: GREETER_PINGED,
  label: "Greeter pinged",
  description: "The greeter telling a person something in a chat.",
  audience: { user: true },
  group: "community",
  transactional: true,
  channels: ["chat"],
  variables: ["what"],
  defaults: { subject: "Pinged", body: "*Pinged* about {{what}}." },
});

export const chatGreeterModule = defineModule({
  id: "chat_greeter",
  label: "Chat greeter",
  description: "Greets whoever writes to the instance's bots, and signs them in.",
  dependsOn: ["chat_bots"],
  contributes: {
    chatUpdateHandlers: [greetOnTelegram, greetOnBale],
    notificationEvents: [greeterPinged],
  },
});
