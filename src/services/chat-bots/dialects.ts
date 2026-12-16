import {
  chatMarkdownSpans,
  type ChannelLimits,
  type ChatSpan,
} from "../../modules/kernel/public/notification-channels.js";

/**
 * The messengers a bot channel can speak to (M81 T81.16, D81.8).
 *
 * Telegram's Bot API and Bale's share one shape: an HTTPS endpoint per token,
 * a method name, `{ ok, result }` back. They differ in the corners, and every
 * corner is a line of a dialect here: the host, how a webhook proves itself,
 * how text is marked up, what an invoice is given, what a refusal means.
 * **Nothing outside this file asks which messenger a channel is.** Code reads
 * the dialect's answer, so a third messenger is a third object and no `if`.
 *
 * What each line rests on is in `docs/chat-bots.md`: Telegram's published Bot
 * API, and Bale's documentation as its site published it on 2026-10-07
 * (`docs.bale.ai`). Neither was tried
 * against a live bot. Where Bale's page is silent the dialect does not guess,
 * and says so.
 */

/** What a refusal of the API means, in the words the module acts on. */
export type ChatBotFailureKind =
  /** The person cannot be written to: they blocked the bot, or their account is gone. */
  | "blocked"
  /** The messenger asked to be left alone for a while. */
  | "rate_limited"
  /** The messenger, or the way to it, is not answering. */
  | "unavailable"
  /** The token is not the bot's. Nothing sent with it will work. */
  | "unauthorised"
  /** This request is refused and would be again. */
  | "refused";

export interface InvoiceInput {
  readonly chatId: string;
  readonly title: string;
  readonly description: string;
  /** What the messenger hands back with the payment: the attempt's reference. */
  readonly payload: string;
  readonly walletToken: string;
  /** In the currency's minor units, as the ledger holds it. */
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly photoUrl?: string;
}

/** What a messenger says of a payment it was asked about. */
export interface PaymentInquiry {
  readonly method: string;
  params(chargeId: string): Record<string, unknown>;
  /** The answer, read: whether it is paid, and for how much. */
  read(result: unknown): { paid: boolean; amountMinor: number | null };
}

export interface ChatBotDialect {
  readonly key: string;
  readonly label: string;
  /** The identity provider whose subject is this messenger's id for a person. */
  readonly identityProvider: string;
  /** Where its API is. A constant: a token is never sent to a host an operator typed. */
  readonly apiHost: string;
  /**
   * How a webhook delivery proves it comes from the messenger. `header`: the
   * secret the messenger was given, in a header of every delivery. `path`: the
   * messenger sends none, so the secret is the last segment of the URL it was
   * given. A channel accepts its own dialect's proof and no other.
   */
  readonly webhookProof: "header" | "path";
  /** The header a `header` proof arrives in, lower case. */
  readonly webhookHeader: string | null;
  /** The rate declared for a channel of it, where no setting overrides it. */
  readonly limits: ChannelLimits;
  /** The most characters one text, and one caption, may hold. */
  readonly textLimit: number;
  readonly captionLimit: number;
  /** The most bytes a photo, and any other file, may be when uploaded. */
  readonly photoBytes: number;
  readonly documentBytes: number;
  /**
   * The methods the messenger documents, lower case. `call` takes any name:
   * this is what `docs/chat-bots.md` lists and a test compares, not a gate.
   */
  readonly methods: readonly string[];
  /** What the messenger is asked to register a webhook. */
  webhookRegistration(
    url: string,
    secret: string,
  ): { url: string; params: Record<string, unknown> };
  /** A text as the messenger reads it, with the parameters that say how. */
  renderText(text: string, format: "plain" | "markdown"): { text: string; params: object };
  readonly invoice: {
    /** The currencies it invoices in. */
    supports(currencyCode: string): boolean;
    params(input: InvoiceInput): Record<string, unknown>;
    /** The currency a payment notice is in, where the notice names none. */
    readonly impliedCurrency: string | null;
    /** How a paid notice is checked with the messenger. Null: it cannot be asked. */
    readonly inquiry: PaymentInquiry | null;
  };
  /** What an error answer means. `errorCode` is the API's, which is the HTTP status. */
  classify(errorCode: number): ChatBotFailureKind;
}

const UPDATES_ASKED_FOR = ["message", "edited_message", "callback_query", "pre_checkout_query"];

/** The methods both messengers document under one name with one meaning. */
const SHARED_METHODS = [
  "getme",
  "getupdates",
  "setwebhook",
  "deletewebhook",
  "getwebhookinfo",
  "sendmessage",
  "sendphoto",
  "senddocument",
  "sendchataction",
  "answercallbackquery",
  "editmessagetext",
  "deletemessage",
  "getfile",
  "sendinvoice",
  "createinvoicelink",
  "answerprecheckoutquery",
];

