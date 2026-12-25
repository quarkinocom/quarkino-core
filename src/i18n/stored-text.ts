import { resolveMessage } from "./message-catalog.js";
import { FALLBACK_LOCALE } from "./locales.js";
import { currentRequestLocale } from "../lib/request-context.js";

/** A stored row's text: a catalogue key and its values, or a sentence from before (#312). */
export interface StoredText {
  message: string | null;
  messageKey: string | null;
  params: unknown;
}

/**
 * A stored row's text, in `locale` (#312): an order event's first.
 *
 * A row written since #312 keeps a catalogue key and its values, and its text is
 * made here, when it is read; a row stored before keeps its English sentence,
 * as it is. Without a locale it is the running request's, and outside a request
 * the catalogue's own language. An operator's note is never read here: it is a
 * column of its own, and only operators see it (F-065).
 */
export function storedText(
  event: StoredText,
  locale: string = currentRequestLocale() ?? FALLBACK_LOCALE,
): string | null {
  if (!event.messageKey) return event.message;
  const params =
    event.params && typeof event.params === "object" && !Array.isArray(event.params)
      ? (event.params as Record<string, string | number>)
      : undefined;
  return resolveMessage(event.messageKey, locale, {
    ...(params ? { params } : {}),
    fallback: event.message ?? event.messageKey,
  });
}
