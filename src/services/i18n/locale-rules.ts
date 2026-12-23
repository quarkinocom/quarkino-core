import { isKnownLocale } from "../../i18n/locales.js";

/**
 * What the instance's languages must be, asked by both doors that write them
 * (D-012 D): the language surface (`PUT /admin/i18n/locales`) and the generic
 * settings PATCH of `i18n_active_locales` or `i18n_default_locale`. One
 * function, so the two doors cannot come to disagree about what they refuse.
 *
 * Pure: the caller reads whatever half of the pair it is not writing.
 */

export interface LocaleRuleProblem {
  /** The request field the problem is about. */
  readonly field: "enabled" | "default";
  readonly messageKey: string;
  readonly params?: Record<string, string>;
}

/** The first problem with a pair of enabled languages and a default, or null. */
export function localePairProblem(
  enabled: readonly string[],
  defaultLocale: string,
): LocaleRuleProblem | null {
  if (enabled.length === 0) return { field: "enabled", messageKey: "settings.locales_empty" };
  const unknown = enabled.filter((code) => !isKnownLocale(code));
  if (unknown.length > 0) {
    return {
      field: "enabled",
      messageKey: "settings.locales_unknown",
      params: { codes: unknown.join(", ") },
    };
  }
  if (!isKnownLocale(defaultLocale)) {
    return {
      field: "default",
      messageKey: "settings.locales_unknown",
      params: { codes: defaultLocale },
    };
  }
  if (!enabled.includes(defaultLocale)) {
    return {
      field: "default",
      messageKey: "locale.default_not_enabled",
      params: { locale: defaultLocale },
    };
  }
  return null;
}
