import { randomUUID } from "node:crypto";
import type { EmailBrand } from "../../../lib/email/theme.js";
import { UNSUBSCRIBE_VARIABLE } from "../events/define.js";
import { BROADCAST_MARKETING_EVENT, BROADCAST_SERVICE_EVENT } from "../events/broadcast.events.js";
import type { ChannelKind } from "../channels/kinds.js";
import type { ChannelMessage, ChatButton, RenderContract } from "../render/contracts.js";
import { renderForContract, type TemplateSource } from "../render/for-contract.js";
import { collectPlaceholders, escapeHtml, type RenderContext } from "../render/interpolate.js";

/**
 * What a broadcast says, and how it becomes one message (M81 T81.17).
 *
 * The operator writes TEXT, per locale. It is sent as written: a value put
 * into the copy of the class's event (`broadcast.events.ts`), never markup of
 * its own. A person's name in a notification is escaped for the same reason:
 * what an operator typed into a box must not become a link to somewhere else
 * in one channel and a stray tag in another. The copy around it, the
 * unsubscribe line of a marketing message first of all, is the event's
 * template for the kind and the locale.
 */

export const BROADCAST_CLASSES = ["service", "marketing"] as const;
export type BroadcastClass = (typeof BROADCAST_CLASSES)[number];

/** The event a broadcast of each class is sent as: its group, its consent rule and its copy. */
export const BROADCAST_EVENT: Readonly<Record<BroadcastClass, string>> = {
  service: BROADCAST_SERVICE_EVENT,
  marketing: BROADCAST_MARKETING_EVENT,
};

/** The variable the operator's text is put into the copy under. */
export const BROADCAST_TEXT_VARIABLE = "text";

/** Why a locale whose copy leaves the text out is not sent. */
export const COPY_WITHOUT_TEXT = "its template does not render the broadcast's text";
/** `notify()`'s words for the same refusal: one reason for one rule. */
export const COPY_WITHOUT_UNSUBSCRIBE = "its template renders no unsubscribe link";

/** What one locale of a broadcast holds. */
export interface BroadcastLocaleContent {
  text: string;
  /** The title, for a kind that has one: an email's subject, a push's, an inbox row's. */
  subject?: string;
  /** `chat` only: one asset sent with the message. */
  assetId?: string;
  /** `chat` only: the buttons under the message. */
  buttons?: ChatButton[];
}

export type BroadcastContent = Record<string, BroadcastLocaleContent>;

/** The kinds whose message has a title, which the operator must then write. */
export const KIND_HAS_TITLE: Readonly<Record<ChannelKind, boolean>> = {
  email: true,
  inbox: true,
  push: true,
  sms: false,
  chat: false,
};

/** The content a person of `locale` is sent: their own, or the default locale's. */
export function contentForLocale(
  content: BroadcastContent,
  locale: string,
  defaultLocale: string,
): { locale: string; content: BroadcastLocaleContent } | null {
  const own = content[locale];
  if (own) return { locale, content: own };
  const fallback = content[defaultLocale];
  return fallback ? { locale: defaultLocale, content: fallback } : null;
}

/** Why this copy cannot carry a broadcast of this class, or null. */
export function copyRefusal(copy: TemplateSource, messageClass: BroadcastClass): string | null {
  const placeholders = collectPlaceholders(copy.body);
  if (!placeholders.includes(BROADCAST_TEXT_VARIABLE)) return COPY_WITHOUT_TEXT;
  // 🔒 A consent-gated message carries a working unsubscribe, or it is not
  // sent (#1321): the rule `notify()` holds every non-transactional event to.
  if (messageClass === "marketing" && !placeholders.includes(UNSUBSCRIBE_VARIABLE)) {
    return COPY_WITHOUT_UNSUBSCRIBE;
  }
  return null;
}

export interface BroadcastRenderTarget {
  contract: RenderContract;
  to: string;
  siteName: string;
  brand?: EmailBrand;
  /** A marketing message's way out, minted for this recipient. */
  unsubscribeUrl?: string;
  /** What travels into an inbox row or a push: ids only. */
  data?: Record<string, unknown>;
}

/**
 * One recipient's message, in the shape their channel's provider takes.
 *
 * Every contract interpolates the text as a value, with its own escaping. An
 * email is the one that would lose something that way: a browser collapses a
 * line break, and an announcement is often three short lines. So the text
 * goes through the email render as a token, and is put back escaped with its
 * line breaks as `<br>`; the token is letters and digits, which no escape
 * changes.
 */
export function renderBroadcastMessage(
  copy: TemplateSource,
  content: BroadcastLocaleContent,
  target: BroadcastRenderTarget,
): ChannelMessage {
  const base: RenderContext = {
    siteName: target.siteName,
    subject: content.subject ?? target.siteName,
    ...(target.unsubscribeUrl ? { [UNSUBSCRIBE_VARIABLE]: target.unsubscribeUrl } : {}),
  };
  const source: TemplateSource = {
    ...copy,
    ...(content.buttons && content.buttons.length > 0 ? { buttons: content.buttons } : {}),
  };
  const render = (text: string) =>
    renderForContract(
      source,
      { ...base, [BROADCAST_TEXT_VARIABLE]: text },
      {
        contract: target.contract,
        to: target.to,
        ...(target.brand ? { brand: target.brand } : {}),
        ...(target.data ? { data: target.data } : {}),
      },
    );

  if (target.contract !== "email") {
    const message = render(content.text);
    if (message.shape === "chat" && content.assetId) {
      return { ...message, media: { assetId: content.assetId } };
    }
    return message;
  }

  const token = `broadcasttext${randomUUID().replace(/-/g, "")}`;
  const message = render(token);
  if (message.shape !== "email") return message;
  const oneLine = content.text.replace(/\s+/g, " ").trim();
  return {
    ...message,
    subject: message.subject.split(token).join(oneLine),
    html: message.html.split(token).join(escapeHtml(content.text).replace(/\r?\n/g, "<br>")),
    text: message.text.split(token).join(content.text),
  };
}