/**
 * What a status means where both messengers agree. 429 waits, a 5xx is the
 * messenger's own trouble, 401 and 404 are a token that is not a bot's (the
 * API answers 404 to a path it does not know, and the token is in the path).
 */
function classifyStatus(errorCode: number): ChatBotFailureKind | null {
  if (errorCode === 429) return "rate_limited";
  if (errorCode >= 500) return "unavailable";
  if (errorCode === 401 || errorCode === 404) return "unauthorised";
  return null;
}

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------

/** The characters MarkdownV2 wants a backslash before, anywhere in a text. */
const TELEGRAM_SPECIAL = /[_*[\]()~`>#+\-=|{}.!\\]/g;
const telegramEscape = (text: string): string => text.replace(TELEGRAM_SPECIAL, "\\$&");
/** Inside the parentheses of a link only `)` and `\` are escaped. */
const telegramUrl = (url: string): string => url.replace(/[)\\]/g, "\\$&");

function telegramSpan(span: ChatSpan): string {
  const text = telegramEscape(span.text);
  if (span.url) return `[${text}](${telegramUrl(span.url)})`;
  if (span.bold) return `*${text}*`;
  if (span.italic) return `_${text}_`;
  return text;
}

/**
 * Telegram's Bot API (core.telegram.org/bots/api).
 *
 * Markup is MarkdownV2, asked for with `parse_mode`; a plain text is sent with
 * no `parse_mode` and is read literally. The webhook's secret is
 * `secret_token`, which Telegram returns in a header of every delivery.
 */
export const TELEGRAM: ChatBotDialect = Object.freeze({
  key: "telegram",
  label: "Telegram",
  identityProvider: "telegram",
  apiHost: "https://api.telegram.org",
  webhookProof: "header",
  webhookHeader: "x-telegram-bot-api-secret-token",
  // Telegram publishes about thirty messages a second for a bot; twenty leaves
  // room for what a handler sends beside the notifications.
  limits: { maxAttempts: 3, ratePerWindow: 20, windowSeconds: 1 },
  textLimit: 4096,
  captionLimit: 1024,
  photoBytes: 10 * 1024 * 1024,
  documentBytes: 50 * 1024 * 1024,
  methods: [...SHARED_METHODS, "setmycommands", "setchatmenubutton"],
  webhookRegistration: (url: string, secret: string) => ({
    url,
    params: { url, secret_token: secret, allowed_updates: UPDATES_ASKED_FOR },
  }),
  renderText: (text: string, format: "plain" | "markdown") =>
    format === "markdown"
      ? {
          text: chatMarkdownSpans(text).map(telegramSpan).join(""),
          params: { parse_mode: "MarkdownV2" },
        }
      : { text, params: {} },
  invoice: {
    supports: () => true,
    params: (input: InvoiceInput) => ({
      chat_id: input.chatId,
      title: input.title,
      description: input.description,
      payload: input.payload,
      provider_token: input.walletToken,
      currency: input.currencyCode.toUpperCase(),
      prices: [{ label: input.title, amount: input.amountMinor }],
      ...(input.photoUrl ? { photo_url: input.photoUrl } : {}),
    }),
    impliedCurrency: null,
    // Telegram has no call that says what became of a charge: the notice
    // through the authenticated webhook is its word.
    inquiry: null,
  },
  // Every 403 of Telegram's is about the person: the bot was blocked, the
  // account is deactivated, or the bot may not write first.
  classify: (errorCode: number) =>
    classifyStatus(errorCode) ?? (errorCode === 403 ? "blocked" : "refused"),
});

// ---------------------------------------------------------------------------
// Bale
// ---------------------------------------------------------------------------

/**
 * A literal text for Bale. Its page documents no escaping, so none is invented:
 * a star or an underscore a person typed may be read as markup, which changes
 * how a word looks and nothing else. A link is the one that matters, because
 * it changes where a tap goes; the page says a link has NO space between its
 * two parts, so a space is put there and what was typed stays text.
 */
const baleLiteral = (text: string): string => text.replace(/\]\(/g, "] (");

/** A link's address may not close the link early: its parentheses and spaces are percent-encoded. */
const baleUrl = (url: string): string =>
  url.replace(
    /[()\s]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/**
 * Bale wants a space before the first marker and after the second. One is
 * added only where the neighbour is not already a space or the text's edge.
 */
function baleMarked(marker: string, span: ChatSpan, before: string, after: string): string {
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const trail = after === "" || /^\s/.test(after) ? "" : " ";
  return `${lead}${marker}${baleLiteral(span.text)}${marker}${trail}`;
}

function baleMarkdown(text: string): string {
  const spans = chatMarkdownSpans(text);
  let out = "";
  spans.forEach((span, at) => {
    const next = spans[at + 1]?.text ?? "";
    if (span.url) out += `[${span.text.replace(/[[\]]/g, "")}](${baleUrl(span.url)})`;
    else if (span.bold) out += baleMarked("*", span, out, next);
    else if (span.italic) out += baleMarked("_", span, out, next);
    else out += baleLiteral(span.text);
  });
  return out;
}

const whole = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;

/**
 * Bale's bot API (docs.bale.ai, as published 2026-10-07).
 *
 * - `setWebhook` takes `url` and nothing else: no secret, so no header. The
 *   proof is a segment of the path.
 * - `sendMessage` has no `parse_mode`: every text is read as Bale's Markdown.
 * - An invoice has no `currency`: the amount is in rials, and the notice says
 *   `IRR`. `provider_token` is the bot's wallet token.
 * - `inquireTransaction` says what became of a wallet payment. Bale only.
 * - No rate is published. What is declared here is a guess on the careful
 *   side, and a 429's `retry_after` is the control.
 * - The page does not say what a send to a person who blocked the bot is
 *   answered with. A 403 is read as that, as Telegram's is: not seen live.
 */
export const BALE: ChatBotDialect = Object.freeze({
  key: "bale",
  label: "Bale",
  identityProvider: "bale",
  apiHost: "https://tapi.bale.ai",
  webhookProof: "path",
  webhookHeader: null,
  limits: { maxAttempts: 3, ratePerWindow: 5, windowSeconds: 1 },
  textLimit: 4096,
  captionLimit: 4096,
  photoBytes: 10 * 1024 * 1024,
  documentBytes: 50 * 1024 * 1024,
  methods: [...SHARED_METHODS, "askreview", "inquiretransaction"],
  webhookRegistration: (url: string, secret: string) => {
    const withSecret = `${url}/${secret}`;
    return { url: withSecret, params: { url: withSecret } };
  },
  renderText: (text: string, format: "plain" | "markdown") => ({
    text: format === "markdown" ? baleMarkdown(text) : baleLiteral(text),
    params: {},
  }),
  invoice: {
    supports: (currencyCode: string) => currencyCode.toUpperCase() === "IRR",
    params: (input: InvoiceInput) => ({
      chat_id: input.chatId,
      title: input.title,
      description: input.description,
      payload: input.payload,
      provider_token: input.walletToken,
      // Rials, a whole number: what the ledger's minor unit of IRR is.
      prices: [{ label: input.title, amount: input.amountMinor }],
      ...(input.photoUrl ? { photo_url: input.photoUrl } : {}),
    }),
    impliedCurrency: "IRR",
    inquiry: {
      method: "inquireTransaction",
      params: (chargeId: string) => ({ transaction_id: chargeId }),
      read: (result: unknown) => {
        const transaction = (result ?? {}) as { status?: unknown; amount?: unknown };
        return { paid: transaction.status === "paid", amountMinor: whole(transaction.amount) };
      },
    },
  },
  classify: (errorCode: number) =>
    classifyStatus(errorCode) ?? (errorCode === 403 ? "blocked" : "refused"),
});

export const CHAT_BOT_DIALECTS: readonly ChatBotDialect[] = Object.freeze([TELEGRAM, BALE]);

const BY_KEY = new Map(CHAT_BOT_DIALECTS.map((dialect) => [dialect.key, dialect] as const));

export function chatBotDialect(key: unknown): ChatBotDialect | undefined {
  return typeof key === "string" ? BY_KEY.get(key) : undefined;
}

/** What a channel's `dialect` field must match. */
export const DIALECT_PATTERN = new RegExp(`^(?:${CHAT_BOT_DIALECTS.map((d) => d.key).join("|")})$`);

/**
 * The rate the provider declares. A provider has one declaration and a channel
 * is of one dialect, so it is the most careful of them: the worker's cap must
 * hold for the messenger that publishes no number. An operator whose bots are
 * all of a faster messenger raises the kind's rate in the settings.
 */
export const DECLARED_LIMITS: ChannelLimits = Object.freeze(
  CHAT_BOT_DIALECTS.map((dialect) => dialect.limits).reduce((least, limits) =>
    limits.ratePerWindow / limits.windowSeconds < least.ratePerWindow / least.windowSeconds
      ? limits
      : least,
  ),
);
