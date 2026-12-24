import type { EmailBrand } from "../../../lib/email/theme.js";
import { interpolate, type RenderContext } from "./interpolate.js";
import { renderEmailMessage } from "./index.js";
import {
  assertChatButtons,
  ChatMessageError,
  truncateToBudget,
  type ChannelMessage,
  type ChatButton,
  type RenderContract,
  SMS_BODY_BUDGET,
} from "./contracts.js";
import { escapeChatMarkdown } from "./chat-markdown.js";

/**
 * Rendering a template to the shape a plugin declared (M41 T41.1c).
 *
 * The email path goes straight through `renderEmailMessage`; M41 left its
 * output byte-identical (AC1). Its chrome has since become the instance's own
 * (#1275), which is what `target.brand` carries.
 *
 * The other shapes are NOT email with fields removed. Each has its own
 * sanitisation: HTML-escaping a value that is going into a plain SMS body turns
 * an apostrophe into `&#39;` in somebody's text message, so the escape belongs
 * to the email contract and to nothing else (AC7).
 */

/** What a stored template offers a renderer, whatever its kind. */
export interface TemplateSource {
  subject: string;
  body: string;
  /** Pattern kinds only: the provider-side reference for THIS locale. */
  patternRef?: string | null;
  /** Pattern kinds only: the event variables, in the gateway's argument order. */
  patternArgs?: string[] | null;
  /**
   * The language this copy is written in — the stored row's own locale, which
   * the fallback chain may have reached for a recipient of another language.
   * The email shell declares it and takes its direction from it (#1276).
   */
  locale?: string | null;
  /**
   * The `chat` contract only: the buttons under the message, as the template
   * stores them (M81 T81.15). Each label, link and data may hold placeholders.
   */
  buttons?: unknown;
}

export interface RenderTarget {
  contract: RenderContract;
  to: string;
  /** Body budget for the `text` contract; the default is three GSM segments. */
  budget?: number;
  /** Small, non-sensitive context for `push` / `inbox` (ids and flags only). */
  data?: Record<string, unknown>;
  /** The `push` contract only: what a device folds this notification with (`NotifyOptions.collapseKey`). */
  collapseKey?: string;
  /** The `email` contract only: the instance brand for the shell (#1275). */
  brand?: EmailBrand;
  /**
   * The `email` contract only: the body without the shell. For a caller that
   * joins several messages into one and wraps the result ONCE — a message is
   * one HTML document, not several stacked.
   */
  bare?: boolean;
}

export class RenderContractError extends Error {}

/**
 * Collapse a rendered HTML body into the plain sentence a text channel sends.
 *
 * Deliberately not `toPlainText` from the email path: that one preserves
 * paragraph breaks because an email client renders them. A text message with
 * three blank lines in it is a text message that looks broken, so this flattens
 * to single spaces.
 */
function toSingleParagraph(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, " ")
    .replace(/<\s*\/\s*(p|div|h[1-4]|li|blockquote|tr)\s*>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A rendered body as the lines a messenger shows: markup the email copy may
 * carry is dropped, and a paragraph stays a paragraph, because a chat renders
 * line breaks where a text message does not.
 */
function toParagraphs(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|h[1-4]|li|blockquote|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A template's stored buttons, or a refusal naming what is not one. */
export function chatButtonsOf(stored: unknown): ChatButton[] {
  if (stored === undefined || stored === null) return [];
  if (!Array.isArray(stored)) throw new ChatMessageError("the buttons are not a list");
  return stored.map((entry, index) => {
    const button = entry as Record<string, unknown> | null;
    const text = button?.text;
    if (typeof button !== "object" || button === null || typeof text !== "string") {
      throw new ChatMessageError(`button ${index + 1} has no label`);
    }
    return {
      text,
      ...(typeof button.url === "string" ? { url: button.url } : {}),
      ...(typeof button.data === "string" ? { data: button.data } : {}),
    };
  });
}

export function renderForContract(
  template: TemplateSource,
  context: RenderContext,
  target: RenderTarget,
): ChannelMessage {
  switch (target.contract) {
    case "email": {
      const rendered = renderEmailMessage(
        { subject: template.subject, body: template.body, locale: template.locale },
        context,
        target.brand,
        { shell: target.bare !== true },
      );
      return { shape: "email", to: target.to, ...rendered };
    }

    case "text": {
      // No escaping: the destination is a plain body, not markup.
      const raw = toSingleParagraph(interpolate(template.body, context, { escape: false }));
      const { text, truncated } = truncateToBudget(raw, target.budget ?? SMS_BODY_BUDGET);
      return { shape: "text", to: target.to, text, truncated };
    }

    case "push":
    case "inbox": {
      const title = interpolate(template.subject, context, { escape: false }).trim();
      const body = toSingleParagraph(interpolate(template.body, context, { escape: false }));
      return {
        shape: target.contract,
        to: target.to,
        title,
        body,
        ...(target.data ? { data: target.data } : {}),
        ...(target.contract === "push" && target.collapseKey !== undefined
          ? { collapseKey: target.collapseKey }
          : {}),
      };
    }

    case "chat": {
      // A value is the markup's literal text, so a person's name cannot become
      // bold, or a link to somewhere else (M81 T81.15). The copy's own markup
      // stands: the provider turns it into what its messenger reads.
      const literal: RenderContext = {};
      for (const [name, value] of Object.entries(context)) {
        literal[name] = escapeChatMarkdown(String(value));
      }
      const text = toParagraphs(interpolate(template.body, literal, { escape: false }));
      try {
        const buttons = chatButtonsOf(template.buttons).map((button) => ({
          text: interpolate(button.text, context, { escape: false }).trim(),
          ...(button.url !== undefined
            ? { url: interpolate(button.url, context, { escape: false }).trim() }
            : {}),
          ...(button.data !== undefined
            ? { data: interpolate(button.data, context, { escape: false }) }
            : {}),
        }));
        assertChatButtons(buttons);
        return {
          shape: "chat",
          to: target.to,
          text,
          format: "markdown",
          ...(buttons.length > 0 ? { buttons } : {}),
        };
      } catch (err) {
        if (err instanceof ChatMessageError) throw new RenderContractError(err.message);
        throw err;
      }
    }

    case "pattern": {
      // No body is produced AT ALL. The gateway holds the approved copy; we
      // supply its id for this locale and the arguments, in order.
      const patternRef = template.patternRef?.trim();
      if (!patternRef) {
        throw new RenderContractError(
          "a pattern-approved channel has no provider-side reference for this locale",
        );
      }
      const args = (template.patternArgs ?? []).map((name) => {
        const value = context[name];
        return value === undefined || value === null ? "" : String(value);
      });
      return { shape: "pattern", to: target.to, patternRef, args };
    }
  }
}
