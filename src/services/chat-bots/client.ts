import { decryptSecret } from "../../lib/crypto/secret-box.js";
import type { ChatButton } from "../../modules/kernel/public/notification-channels.js";
import { chatBotDialect, type ChatBotDialect, type ChatBotFailureKind } from "./dialects.js";
import { chatBotTransport, type ChatBotFile } from "./transport.js";

/**
 * One call to a bot API, with a channel's own token (M81 T81.16).
 *
 * 🔒 **This file is the only place the token is read.** A channel's stored
 * configuration holds it secret-boxed; `callBot` opens it, hands it to the
 * transport and lets go of it. Nothing here returns it, and an error made here
 * names the method and the class of the refusal: never the URL, which holds
 * the token, and never the messenger's own description, which is its prose.
 */

/** How long one call may take. A pre-checkout question is owed its answer within ten seconds. */
export const CHAT_BOT_CALL_TIMEOUT_MS = 8_000;

/** A call the messenger refused, or that never reached it. */
export class ChatBotApiError extends Error {
  /** How long the messenger asked to be left alone, where it said. */
  readonly retryAfterMs?: number;

  constructor(
    readonly kind: ChatBotFailureKind,
    readonly method: string,
    /** The API's own `error_code`, which is the HTTP status. Null where nothing answered. */
    readonly errorCode: number | null,
    retryAfterMs?: number,
  ) {
    super(
      `the bot API ${errorCode === null ? "did not answer" : `refused (${errorCode})`} ` +
        `${method}: ${kind}`,
    );
    this.name = "ChatBotApiError";
    if (retryAfterMs !== undefined && retryAfterMs > 0) this.retryAfterMs = retryAfterMs;
  }
}

/** A channel whose configuration cannot be used: no dialect, or no token. */
export class ChatBotConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatBotConfigError";
  }
}

type Stored = Readonly<Record<string, unknown>>;
const fields = (stored: unknown): Stored =>
  stored !== null && typeof stored === "object" ? (stored as Stored) : {};

/** The messenger a channel's configuration names. */
export function dialectOf(stored: unknown): ChatBotDialect {
  const dialect = chatBotDialect(fields(stored).dialect);
  if (!dialect)
    throw new ChatBotConfigError("the channel names no messenger this module speaks to");
  return dialect;
}

/** A secret field of the configuration, opened. Null where none is stored. */
function secretOf(stored: unknown, name: string): string | null {
  const boxed = fields(stored)[name];
  if (typeof boxed !== "string" || boxed === "") return null;
  try {
    return decryptSecret(boxed);
  } catch {
    // Boxed under another key, or not boxed at all: not usable, and not shown.
    throw new ChatBotConfigError(`the channel's ${name} cannot be read`);
  }
}

/** What a webhook delivery to this channel must prove it knows. */
export const webhookSecretOf = (stored: unknown): string | null =>
  secretOf(stored, "webhookSecret");

/** The secret before it, while the messenger has not said which it holds (#341). */
export const webhookSecretBeforeOf = (stored: unknown): string | null =>
  secretOf(stored, "webhookSecretBefore");

/** The token an invoice is issued under: the bot's wallet token, or its payment provider's. */
export const walletTokenOf = (stored: unknown): string | null => secretOf(stored, "walletToken");

export interface CallOptions {
  readonly file?: ChatBotFile;
  readonly timeoutMs?: number;
}

const seconds = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value * 1000 : undefined;

/**
 * Call one method with the configuration's token, and answer its `result`.
 * Throws a {@link ChatBotApiError} for anything but `ok: true`.
 */
export async function callBot(
  stored: unknown,
  method: string,
  params: Readonly<Record<string, unknown>> = {},
  options: CallOptions = {},
): Promise<unknown> {
  const dialect = dialectOf(stored);
  const token = secretOf(stored, "token");
  if (!token) throw new ChatBotConfigError("the channel holds no bot token");

  let response;
  try {
    response = await chatBotTransport()({
      host: dialect.apiHost,
      token,
      method,
      params,
      ...(options.file ? { file: options.file } : {}),
      timeoutMs: options.timeoutMs ?? CHAT_BOT_CALL_TIMEOUT_MS,
    });
  } catch {
    // The cause is dropped on purpose: a network error may carry the URL.
    throw new ChatBotApiError("unavailable", method, null);
  }

  const body = fields(response.body);
  if (response.status >= 200 && response.status < 300 && body.ok === true) return body.result;

  const errorCode = typeof body.error_code === "number" ? body.error_code : response.status;
  throw new ChatBotApiError(
    dialect.classify(errorCode),
    method,
    errorCode,
    seconds(fields(body.parameters).retry_after),
  );
}

/** Buttons as both messengers take them: an inline keyboard, one button a row. */
export function inlineKeyboard(buttons: ReadonlyArray<ChatButton> | undefined): object | null {
  if (!buttons || buttons.length === 0) return null;
  return {
    inline_keyboard: buttons.map((button) => [
      button.url !== undefined
        ? { text: button.text, url: button.url }
        : { text: button.text, callback_data: button.data ?? "" },
    ]),
  };
}

export interface OutgoingText {
  readonly to: string;
  readonly text: string;
  readonly format: "plain" | "markdown";
  readonly buttons?: ReadonlyArray<ChatButton>;
}

/** A text longer than the messenger takes: refused here, where the reason can be said. */
export class ChatBotTextTooLongError extends Error {
  constructor(limit: number) {
    super(`the text is longer than the ${limit} characters the messenger takes`);
    this.name = "ChatBotTextTooLongError";
  }
}

/** `sendMessage`'s parameters for a text, in the dialect's markup. */
export function textParams(
  dialect: ChatBotDialect,
  message: OutgoingText,
): Record<string, unknown> {
  const rendered = dialect.renderText(message.text, message.format);
  if ([...rendered.text].length > dialect.textLimit) {
    throw new ChatBotTextTooLongError(dialect.textLimit);
  }
  const keyboard = inlineKeyboard(message.buttons);
  return {
    chat_id: message.to,
    text: rendered.text,
    ...rendered.params,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  };
}
