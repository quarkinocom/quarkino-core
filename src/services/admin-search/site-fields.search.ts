import { findSingletonFields } from "../../repositories/content/singleton-fields.repository.js";
import { getDefaultLocale, getEnabledLocales } from "../i18n/locale-settings.js";
import { loadEntityTranslations, type EntityTranslations } from "../i18n/translation-store.js";
import { resolveField } from "../../i18n/translatable.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";
import { bestMatches } from "./words.js";

/** The labels a group's own fields carry in the definition's configuration. */
function innerLabels(config: unknown): string[] {
  const { subFields, itemFields } = (config ?? {}) as Record<string, unknown>;
  return [subFields, itemFields]
    .flatMap((list) => (Array.isArray(list) ? (list as unknown[]) : []))
    .map((field) => (field as { label?: unknown } | null)?.label)
    .filter((label): label is string => typeof label === "string");
}

/**
 * The fields of the pages a shop has one of (its site's facts, its footer): the
 * opening hours are a field somebody named there, not a setting, and the entry
 * search finds words of a page's text and never the name of its field.
 */
export const siteFieldsSearchProvider = defineAdminSearchProvider({
  key: "site_fields",
  order: 7,
  label: "Site fields",
  labelKey: "content_nav.search.site_fields",
  type: "site_field",
  capability: "content:manage",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const [enabled, defaultLocale] = await Promise.all([getEnabledLocales(), getDefaultLocale()]);
    const pages = await findSingletonFields(ctx.organizationId, ctx.viewer, [
      ...new Set([ctx.locale, defaultLocale, ...enabled]),
    ]);
    const [types, fields] = await Promise.all([
      loadEntityTranslations(
        "contentType",
        pages.map((page) => page.type.id),
      ),
      loadEntityTranslations(
        "contentField",
        pages.flatMap((page) => page.fields.map((field) => field.id)),
      ),
    ]);
    const languages = [...new Set([ctx.locale, ...enabled])];
    const namesOf = (stored: string, own: EntityTranslations | undefined, field: string) =>
      languages.map((language) => resolveField(stored, own ?? {}, field, language, defaultLocale));
    const rows = pages.flatMap((page) => {
      const pageNames = namesOf(page.type.name, types.get(page.type.id), "name");
      return page.fields.map((field) => ({
        entryId: page.entryId,
        key: field.key,
        names: namesOf(field.label, fields.get(field.id), "label"),
        inner: innerLabels(field.config),
        pageNames,
      }));
    });
    return bestMatches(
      query,
      rows,
      ({ names, key, inner, pageNames }) => ({
        names: [...names, key],
        words: [...inner, ...pageNames],
      }),
      limit,
    ).map(({ entryId, key, names, pageNames }) => ({
      id: `${entryId}:${key}`,
      title: names[0]!,
      subtitle: pageNames[0]!,
      type: "site_field",
      adminPath: `/content/entries/${entryId}?field=${encodeURIComponent(key)}`,
    }));
  },
});
