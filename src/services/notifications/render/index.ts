import type { EmailBrand } from "../../../lib/email/theme.js";
import { interpolate, type RenderContext } from "./interpolate.js";
import { wrapEmailHtml } from "./wrap.js";

export { interpolate, collectPlaceholders, escapeHtml, type RenderContext } from "./interpolate.js";
export { sanitizeTemplateBody } from "./sanitize.js";
export { assertTemplateVariables, findUndeclaredVariables } from "./validate.js";
export { wrapEmailHtml } from "./wrap.js";

export interface RenderableTemplate {
  subject: string;
  body: string;
  /** The language the copy is written in; the shell's `lang` and `dir` (#1276). */
  locale?: string | null | undefined;
}

export interface RenderedMessage {
  subject: string;
  html: string;
  text: string;
}

/** Collapses a body's markup into a readable plain-text alternative. */
function toPlainText(html: string): string {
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

/**
 * Renders a stored template (already sanitized on save) against a context into
 * an email message: the subject + a plain-text part interpolate raw; the HTML
 * body interpolates with **escaped values** (so a value can't inject markup)
 * and is wrapped in the branded shell — the instance's `brand` when the caller
 * resolved one, the neutral shell otherwise. Pure — no I/O.
 *
 * `shell: false` returns the body alone, for a caller that puts several bodies
 * into ONE message and wraps them once (the digest).
 */
export function renderEmailMessage(
  template: RenderableTemplate,
  context: RenderContext,
  brand?: EmailBrand,
  { shell = true }: { shell?: boolean } = {},
): RenderedMessage {
  const subject = interpolate(template.subject, context, { escape: false });
  const htmlBody = interpolate(template.body, context, { escape: true });
  const rawBody = interpolate(template.body, context, { escape: false });
  const siteName = context.siteName;
  return {
    subject,
    html: shell
      ? wrapEmailHtml(htmlBody, {
          preview: subject,
          brand,
          siteName: typeof siteName === "string" ? siteName : undefined,
          locale: template.locale,
        })
      : htmlBody,
    text: toPlainText(rawBody),
  };
}
