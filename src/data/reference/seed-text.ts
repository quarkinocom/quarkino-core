import { isKnownLocale } from "../../i18n/locales.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import type { ReferenceContext, ReferenceTx } from "./define.js";

/**
 * A seeded row's human words in the instance's language (#221).
 *
 * A row's name or description is a `default` field: written when the row is
 * made, and again by a later sync only while nobody has edited it since. Its
 * words are a message, resolved in the instance's default language and
 * falling back to the English the code has always written. So an instance
 * installed in Persian is seeded in Persian, an operator's own wording is
 * never rewritten, and an untouched row follows the language: the language is
 * the one the instance uses now (`i18n_default_locale`), not the one it was
 * installed with, so a later change of default language reaches every
 * untouched row on the next sync.
 */
export async function seedLocale(context: ReferenceContext, tx: ReferenceTx): Promise<string> {
  const row = await tx.setting.findUnique({
    where: { key: "i18n_default_locale" },
    select: { value: true },
  });
  const now = typeof row?.value === "string" ? row.value : null;
  return now && isKnownLocale(now) ? now : context.defaultLocale;
}

/** The words a seeded row is given, in `locale`, or `english`. */
export function seedText(key: string, locale: string, english: string): string {
  return resolveMessage(key, locale, { fallback: english });
}
