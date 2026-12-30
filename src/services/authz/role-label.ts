import { FALLBACK_LOCALE, knownLocaleCodes } from "../../i18n/locales.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { currentRequestLocale } from "../../lib/request-context.js";
import { SYSTEM_ROLES } from "./system-roles.js";

const SPECS = new Map<string, (typeof SYSTEM_ROLES)[number]>(
  SYSTEM_ROLES.map((spec) => [spec.key, spec]),
);

/** The key of a seeded word a row still holds, in whichever language it was seeded; else null. */
function seededKey(key: string, stored: string | null, english: string): string | null {
  const untouched =
    stored === english || knownLocaleCodes().some((code) => resolveMessage(key, code) === stored);
  return untouched ? key : null;
}

/**
 * What a role is called, in the reader's language (#221 seeds its words in the
 * instance's own, once). A system role that still holds its seeded name reads
 * in every language; a name an operator wrote is theirs, with a null key. The
 * stored `name` stays beside it: it is what a form edits.
 */
export function roleLabel(
  role: { key: string; name: string },
  locale: string = currentRequestLocale() ?? FALLBACK_LOCALE,
): { label: string; labelKey: string | null } {
  const spec = SPECS.get(role.key);
  const labelKey = spec ? seededKey(`role.seed.${role.key}.name`, role.name, spec.name) : null;
  return {
    label: labelKey ? resolveMessage(labelKey, locale, { fallback: role.name }) : role.name,
    labelKey,
  };
}

/** The same of a role's description. */
export function roleDescriptionLabel(
  role: { key: string; description: string | null },
  locale: string = currentRequestLocale() ?? FALLBACK_LOCALE,
): string | null {
  const spec = SPECS.get(role.key);
  const key =
    spec &&
    role.description !== null &&
    seededKey(`role.seed.${role.key}.description`, role.description, spec.description);
  return key ? resolveMessage(key, locale, { fallback: spec.description }) : role.description;
}
