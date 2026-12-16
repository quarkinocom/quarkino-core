import { limitsApi } from "../../modules/kernel/public/limits.js";
import { findBotChannel } from "../../repositories/chat-bots/chat-bot-update.repository.js";
import { ChatBotApiError, ChatBotConfigError, callBot, dialectOf, textParams } from "./client.js";
import type { ChatBotClient } from "./define.js";
import { sendInvoice } from "./invoice.js";
import { CHAT_BOT_API_TYPE } from "./provider.js";

/**
 * A channel's bot, for what is not a notification (M81 T81.16): a menu, an
 * answer to a button, an invoice.
 *
 * `call` takes any method name: a messenger adds methods faster than a typed
 * client follows, and two of Bale's (`askReview`, `inquireTransaction`) are in
 * no Telegram library. A dialect lists what its messenger documents
 * (`docs/chat-bots.md`); nothing is refused for not being listed.
 *
 * Every call is counted against the channel's declared rate, by the kernel's
 * counter, so a handler and a second process share one number. The count is a
 * courtesy to the messenger and not the control: a 429 says how long to wait,
 * and that is passed on as the error's `retryAfterMs`.
 */

/** The channel's stored configuration, where it is a bot of this module that is switched on. */
async function botConfig(channelId: string): Promise<unknown> {
  const channel = await findBotChannel(channelId);
  if (!channel || channel.type !== CHAT_BOT_API_TYPE) {
    throw new ChatBotConfigError("no bot channel has that id");
  }
  if (!channel.isActive) throw new ChatBotConfigError("the bot's channel is switched off");
  return channel.config;
}

async function withinRate(channelId: string, stored: unknown, method: string): Promise<void> {
  const { ratePerWindow, windowSeconds } = dialectOf(stored).limits;
  const counted = await limitsApi.hit(`chat_bots:channel:${channelId}`, {
    limit: ratePerWindow,
    windowSeconds,
  });
  if (!counted.allowed) {
    throw new ChatBotApiError("rate_limited", method, null, counted.retryAfterSeconds * 1000);
  }
}

export function chatBotApi(channelId: string): ChatBotClient {
  const call = async (method: string, params: Readonly<Record<string, unknown>> = {}) => {
    const stored = await botConfig(channelId);
    await withinRate(channelId, stored, method);
    return callBot(stored, method, params);
  };
  return Object.freeze({
    channelId,
    call,
    async sendText(chatId, text, options = {}) {
      const stored = await botConfig(channelId);
      await withinRate(channelId, stored, "sendMessage");
      return callBot(
        stored,
        "sendMessage",
        textParams(dialectOf(stored), {
          to: chatId,
          text,
          format: options.format ?? "plain",
          ...(options.buttons ? { buttons: options.buttons } : {}),
        }),
      );
    },
    async sendInvoice(invoice) {
      const stored = await botConfig(channelId);
      await withinRate(channelId, stored, "sendInvoice");
      return sendInvoice(stored, invoice);
    },
  } satisfies ChatBotClient);
}
