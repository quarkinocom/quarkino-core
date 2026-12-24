import { resolveMessage } from "../../i18n/message-catalog.js";

/**
 * The transfer catalogues' words in the reader's language (#20 D14, D-012 G).
 *
 * The mechanism of the sidebar, the dashboard and the reports: an exporter, an
 * importer and each column name their message (`labelKey`, `descriptionKey`)
 * in the namespace of the unit that contributes them, and the message is
 * resolved here, in the request's language, for the two catalogues only.
 *
 * A FILE keeps the literal. A column's label is the header an export writes,
 * the header an import template writes, the header an import matches on and
 * the column a failure report names; a header in the operator's language would
 * make a file exported in Persian unreadable to an import run in English. The
 * column's `key` is what joins the panel's word to the file's.
 */

const inLocale = (key: string | undefined, literal: string, locale: string): string =>
  key ? resolveMessage(key, locale, { fallback: literal }) : literal;

/** An exporter's or importer's own label and description, as a catalogue answers them. */
export function transferText(
  def: { label: string; labelKey?: string; description?: string; descriptionKey?: string },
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
    ...(def.description
      ? {
          description: inLocale(def.descriptionKey, def.description, locale),
          descriptionKey: def.descriptionKey ?? null,
        }
      : {}),
  };
}

/** A column's label as a catalogue answers it: the reader's word, and the key or null. */
export function columnLabel(
  column: { label: string; labelKey?: string },
  locale: string,
): { label: string; labelKey: string | null } {
  return {
    label: inLocale(column.labelKey, column.label, locale),
    labelKey: column.labelKey ?? null,
  };
}
