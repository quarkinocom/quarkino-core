import { defineDashboardWidget } from "./define.js";
import { getCoverage } from "../../i18n/coverage.service.js";
import { getDefaultLocale, getEnabledLocales } from "../../i18n/locale-settings.js";
import { entityCoverageTypes } from "../../i18n/translatable-registry.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * Translation-coverage widget (M28 T28.10) — per-enabled-locale completeness of
 * the mapping-translated reference data, aggregated across every translatable
 * entity type. Gated by `content:manage` (editors + owner). The default locale
 * is 100% by definition and omitted; a blank list means fully translated.
 */
export const i18nWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "i18n.coverage",
    title: "Translation coverage",
    titleKey: "dashboard_widget.i18n_coverage.title",
    description: "Per-locale completeness across translatable content and reference data.",
    descriptionKey: "dashboard_widget.i18n_coverage.description",
    icon: "languages",
    category: "content",
    capability: "content:manage",
    answersFor: { kind: "organization" },
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async (ctx) => {
      const [enabled, defaultLocale] = await Promise.all([getEnabledLocales(), getDefaultLocale()]);
      const targets = enabled.filter((l) => l !== defaultLocale);
      const types = entityCoverageTypes();

      const items = await Promise.all(
        targets.map(async (locale) => {
          let total = 0;
          let translated = 0;
          for (const entityType of types) {
            const c = await getCoverage(
              entityType,
              locale,
              ctx.admin.organizationId,
              ctx.admin.capabilities,
            );
            total += c.total;
            translated += c.translated;
          }
          const percent = total === 0 ? 100 : Math.round((translated / total) * 100);
          return { locale, percent, translated, total };
        }),
      );
      return { kind: "list", items };
    },
  }),
];
