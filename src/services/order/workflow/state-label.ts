import { resolveMessage } from "../../../i18n/message-catalog.js";
import { resolveField } from "../../../i18n/translatable.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import {
  loadOneEntityTranslations,
  type EntityTranslations,
} from "../../i18n/translation-store.js";
import type { ResolvedOrderState } from "./types.js";

/**
 * What an order state is CALLED, in one language (#1101).
 *
 * The customer reads it in the `order.state_changed` email ("your order is now
 * <state>"), which used to send the base column whatever the order's language —
 * so an operator could translate a state's name through the translate surface,
 * be answered 200, and have no customer ever see it. Three sources, most
 * specific first:
 *
 * 1. an operator's translation of this state's `name` into exactly this locale
 *    — an explicit act, so it wins over anything shipped;
 * 2. the message catalogue, for a built-in state (`nameKey`) — the label the
 *    customer's own order tracker already shows for it;
 * 3. the default locale's translation, then the base column — a custom state
 *    nobody has translated into this language.
 */
export function orderStateLabel(
  state: Pick<ResolvedOrderState, "name" | "nameKey">,
  translations: EntityTranslations,
  locale: string,
  defaultLocale: string,
): string {
  const exact = translations.name?.[locale];
  if (exact) return exact;
  if (state.nameKey) {
    const shipped = resolveMessage(state.nameKey, locale, { fallback: "" });
    if (shipped) return shipped;
  }
  return resolveField(state.name, translations, "name", locale, defaultLocale);
}

/**
 * {@link orderStateLabel} for a state, in `locale` — the ORDER's language when
 * the caller has one, which is the language its notifications are rendered in
 * (M39 T39.1h). An order that recorded none is named in the default locale.
 */
export async function localizedOrderStateName(
  state: Pick<ResolvedOrderState, "id" | "name" | "nameKey">,
  locale: string | null | undefined,
): Promise<string> {
  const [translations, defaultLocale] = await Promise.all([
    loadOneEntityTranslations("orderState", state.id),
    getDefaultLocale(),
  ]);
  return orderStateLabel(state, translations, locale ?? defaultLocale, defaultLocale);
}
