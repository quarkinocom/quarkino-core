import type { EmailBrand } from "../../../lib/email/theme.js";
import { interpolate, type RenderContext } from "./interpolate.js";
import { htmlToParagraphs } from "./plain-text.js";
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
    text: htmlToParagraphs(rawBody),
  };
}
