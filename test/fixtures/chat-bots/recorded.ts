import type {
  ChatBotRequest,
  ChatBotResponse,
  ChatBotTransport,
} from "../../../src/services/chat-bots/transport.js";

/**
 * The two messengers' answers and updates, as each one's documentation gives
 * them (M81 T81.16): Telegram's Bot API, and Bale's as its site published it
 * on 2026-10-07 (`docs.bale.ai`).
 *
 * **None of this was recorded from a live bot.** The shapes are the documented
 * ones; where a page is silent the fixture says `ASSUMED`, and
 * `docs/chat-bots.md` lists it as not observed. No test reaches a network: the
 * transport below stands where the network would be.
 */

/** A token in the two messengers' form. Not a bot's: both halves say so. */
export const FIXTURE_TOKEN = "1000000001:FIXTURE-not-a-real-bot-token-000000";
/** Bale's published test wallet token: a documented constant that moves no money. */
export const BALE_TEST_WALLET_TOKEN = "WALLET-TEST-1111111111111111";
/** What stands for a Telegram payment provider's token. Not one. */
export const FIXTURE_PROVIDER_TOKEN = "FIXTURE-PROVIDER-TOKEN-not-real";

export type Dialect = "telegram" | "bale";

const ok = (result: unknown): ChatBotResponse => ({ status: 200, body: { ok: true, result } });

export const ANSWERS = {
  /** `getMe`. */
  me: (dialect: Dialect) =>
    ok({ id: 1000000001, is_bot: true, first_name: "Fixture", username: `fixture_${dialect}_bot` }),
  /** `sendMessage`, `sendPhoto`, `sendDocument`, `sendInvoice`: the message sent. */
  message: (chatId: string | number) =>
    ok({ message_id: 77, date: 1_760_000_000, chat: { id: Number(chatId), type: "private" } }),
  /** `setWebhook`, `answerPreCheckoutQuery`. */
  done: () => ok(true),
  /**
   * A person who blocked the bot. Telegram documents the 403 and its words.
   * ASSUMED for Bale: its page does not say what such a send is answered with.
   */
  blocked: (dialect: Dialect): ChatBotResponse => ({
    status: 403,
    body: {
      ok: false,
      error_code: 403,
      description: dialect === "telegram" ? "Forbidden: bot was blocked by the user" : "Forbidden",
    },
  }),
  /** A rate limit, with the wait both messengers document (`ResponseParameters.retry_after`). */
  slowDown: (seconds: number): ChatBotResponse => ({
    status: 429,
    body: {
      ok: false,
      error_code: 429,
      description: `Too Many Requests: retry after ${seconds}`,
      parameters: { retry_after: seconds },
    },
  }),
  unavailable: (): ChatBotResponse => ({ status: 502, body: null }),
  unauthorised: (): ChatBotResponse => ({
    status: 401,
    body: { ok: false, error_code: 401, description: "Unauthorized" },
  }),
  /** Bale's `inquireTransaction`: its `Transaction`. */
  transaction: (status: "pending" | "paid" | "failed" | "rejected", amount: number) =>
    ok({ id: "tx-1", status, userID: 5001, amount, createdAt: 1_760_000_000 }),
} as const;

const user = (id: number, dialect: Dialect) => ({
  id,
  is_bot: false,
  first_name: "Sara",
  last_name: "Ahmadi",
  username: `sara_${id}`,
  language_code: dialect === "bale" ? "fa" : "en",
});
const privateChat = (id: number) => ({ id, type: "private", first_name: "Sara" });

/** The updates, which the two messengers document with the same fields. */
export const UPDATES = {
  text: (dialect: Dialect, updateId: number, from: number, text: string) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_760_000_000,
      from: user(from, dialect),
      chat: privateChat(from),
      text,
    },
  }),
  contact: (dialect: Dialect, updateId: number, from: number, phone: string, of = from) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_760_000_000,
      from: user(from, dialect),
      chat: privateChat(from),
      contact: { phone_number: phone, first_name: "Sara", user_id: of },
    },
  }),
  button: (dialect: Dialect, updateId: number, from: number, data: string) => ({
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: user(from, dialect),
      message: {
        message_id: 5,
        date: 1_760_000_000,
        from: { id: 1000000001, is_bot: true, first_name: "Fixture" },
        chat: privateChat(from),
        text: "Choose",
      },
      data,
    },
  }),
  edited: (dialect: Dialect, updateId: number, from: number) => ({
    update_id: updateId,
    edited_message: {
      message_id: 3,
      date: 1_760_000_000,
      from: user(from, dialect),
      chat: privateChat(from),
      text: "edited",
    },
  }),
  /** Bale's `PreCheckoutQuery.currency` reads `IRR`; Telegram's is the invoice's. */
  preCheckout: (
    dialect: Dialect,
    updateId: number,
    from: number,
    payload: string,
    amount: number,
    currency = dialect === "bale" ? "IRR" : "EUR",
  ) => ({
    update_id: updateId,
    pre_checkout_query: {
      id: `pcq-${updateId}`,
      from: user(from, dialect),
      currency,
      total_amount: amount,
      invoice_payload: payload,
    },
  }),
  /** A message carrying `successful_payment`: the notice that money was taken. */
  paid: (
    dialect: Dialect,
    updateId: number,
    from: number,
    payload: string,
    amount: number,
    currency = dialect === "bale" ? "IRR" : "EUR",
  ) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_760_000_000,
      from: user(from, dialect),
      chat: privateChat(from),
      successful_payment: {
        currency,
        total_amount: amount,
        invoice_payload: payload,
        telegram_payment_charge_id: `charge-${updateId}`,
        provider_payment_charge_id: `track-${updateId}`,
      },
    },
  }),
} as const;

export type Reply = ChatBotResponse | ((request: ChatBotRequest) => ChatBotResponse | Error);

/**
 * A transport of recorded answers. Each method has a queue of replies, used in
 * order, the last one for every call after it; a method with none answers
 * `ok: true` with a message. Every request is kept, as fields: there is no URL
 * to keep.
 */
export function recordedApi() {
  const requests: ChatBotRequest[] = [];
  const replies = new Map<string, Reply[]>();
  const transport: ChatBotTransport = (request) => {
    requests.push(request);
    const queue = replies.get(request.method.toLowerCase());
    const reply = queue && queue.length > 1 ? queue.shift()! : queue?.[0];
    if (reply === undefined) {
      return Promise.resolve(ANSWERS.message(String(request.params.chat_id ?? 0)));
    }
    const answer = typeof reply === "function" ? reply(request) : reply;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return {
    transport,
    requests,
    /** The replies `method` gives, in order. */
    reply(method: string, ...next: Reply[]) {
      replies.set(method.toLowerCase(), [...next]);
    },
    calls: (method: string) =>
      requests.filter((request) => request.method.toLowerCase() === method.toLowerCase()),
    reset() {
      requests.length = 0;
      replies.clear();
    },
  };
}
