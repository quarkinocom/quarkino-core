import type { CapabilitySet } from "../authz/capabilities.js";
import { findSettingLabels } from "../../repositories/settings/setting.repository.js";
import { resolveField } from "../../i18n/translatable.js";
import { getDefaultLocale, getEnabledLocales } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { codeLabel, groupHeading, settingSearchWords } from "./labels.js";
import { deniedGroups } from "./setting-groups.js";

/** One setting as an operator would look for it: its names, never its value. */
export interface SettingName {
  key: string;
  group: string;
  label: string;
  /** The label in the instance's other languages. */
  otherLabels: string[];
  /** What else it is called, in every language of the instance. */
  searchWords: string[];
  /** Its group's heading, in the reader's language. */
  heading: string;
}

/** The settings an operator with these capabilities may list, by name. */
export async function settingNames(
  capabilities: CapabilitySet,
  locale: string,
): Promise<SettingName[]> {
  const rows = await findSettingLabels(deniedGroups(capabilities));
  const [translations, enabled, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "setting",
      rows.map((row) => row.key),
    ),
    getEnabledLocales(),
    getDefaultLocale(),
  ]);
  const others = enabled.filter((other) => other !== locale);
  return rows.map(({ key, group, label: stored }) => {
    const own = translations.get(key) ?? {};
    const labelIn = (language: string) =>
      own.label?.[language]?.trim() ||
      (codeLabel(key, stored, language)?.label ??
        resolveField(stored, own, "label", language, defaultLocale));
    return {
      key,
      group,
      label: labelIn(locale),
      otherLabels: others.map(labelIn),
      searchWords: settingSearchWords(key, [locale, ...others]),
      heading: groupHeading(group, locale).label,
    };
  });
}
