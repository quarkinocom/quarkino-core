/**
 * What a channel is handed, per kind (M41 T41.1c).
 *
 * `ChannelMessage` used to be `{ to, subject?, html?, text }` — "channel-agnostic
 * on purpose", with `text` always present. That shape is email wearing a
 * disguise, and it is wrong for a whole class of transport: a pattern-approved
 * SMS gateway does not accept a body at all. It accepts a template id the
 * PROVIDER holds, registered per language, plus positional arguments. There is
 * no string to put in `text`, and inventing one gets the message rejected.
 *
 * So the plugin declares which contract it speaks and the engine renders to it.
 * Everything around the render — interpolation, locale grouping, dedupe, the
 * delivery record — is shared; only the shape produced differs.
 */

import type { ChannelKind } from "../channels/kinds.js";

/** The render contracts a plugin may declare. */
export const RENDER_CONTRACTS = ["email", "text", "push", "inbox", "pattern", "chat"] as const;
export type RenderContract = (typeof RENDER_CONTRACTS)[number];

export interface EmailChannelMessage {
  shape: "email";
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Free-text SMS and anything else that takes one plain body. */
export interface TextChannelMessage {
  shape: "text";
  to: string;
  text: string;
  /** True when {@link SMS_BODY_BUDGET} forced a cut — recorded, never silent. */
  truncated: boolean;
}

export interface PushChannelMessage {
  shape: "push";
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  /**
   * The key a device folds notifications by: a newer one with the same key
   * replaces the older one shown. FCM `android.collapse_key` and
   * `apns-collapse-id`, the web-push `tag`. Absent: every notification stands on its own.
   */
  collapseKey?: string;
}

/** The in-app inbox. `to` is a USER ID here, not an address (T41.3a). */
export interface InboxChannelMessage {
  shape: "inbox";
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/**
 * A pattern-approved transport: the provider holds the copy, we send a
 * reference and the arguments, in order.
 *
 * `patternRef` is resolved PER LOCALE, because the gateway registers one
 * approved pattern per language and they have different ids. Modelling it as a
 * single field is the mistake the precedent's `pattern_code_<locale>` warns
 * about, and it is discovered on the day a shop adds its second language.
 */
export interface PatternChannelMessage {
  shape: "pattern";
  to: string;
  patternRef: string;
  /** The values in the gateway's order, for one that takes them by position. */
  args: string[];
  /**
   * The same values under the gateway's own parameter names, for one that
   * takes them by name (M80 T80.10). The names are the pattern's, not the
   * event's: a text approved as `%verification-code%` is fed the event's
   * `code` under `verification-code`. Absent on a message built before a
   * gateway took names.
   */
  values?: Record<string, string>;
}

/** One button under a chat message: a link, or data the bot receives back. */
export interface ChatButton {
  readonly text: string;
  readonly url?: string;
  readonly data?: string;
}

/**
 * A message in a conversation with a bot (M81 T81.15).
 *
 * `text` in the `markdown` format is written in the engine's own small markup
 * (`render/chat-markdown.ts`), not in any messenger's: the provider turns it
 * into what its messenger reads, or strips it. One messenger takes a
 * `parse_mode` and another takes none, and their escaping rules differ, so a
 * text escaped for one shows its backslashes in the other.
 */
export interface ChatChannelMessage {
  readonly shape: "chat";
  /** The recipient's subject at the identity provider the channel names. */
  readonly to: string;
  readonly text: string;
  readonly format: "plain" | "markdown";
  /** One private or public asset, sent as a photo or a document. */
  readonly media?: { readonly assetId: string; readonly caption?: string };
  /** Up to eight buttons: a link, or data the bot receives back. */
  readonly buttons?: ReadonlyArray<ChatButton>;
}

export type ChannelMessage =
  | EmailChannelMessage
  | TextChannelMessage
  | PushChannelMessage
  | InboxChannelMessage
  | PatternChannelMessage
  | ChatChannelMessage;

/** How many buttons one chat message may carry. */
export const CHAT_MAX_BUTTONS = 8;

/**
 * The most a button's `data` may hold, in bytes of UTF-8: what the bot APIs
 * this contract was drawn from accept for `callback_data` (1 to 64 bytes,
 * https://core.telegram.org/bots/api#inlinekeyboardbutton). Held here so a
 * template is refused where it is saved, not by a messenger at send.
 */
export const CHAT_BUTTON_DATA_MAX_BYTES = 64;

/** A chat message the contract refuses, with the reason an operator reads. */
export class ChatMessageError extends Error {}

/**
 * Hold a chat message's buttons to the contract (M81 T81.15 AC7): at most
 * eight, each with a label and exactly one of a link and data. Run where a
 * message is rendered, so a refusal is recorded before anything is sent, and
 * where a template's buttons are saved.
 */
export function assertChatButtons(
  buttons: ReadonlyArray<ChatButton> | undefined,
  { template = false }: { template?: boolean } = {},
): void {
  if (buttons === undefined) return;
  // A template's link or data may be a placeholder: its value is known, and
  // held to the rule, when the message is rendered.
  const open = (value: string) => template && /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(value);
  if (buttons.length > CHAT_MAX_BUTTONS) {
    throw new ChatMessageError(
      `a chat message carries at most ${CHAT_MAX_BUTTONS} buttons, and this one has ${buttons.length}`,
    );
  }
  buttons.forEach((button, index) => {
    const nth = `button ${index + 1}`;
    if (typeof button.text !== "string" || button.text.trim() === "") {
      throw new ChatMessageError(`${nth} has no label`);
    }
    const hasUrl = button.url !== undefined && button.url !== "";
    const hasData = button.data !== undefined && button.data !== "";
    if (hasUrl === hasData) {
      throw new ChatMessageError(
        hasUrl
          ? `${nth} has both a link and data: a button is one or the other`
          : `${nth} has neither a link nor data`,
      );
    }
    if (hasUrl && !open(button.url) && !/^https?:\/\/\S+$/i.test(button.url)) {
      throw new ChatMessageError(`${nth}'s link is not an http(s) address`);
    }
    if (
      hasData &&
      !open(button.data) &&
      Buffer.byteLength(button.data, "utf8") > CHAT_BUTTON_DATA_MAX_BYTES
    ) {
      throw new ChatMessageError(
        `${nth}'s data is longer than ${CHAT_BUTTON_DATA_MAX_BYTES} bytes`,
      );
    }
  });
}

/**
 * The default body budget for a free-text SMS, in characters.
 *
 * Three GSM-03.38 segments. Not one: a 160-character ceiling silently mangles
 * every order confirmation, and the operator discovers it from a customer. Not
 * unbounded either — a gateway that splits a 900-character body bills for six
 * parts and nobody chose that.
 *
 * The truncation rule, asserted by `render/contracts.test.ts`: cut to
 * `budget - 1` characters and append `…`, so the result is exactly `budget`
 * characters and is visibly incomplete rather than plausibly complete. A
 * provider-side rejection is never the mechanism.
 */
export const SMS_BODY_BUDGET = 480;

/** The ellipsis a truncated body ends with. One character, so the budget holds. */
export const TRUNCATION_MARK = "…";

export function truncateToBudget(
  text: string,
  budget: number = SMS_BODY_BUDGET,
): { text: string; truncated: boolean } {
  // Count by code point: a body of emoji must not be cut mid-surrogate-pair.
  const points = [...text];
  if (points.length <= budget) return { text, truncated: false };
  return { text: points.slice(0, budget - 1).join("") + TRUNCATION_MARK, truncated: true };
}

/** Which kind each contract is the natural shape for — used by the admin form. */
export const CONTRACT_FOR_KIND: Readonly<Record<ChannelKind, readonly RenderContract[]>> = {
  email: ["email"],
  inbox: ["inbox"],
  // An SMS gateway is free-text OR pattern-approved, and which one it is
  // belongs to the PROVIDER, not to the kind. Both are legitimate SMS.
  sms: ["text", "pattern"],
  push: ["push"],
  chat: ["chat"],
};

/**
 * Which form a text message of an event may take on a gateway that sends
 * approved patterns (M80 T80.10).
 *
 * - `pattern`: a pattern or nothing. With none bound on a channel the delivery
 *   is refused there with the reason and the next channel is tried; free text
 *   is never sent in its place. What a sign-in code is.
 * - `text`: always text.
 * - `either`: the pattern where one is bound, else text.
 *
 * A gateway with no notion of a pattern sends text whatever this says: the
 * distinction is one some gateways make and others do not.
 */
export const SMS_FORMS = ["pattern", "text", "either"] as const;
export type SmsForm = (typeof SMS_FORMS)[number];
export const DEFAULT_SMS_FORM: SmsForm = "either";

export function isSmsForm(value: unknown): value is SmsForm {
  return typeof value === "string" && (SMS_FORMS as readonly string[]).includes(value);
}
