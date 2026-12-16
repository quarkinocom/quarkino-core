import type { ChatButton } from "../../modules/kernel/public/notification-channels.js";

/**
 * What a module writes to answer a bot's conversation (M81 T81.16, D81.8).
 *
 * The `chat_bots` module receives a messenger's updates: it checks the
 * webhook's proof, drops a duplicate, and keeps a chat's updates in order and
 * one at a time. A project's module is then only what the bot says: one
 * handler, for the identity provider its bots are of.
 */

/** One update, as a handler is given it. */
export interface ChatUpdate {
  readonly channelId: string;
  readonly updateId: string;
  /** The sender's subject at the channel's identity provider. */
  readonly from: {
    readonly subject: string;
    readonly displayName: string | null;
    readonly locale: string | null;
  };
  /**
   * The chat it was sent in. `private` is true where the chat is the sender's
   * own with the bot: only then is the sender the chat, and only then may a
   * handler treat what it reads as that person's alone.
   */
  readonly chat: { readonly id: string; readonly private: boolean };
  readonly kind: "message" | "button" | "contact" | "payment" | "other";
  /** The messenger's own object, as it sent it. Untrusted input. */
  readonly raw: unknown;
}

export interface InvoiceRequest {
  readonly chatId: string;
  /** What `paymentsApi.start` answered as `next.reference` for a `relay` step. */
  readonly reference: string;
  /** What is being paid for, as the payer reads it. 1 to 32 characters. */
  readonly title: string;
  /** 1 to 255 characters. */
  readonly description: string;
  readonly photoUrl?: string;
}

/** A channel's bot, as a handler speaks through it. */
export interface ChatBotClient {
  readonly channelId: string;
  /**
   * Call any method of the bot's API with the channel's token, counted
   * against the channel's rate. Answers the API's `result`; throws a
   * `ChatBotApiError` where it is refused.
   */
  call(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** A text, in the engine's own markup where `format` is `markdown`. */
  sendText(
    chatId: string,
    text: string,
    options?: { format?: "plain" | "markdown"; buttons?: ReadonlyArray<ChatButton> },
  ): Promise<unknown>;
  /** The messenger's in-chat invoice for a payment attempt that is still open. */
  sendInvoice(invoice: InvoiceRequest): Promise<unknown>;
}

export interface ChatUpdateHandler {
  /** `<unit>.<name>`. */
  readonly key: string;
  /** Which channels it serves: by the channel's identity provider. */
  readonly identityProvider: string;
  /**
   * Runs in the worker, for one chat at a time and in the order of the
   * updates' ids. At least once: a handler that threw is run again for the
   * same update, so what it writes hangs on the update's id.
   */
  handle(update: ChatUpdate, bot: ChatBotClient): Promise<void>;
}

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9_]*$/;
const PROVIDER = /^[a-z][a-z0-9_]{1,39}$/;

export function assertChatUpdateHandler(handler: ChatUpdateHandler): void {
  const name = `Chat update handler "${String(handler?.key)}"`;
  if (typeof handler?.key !== "string" || !KEY.test(handler.key)) {
    throw new Error(`${name}: its key is <unit>.<name>, as support.conversation.`);
  }
  if (typeof handler.identityProvider !== "string" || !PROVIDER.test(handler.identityProvider)) {
    throw new Error(
      `${name}: \`identityProvider\` is the key of the identity provider its channels are of.`,
    );
  }
  if (typeof handler.handle !== "function") {
    throw new Error(`${name} does not implement \`handle\`.`);
  }
}

export function defineChatUpdateHandler(handler: ChatUpdateHandler): ChatUpdateHandler {
  assertChatUpdateHandler(handler);
  return Object.freeze(handler);
}

/**
 * One identity provider has one handler. Two would each answer the same
 * message, and which spoke first would be the order two modules were listed
 * in. Refused where the instance is composed, naming both.
 */
export function assertOneHandlerPerProvider(handlers: readonly ChatUpdateHandler[]): void {
  const first = new Map<string, string>();
  for (const handler of handlers) {
    const earlier = first.get(handler.identityProvider);
    if (earlier !== undefined) {
      throw new Error(
        `"${earlier}" and "${handler.key}" both handle the chats of the identity provider ` +
          `"${handler.identityProvider}". One provider has one handler: a conversation has one ` +
          "voice.",
      );
    }
    first.set(handler.identityProvider, handler.key);
  }
}
