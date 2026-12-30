import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { languageOfHeader, resolveRequestLocale } from "../../i18n/request-locale.js";
import { escapeHtml } from "../../services/notifications/render/interpolate.js";
import { shellLanguage } from "../../services/notifications/render/wrap.js";

/**
 * A refusal as a page, for a link a person opens in a browser tab.
 *
 * The panel opens a private file's link in a new tab, where it cannot read the
 * answer: the operator met the JSON envelope, with nothing to press. A browser
 * that asks for `text/html` now gets the same status and the same sentence as a
 * page. Everything else keeps the envelope.
 */
const POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Named, and not refused with `q=0`. A wildcard is not a browser asking for a page. */
export function asksForHtml(accept: string | undefined): boolean {
  return (accept ?? "").split(",").some((range) => {
    const [type, ...parameters] = range.split(";").map((part) => part.trim().toLowerCase());
    return type === "text/html" && !parameters.some((one) => /^q=0(?:\.0*)?$/.test(one));
  });
}

/** The sentence of the error envelope, or null for anything that is not one. */
function sentenceOf(payload: unknown): string | null {
  if (typeof payload !== "string") return null;
  try {
    const { error } = JSON.parse(payload) as { error?: { message?: unknown } };
    return typeof error?.message === "string" ? error.message : null;
  } catch {
    return null;
  }
}

/**
 * An `onSend` hook: it reads the envelope the error handler wrote, so the
 * status, the sentence and the log line stay that handler's. "Try again" is
 * offered where the same address can answer otherwise a moment later (a 429 or
 * a 5xx), and it is an empty `href`, this same address, so that the page never
 * holds the token.
 */
export async function refusalAsPage(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  if (reply.statusCode < 400) return payload;
  reply.header("cache-control", "no-store").header("vary", "Accept, Accept-Language");
  if (!asksForHtml(request.headers.accept)) return payload;
  const sentence = sentenceOf(payload);
  if (sentence === null) return payload;

  // A 429 reads no settings for its language, as the handler does not (#685).
  const locale =
    reply.statusCode === 429
      ? languageOfHeader(request.headers["accept-language"])
      : await resolveRequestLocale(request);
  const { lang, dir } = shellLanguage(locale);
  const words = (key: string) => escapeHtml(resolveMessage(key, locale));
  const title = words("media.refusal_page_title");
  const again =
    reply.statusCode === 429 || reply.statusCode >= 500
      ? `<p><a href="">${words("media.refusal_page_try_again")}</a></p>`
      : "";
  reply
    .type("text/html; charset=utf-8")
    .header("content-security-policy", POLICY)
    .header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff");
  return (
    `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">` +
    `<title>${title}</title></head><body><main><h1>${title}</h1>` +
    `<p>${escapeHtml(sentence)}</p>${again}</main></body></html>`
  );
}
