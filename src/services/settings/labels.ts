import { resolveMessage, searchWordsAt } from "../../i18n/message-catalog.js";
import { knownLocales } from "../../i18n/locales.js";
import { settingOwner } from "./reference-data.js";
import { settingSpecs, type SettingSpec } from "./setting-specs.js";
import { PROVISIONED_SECRETS } from "./secret-settings.js";
import { securitySettingSpecs } from "../security/reference-data.js";
import { opsSettingSpecs } from "../notifications/reference-data.js";

/**
 * The settings' words in the reader's language (#20 D14, D-012 G).
 *
 * A setting's label is a stored column, seeded from its spec and converged to
 * it on every sync, so a code-declared row reads its spec's literal. Each spec
 * owns three kinds of message in the namespace of the unit whose code reads it
 * (`settingOwner`, so `<owner>_setting`):
 *
 *   `<owner>_setting.<key>.label`            the setting's label
 *   `<owner>_setting.<key>.option.<value>`   a SELECT option's label
 *   `<owner>_setting.group.<group>`          a group's heading
 *
 * The keys are derived rather than written beside each spec because several
 * labels are computed (one per notification channel kind); the contract test
 * holds every spec to its messages either way.
 *
 * A label is the code's only while the row still carries the spec's literal.
 * An operator's own setting, or a label an operator rewrote, is their text and
 * is answered as it is. An operator's stored translation in the reader's
 * language still wins over the code's word: it is the instance's own choice.
 */

/**
 * A unit's message key for a setting's word, its prefix written out so the
 * message reachability census sees each family the code builds.
 */
const KEY_OF: Readonly<Record<string, (rest: string) => string>> = {
  kernel: (rest) => `kernel_setting.${rest}`,
  commerce: (rest) => `commerce_setting.${rest}`,
  content: (rest) => `content_setting.${rest}`,
  engagement: (rest) => `engagement_setting.${rest}`,
  wallet: (rest) => `wallet_setting.${rest}`,
  payments: (rest) => `payments_setting.${rest}`,
  helpdesk: (rest) => `helpdesk_setting.${rest}`,
};

/** A unit outside the map, a module of its own, names its words in its own catalogue. */
function keyIn(owner: string, rest: string): string {
  return KEY_OF[owner]?.(rest) ?? `${owner}_setting.${rest}`;
}

interface SpecWords {
  label: string;
  labelKey: string;
  options: ReadonlyMap<string, { label: string; labelKey: string }>;
}

/** What a spec's words are read from: its key, group, label and options. */
type WordedSpec = Pick<SettingSpec, "key" | "group" | "label"> & { config?: unknown };

/**
 * Every setting the code declares, wherever it is declared (#221): the main
 * list, the security engine's, the ops notifications', and the secrets the
 * instance mints for itself. Each is a row an operator sees with its label.
 */
function declaredSpecs(): readonly WordedSpec[] {
  return [
    ...settingSpecs(),
    ...securitySettingSpecs(),
    ...opsSettingSpecs(),
    ...PROVISIONED_SECRETS,
  ];
}

/** Locale names are data, not words of the code: a SELECT of languages keeps them. */
const LOCALE_SELECTS = new Set(["default_locale", "i18n_default_locale"]);

function wordsOf(spec: WordedSpec): SpecWords {
  const owner = settingOwner(spec);
  const declared = (spec.config as { options?: { value: string; label?: string }[] } | undefined)
    ?.options;
  const options = new Map<string, { label: string; labelKey: string }>();
  if (declared && !LOCALE_SELECTS.has(spec.key)) {
    for (const option of declared)
      if (option.label)
        options.set(option.value, {
          label: option.label,
          labelKey: keyIn(owner, `${spec.key}.option.${option.value}`),
        });
  }
  return { label: spec.label, labelKey: keyIn(owner, `${spec.key}.label`), options };
}

/** The code's words for a key, or undefined for a setting no spec declares. */
export function specWords(key: string): SpecWords | undefined {
  const spec = declaredSpecs().find((candidate) => candidate.key === key);
  return spec ? wordsOf(spec) : undefined;
}

/** Every spec's words, for the contract test and the heading list. */
export function allSpecWords(): { key: string; group: string; words: SpecWords }[] {
  return declaredSpecs().map((spec) => ({
    key: spec.key,
    group: spec.group,
    words: wordsOf(spec),
  }));
}

/**
 * The code's label for a stored label, or null where the code has no say: no
 * spec, or a label that is no longer the spec's literal.
 */
export function codeLabel(
  key: string,
  stored: string,
  locale: string,
): { label: string; labelKey: string } | null {
  const words = specWords(key);
  if (!words || words.label !== stored) return null;
  return {
    label: resolveMessage(words.labelKey, locale, { fallback: stored }),
    labelKey: words.labelKey,
  };
}

/**
 * What else an operator calls a setting (`<owner>_setting.<key>.search_words`, words
 * apart by commas), in each of `locales`. Most have none: their label is the word.
 */
export function settingSearchWords(key: string, locales: readonly string[]): string[] {
  const spec = declaredSpecs().find((candidate) => candidate.key === key);
  if (!spec) return [];
  return searchWordsAt(keyIn(settingOwner(spec), `${key}.search_words`), locales);
}

/** The code's label for one SELECT option, or null as above. */
export function codeOptionLabel(
  key: string,
  value: string,
  stored: string | undefined,
  locale: string,
): string | null {
  const option = specWords(key)?.options.get(value);
  if (!option || option.label !== stored) return null;
  return resolveMessage(option.labelKey, locale, { fallback: stored });
}

/**
 * The groups the code declares, each with the unit whose namespace holds its
 * heading: the one unit whose specs sit in it, or the kernel for a group two
 * units share, since the kernel is always composed.
 */
function codeGroups(): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  for (const spec of declaredSpecs()) {
    const set = owners.get(spec.group) ?? new Set<string>();
    set.add(settingOwner(spec));
    owners.set(spec.group, set);
  }
  return new Map(
    [...owners].map(([group, units]) => [group, units.size === 1 ? [...units][0]! : "kernel"]),
  );
}

/** A group's heading: the code's in the reader's language, or the group's own key. */
export function groupHeading(
  group: string,
  locale: string,
): { key: string; label: string; labelKey: string | null } {
  const owner = codeGroups().get(group);
  if (!owner) return { key: group, label: group, labelKey: null };
  const labelKey = keyIn(owner, `group.${group}`);
  return { key: group, label: resolveMessage(labelKey, locale, { fallback: group }), labelKey };
}

/** The groups the code declares, in the order they first appear among the specs. */
export function declaredGroups(): string[] {
  return [...codeGroups().keys()];
}

/**
 * Whether a label sent on a write is the code's own word in some language.
 *
 * A panel that reads a setting in Persian and sends the object back would
 * otherwise write the Persian word into the row, for every reader; the label
 * an operator did not change is not a label they meant to set.
 */
export function isCodeWordFor(key: string, label: string): boolean {
  const words = specWords(key);
  if (!words) return false;
  return knownLocales().some(
    (locale) => resolveMessage(words.labelKey, locale.code, { fallback: "" }) === label,
  );
}
