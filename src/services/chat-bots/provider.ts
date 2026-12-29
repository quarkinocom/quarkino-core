import { identityApi } from "../../modules/kernel/public/identities.js";
import {
  ChannelSendError,
  defineChannelProvider,
  type ChannelMessage,
  type ChatChannelMessage,
} from "../../modules/kernel/public/notification-channels.js";
import {
  ChatBotApiError,
  ChatBotConfigError,
  ChatBotTextTooLongError,
  callBot,
  dialectOf,
  inlineKeyboard,
  textParams,
} from "./client.js";
import {
  DECLARED_LIMITS,
  DIALECT_PATTERN,
  chatBotDialect,
  type ChatBotDialect,
} from "./dialects.js";
import { ChatBotMediaError, mediaFileFor } from "./media.js";

/**
 * A messenger's bot as a notification channel (M81 T81.16, D81.8).
 *
 * One provider of the `chat` kind, `CHAT_BOT_API`, for every messenger whose
 * bot API has the shape `dialects.ts` describes. A channel is one bot: its
 * dialect, its token, and what the module itself writes when the webhook is
 * registered. The dialect names the identity provider a message is addressed
 * through, so the engine hands `send` the person's own id at that messenger.
 *
 * It is the first channel provider contributed from outside the kernel, and
 * it imports the kernel's public entries only.
 */
export const CHAT_BOT_API_TYPE = "CHAT_BOT_API";

/** Why a send failed, in words an operator reads. Never the messenger's own. */
const REASON = {
  blocked: "the recipient cannot be written to: they blocked the bot, or their account is gone",
  rate_limited: "the messenger asked to be left alone for a while",
  unavailable: "the messenger did not answer",
  unauthorised: "the messenger refused the bot's token",
  refused: "the messenger refused the message",
} as const;

/**
 * A failed call, as the delivery worker reads it.
 *
 * - `blocked` is final for the person: no other try and no other channel will
 *   reach somebody who shut the door. Terminal, so it is not counted against
 *   the channel's health: one person's block is not an outage.
 * - A rate limit and a silence are this attempt's trouble: the same channel is
 *   tried again, after the wait the messenger named where it named one.
 * - A refused token is the channel's trouble: the route's next channel is
 *   tried, and the breaker counts it.
 */
export function asSendError(err: unknown): ChannelSendError {
  if (err instanceof ChannelSendError) return err;
  if (err instanceof ChatBotApiError) {
    switch (err.kind) {
      case "blocked":
      case "refused":
        return new ChannelSendError("terminal", REASON[err.kind]);
      case "rate_limited":
        return new ChannelSendError("retry_here", REASON.rate_limited, undefined, {
          ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
        });
      case "unauthorised":
        return new ChannelSendError("retry_elsewhere", REASON.unauthorised);
      default:
        return new ChannelSendError("retry_here", REASON.unavailable);
    }
  }
  if (err instanceof ChatBotConfigError)
    return new ChannelSendError("retry_elsewhere", err.message);
  if (err instanceof ChatBotTextTooLongError || err instanceof ChatBotMediaError) {
    return new ChannelSendError("terminal", err.message);
  }
  return new ChannelSendError("retry_here", "the message could not be sent");
}

/**
 * Stamp what the send learnt of the person. A messenger that announces no
 * block (Bale has no such update) is asked the only way there is: by writing.
 * Never fails a send: the stamp is a note, the delivery's outcome is the fact.
 */
async function stampReach(dialect: ChatBotDialect, subject: string, reachable: boolean) {
  try {
    await identityApi.setReachable({ provider: dialect.identityProvider, subject }, reachable);
  } catch {
    // The identity provider is switched off, or the store is away.
  }
}

