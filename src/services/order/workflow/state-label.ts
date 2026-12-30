import { knownLocaleCodes } from "../../../i18n/locales.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { resolveField } from "../../../i18n/translatable.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import {
  loadOneEntityTranslations,
  type EntityTranslations,
} from "../../i18n/translation-store.js";
import { ORDER_STATES } from "./default-workflow.js";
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

const SHIPPED = new Map(ORDER_STATES.map((state) => [state.key, state.name]));

/**
 * What a state is called on the panel's own screens, with the message it came
 * from. As {@link orderStateLabel}, but a name an operator wrote stays theirs
 * even where the row still carries the built-in `nameKey`: a form that sends
 * back every field it read keeps the key while it changes the name, and would
 * be answered the shipped word for its trouble. `labelKey` is null for a name,
 * or a translation, somebody wrote.
 */
export function adminStateLabel(
  state: Pick<ResolvedOrderState, "key" | "name" | "nameKey">,
  translations: EntityTranslations,
  locale: string,
  defaultLocale: string,
): { label: string; labelKey: string | null } {
  const { nameKey } = state;
  const untouched =
    nameKey !== null &&
    (state.name === SHIPPED.get(state.key) ||
      knownLocaleCodes().some((code) => resolveMessage(nameKey, code) === state.name));
  const named = { name: state.name, nameKey: untouched ? nameKey : null };
  return {
    label: orderStateLabel(named, translations, locale, defaultLocale),
    labelKey: translations.name?.[locale] ? null : named.nameKey,
  };
}
