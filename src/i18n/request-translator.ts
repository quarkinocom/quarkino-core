import type { FastifyRequest } from "fastify";
import { resolveMessage } from "./message-catalog.js";
import { resolveRequestLocale } from "./request-locale.js";

/**
 * A message resolver bound to the locale THIS request negotiated (M51 T51.1b).
 *
 * Labels are resolved at the EDGE and the services below deal in keys, so
 * nothing under a controller has to know a language. That rule came from M34's
 * preference surface, which is where this function was first written; it is
 * here because M51 gives it a third caller, and a third copy of a four-line
 * function is three places for the fallback behaviour to drift.
 *
 * The fallback is the key itself rather than an empty string: a screen showing
 * `notification.group.money` is a bug somebody reports, and a screen showing
 * nothing is a bug somebody works around.
 */
export async function translatorFor(request: FastifyRequest): Promise<(key: string) => string> {
  const locale = await resolveRequestLocale(request);
  return (key: string) => resolveMessage(key, locale, { fallback: key });
}