async function sendChat(config: unknown, message: ChatChannelMessage): Promise<void> {
  const dialect = dialectOf(config);
  if (!message.media) {
    await callBot(config, "sendMessage", textParams(dialect, message));
    return;
  }
  // One call: the asset, with the caption it was given, or the text where it
  // was given none. The bytes are uploaded; no URL of ours is handed over.
  const file = await mediaFileFor(dialect, message.media.assetId);
  const caption = dialect.renderText(message.media.caption ?? message.text, message.format);
  if ([...caption.text].length > dialect.captionLimit) {
    throw new ChatBotTextTooLongError(dialect.captionLimit);
  }
  const keyboard = inlineKeyboard(message.buttons);
  await callBot(
    config,
    file.field === "photo" ? "sendPhoto" : "sendDocument",
    {
      chat_id: message.to,
      ...(caption.text !== "" ? { caption: caption.text, ...caption.params } : {}),
      ...(keyboard ? { reply_markup: keyboard } : {}),
    },
    { file },
  );
}

export const chatBotApiProvider = defineChannelProvider({
  type: CHAT_BOT_API_TYPE,
  labelKey: "chat_bots.provider",
  kind: "chat",
  renderContract: "chat",
  configFields: [
    {
      name: "dialect",
      labelKey: "chat_bots.channel.dialect",
      type: "string",
      required: true,
      pattern: DIALECT_PATTERN,
      patternMessageKey: "chat_bots.channel.dialect_pattern",
      // 🔒 The token is a credential AT one messenger. A channel re-pointed
      // from one dialect to another would send the stored token to the other
      // messenger's host, so changing it asks for the secrets again (#918).
      scopesSecret: true,
    },
    {
      name: "token",
      labelKey: "chat_bots.channel.token",
      type: "string",
      required: true,
      secret: true,
    },
    {
      // What an invoice is issued under: the bot's wallet token at Bale, its
      // payment provider's token at Telegram. Needed only to take a payment.
      name: "walletToken",
      labelKey: "chat_bots.channel.wallet_token",
      type: "string",
      required: false,
      secret: true,
    },
    {
      // Written by `quarkino chat:webhook:set`, which makes it, and by
      // nothing else: an operator reads only that one is set. 🔒 Whoever can
      // choose this value can post updates as anybody, so the channel API
      // refuses it (M81 review A2).
      name: "webhookSecret",
      labelKey: "chat_bots.channel.webhook_secret",
      type: "string",
      required: false,
      secret: true,
      systemOwned: true,
    },
    {
      // The secret before the one being set, held only while the messenger has
      // not said whether it took the new one (#341): either is accepted then.
      name: "webhookSecretBefore",
      labelKey: "chat_bots.channel.webhook_secret_before",
      type: "string",
      required: false,
      secret: true,
      systemOwned: true,
    },
    {
      // Where the messenger was told to post, without the secret: written by
      // the same command, so the channel's detail says the webhook is set.
      name: "webhookUrl",
      labelKey: "chat_bots.channel.webhook_url",
      type: "string",
      required: false,
      systemOwned: true,
    },
  ],
  limits: DECLARED_LIMITS,
  // Neither messenger says what became of a message it accepted.
  receipts: "none",

  addressedIdentity: (config) =>
    chatBotDialect((config as { dialect?: unknown } | null)?.dialect)?.identityProvider ?? "",

  async send(config: unknown, message: ChannelMessage): Promise<void> {
    if (message.shape !== "chat") {
      throw new ChannelSendError("terminal", "a bot channel sends chat messages only");
    }
    let dialect: ChatBotDialect;
    try {
      dialect = dialectOf(config);
      await sendChat(config, message);
    } catch (err) {
      if (err instanceof ChatBotApiError && err.kind === "blocked") {
        await stampReach(dialectOf(config), message.to, false);
      }
      throw asSendError(err);
    }
    await stampReach(dialect, message.to, true);
  },

  /** `getMe`: the token is a bot's at this messenger, and nothing is sent to anybody. */
  async verify(config: unknown): Promise<void> {
    try {
      await callBot(config, "getMe");
    } catch (err) {
      throw asSendError(err);
    }
  },
});
