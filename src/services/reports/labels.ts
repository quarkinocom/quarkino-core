import { resolveMessage } from "../../i18n/message-catalog.js";
import type { ReportCategoryDefinition } from "./vocabulary.js";
import type { ReportColumn, ReportDefinition, ReportSeries, ReportSeriesSpec } from "./types.js";

/**
 * A report's words in the reader's language (#20 D14, D-012 G).
 *
 * The sidebar's and the dashboard's mechanism: an entry names its message
 * (`labelKey`, `descriptionKey`) in the namespace of the unit that contributes
 * it, the message is resolved here in the request's language, and the literal
 * is what is shown where the key is absent or has no message. Every function
 * below runs on the way out, after the report cache: the cached result holds
 * the English literals, so one cached answer serves every language and none is
 * served in the wrong one.
 */

const inLocale = (key: string | undefined, literal: string, locale: string): string =>
  key ? resolveMessage(key, locale, { fallback: literal }) : literal;

/** A labelled entry as answered: its label in the reader's language, and the key or null. */
type Answered<T> = Omit<T, "labelKey"> & { label: string; labelKey: string | null };

/** A report's own label and description. */
export function reportText(
  def: Pick<ReportDefinition, "label" | "labelKey" | "description" | "descriptionKey">,
  locale: string,
): {
  label: string;
  labelKey: string | null;
  description?: string;
  descriptionKey?: string | null;
} {
  return {
    label: inLocale(def.labelKey, def.label, locale),
    labelKey: def.labelKey ?? null,
    ...(def.description === undefined
      ? {}
      : {
          description: inLocale(def.descriptionKey, def.description, locale),
          descriptionKey: def.descriptionKey ?? null,
        }),
  };
}

/** Columns, or series specs, with each label in the reader's language. */
export function localiseLabelled<T extends { label: string; labelKey?: string }>(
  entries: readonly T[],
  locale: string,
): Answered<T>[] {
  return entries.map((entry) => ({
    ...entry,
    label: inLocale(entry.labelKey, entry.label, locale),
    labelKey: entry.labelKey ?? null,
  }));
}

/**
 * A run's series, relabelled from the declaration by key.
 *
 * The series in a result were built from the spec's English label and cached
 * that way, so the label is looked up again on the way out. A series the
 * declaration does not name (none today) keeps what it carries.
 */
export function localiseSeries(
  def: Pick<ReportDefinition, "series">,
  series: readonly ReportSeries[],
  locale: string,
): (ReportSeries & { labelKey: string | null })[] {
  const specs = new Map<string, ReportSeriesSpec>(
    (def.series ?? []).map((spec) => [spec.key, spec]),
  );
  return series.map((each) => {
    const spec = specs.get(each.key);
    return {
      ...each,
      label: spec ? inLocale(spec.labelKey, each.label, locale) : each.label,
      labelKey: spec?.labelKey ?? null,
    };
  });
}

/** A picker heading in the reader's language. */
export function reportCategoryHeading(
  category: ReportCategoryDefinition,
  locale: string,
): { key: string; label: string; labelKey: string | null } {
  return {
    key: category.key,
    label: inLocale(category.labelKey, category.label, locale),
    labelKey: category.labelKey ?? null,
  };
}

/**
 * A run's envelope on the way out: the report's label, its columns and its
 * series in the reader's language. Everything else (rows, figures, meta) is
 * the data, and is passed through as it is.
 */
export function localiseRunOutput<
  O extends { label: string; columns: readonly ReportColumn[]; series: readonly ReportSeries[] },
>(def: ReportDefinition, output: O, locale: string) {
  const { label, labelKey } = reportText(def, locale);
  return {
    ...output,
    label,
    labelKey,
    columns: localiseLabelled(output.columns, locale),
    series: localiseSeries(def, output.series, locale),
  };
}
