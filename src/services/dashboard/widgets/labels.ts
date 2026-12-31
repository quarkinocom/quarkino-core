import { resolveMessage } from "../../../i18n/message-catalog.js";
import { withActionLabel } from "../../audit/labels.js";
import type { WidgetCategoryDefinition } from "./categories.js";
import type { DashboardRange, DashboardWidgetDefinition, WidgetData } from "./types.js";

/**
 * The dashboard's words in the reader's language (#20 D14, D-012 G).
 *
 * The mechanism is the sidebar's: an entry names its message (`titleKey`,
 * `labelKey`) in the namespace of the unit that contributes it, the message is
 * resolved here in the request's language, and the literal is what is shown
 * where the key is absent or has no message. Everything below runs after the
 * widget cache, never inside it: the cache holds keys and literals, so one
 * cached answer serves every language and none is served in the wrong one.
 */

const inLocale = (key: string | undefined, literal: string, locale: string): string =>
  key ? resolveMessage(key, locale, { fallback: literal }) : literal;

/** A widget's title, and the key it came from (null when it is a literal). */
export function widgetTitle(
  def: Pick<DashboardWidgetDefinition, "title" | "titleKey">,
  locale: string,
): { title: string; titleKey: string | null } {
  return { title: inLocale(def.titleKey, def.title, locale), titleKey: def.titleKey ?? null };
}

/** A widget's description, when it has one, and the key it came from. */
export function widgetDescription(
  def: Pick<DashboardWidgetDefinition, "description" | "descriptionKey">,
  locale: string,
): { description?: string; descriptionKey?: string | null } {
  if (def.description === undefined) return {};
  return {
    description: inLocale(def.descriptionKey, def.description, locale),
    descriptionKey: def.descriptionKey ?? null,
  };
}

/** A picker heading in the reader's language. */
export function categoryHeading(
  category: WidgetCategoryDefinition,
  locale: string,
): { key: string; label: string; labelKey: string | null } {
  return {
    key: category.key,
    label: inLocale(category.labelKey, category.label, locale),
    labelKey: category.labelKey ?? null,
  };
}

/** What a figure's `delta` is measured against: as many days, just before these. */
export function againstPrevious({ days }: Pick<DashboardRange, "days">) {
  return {
    deltaLabel: `vs previous ${days}d`,
    deltaLabelKey: "dashboard_widget.delta.previous_period",
    deltaLabelParams: { days: String(days) },
  };
}

/** A sentence's whole numbers in the digits its language is written with; `deltaLabelParams` keeps them plain. */
function inDigitsOf(
  locale: string,
  params: Readonly<Record<string, string>>,
): Record<string, string> {
  const format = new Intl.NumberFormat(locale, { useGrouping: false });
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      /^\d+$/.test(value) ? format.format(Number(value)) : value,
    ]),
  );
}

type Labelled = { label?: unknown; labelKey?: unknown };

function relabel<T extends Labelled>(entry: T, locale: string): T {
  if (typeof entry.labelKey !== "string" || typeof entry.label !== "string") return entry;
  return { ...entry, label: resolveMessage(entry.labelKey, locale, { fallback: entry.label }) };
}

/**
 * A tile's own fixed words (a list's rows, a gauge's segments, a status's checks,
 * what a figure's change is) in the reader's language. Only an entry that names its `labelKey` changes; a name a
 * resolver read from the data stays as it is. A feed's action is a code, and gets its name beside it, as on a row of
 * the audit log.
 */
export function localiseWidgetData(data: WidgetData | null, locale: string): WidgetData | null {
  if (data === null) return null;
  if (data.kind === "list") {
    return { ...data, items: data.items.map((item) => relabel(item as Labelled, locale)) };
  }
  if (data.kind === "stat" && data.deltaLabelKey && data.deltaLabel !== undefined) {
    const deltaLabel = resolveMessage(data.deltaLabelKey, locale, {
      params: inDigitsOf(locale, data.deltaLabelParams ?? {}),
      fallback: data.deltaLabel,
    });
    return { ...data, deltaLabel };
  }
  if (data.kind === "feed") {
    return { ...data, events: data.events.map((event) => withActionLabel(event, locale)) };
  }
  if (data.kind === "status") {
    return { ...data, checks: data.checks.map((check) => relabel(check, locale)) };
  }
  if (data.kind === "gauge" && data.segments) {
    return { ...data, segments: data.segments.map((segment) => relabel(segment, locale)) };
  }
  return data;
}
