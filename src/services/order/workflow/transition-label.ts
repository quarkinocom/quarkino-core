import { FALLBACK_LOCALE, knownLocaleCodes } from "../../../i18n/locales.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { currentRequestLocale } from "../../../lib/request-context.js";
import { ORDER_TRANSITIONS } from "./default-workflow.js";
import type { ResolvedOrderTransition } from "./types.js";

const SHIPPED = new Map(ORDER_TRANSITIONS.map((move) => [move.key, move.label]));

/**
 * What a move of the order workflow is called, in the reader's language.
 *
 * A move carries no message key of its own, so one is a built-in move while its
 * stored label is still the word it was shipped with (or one of that word's
 * translations). A label an operator wrote is theirs, in every language, with a
 * null key.
 */
export function transitionLabel(
  move: Pick<ResolvedOrderTransition, "key" | "label">,
  locale: string = currentRequestLocale() ?? FALLBACK_LOCALE,
): { localizedLabel: string; labelKey: string | null } {
  const shipped = SHIPPED.get(move.key);
  const labelKey = `order_move.${move.key}`;
  const untouched =
    shipped !== undefined &&
    (move.label === shipped ||
      knownLocaleCodes().some((code) => resolveMessage(labelKey, code) === move.label));
  return untouched
    ? { localizedLabel: resolveMessage(labelKey, locale, { fallback: shipped }), labelKey }
    : { localizedLabel: move.label, labelKey: null };
}
