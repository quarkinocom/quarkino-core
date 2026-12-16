import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import type { FieldRejection } from "./types.js";

/**
 * A refusal, as a sentence (M35 T35.1e).
 *
 * The engine only ever speaks message keys — that is what makes one engine
 * serve five surfaces and M27's catalog able to say the same refusal in
 * Persian. The four validators it replaces returned English sentences inline,
 * and their callers still expect a `field → sentence` map, so the rendering
 * happens HERE, at the edge, once.
 *
 * It renders in `en` because that is exactly what shipped: every one of the
 * four validators had its English hard-coded. The difference is that the key
 * now exists, so passing the request's locale is a one-line change rather than
 * a rewrite of four files.
 */

/** One failure as a sentence. */
export function fieldMessage(
  failure: { messageKey: string; params?: Record<string, string | number> },
  locale: string = FALLBACK_LOCALE,
): string {
  return resolveMessage(failure.messageKey, locale, { params: failure.params });
}

/**
 * A refusal as the path-keyed map every surface returns.
 *
 * A structured type reports each failing child under its own path, and those
 * are what the caller wants: a repeatable group fixable in one pass rather than
 * one save at a time. When there are children the container's own message is
 * dropped — it says "some items could not be saved", which is only noise beside
 * the items themselves.
 */
export function fieldErrors(
  path: string,
  rejection: FieldRejection,
  locale: string = FALLBACK_LOCALE,
): Record<string, string> {
  const children = rejection.children;
  if (children && Object.keys(children).length > 0) {
    const out: Record<string, string> = {};
    for (const [suffix, failure] of Object.entries(children)) {
      out[`${path}${suffix}`] = fieldMessage(failure, locale);
    }
    return out;
  }
  return { [path]: fieldMessage(rejection, locale) };
}
