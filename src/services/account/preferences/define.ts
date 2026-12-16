/**
 * A preference is declared, never invented at a call site (M34 T34.6a).
 *
 * The shape mirrors `notifications/events/define.ts` on purpose: a small pure
 * data definition, validated at module load, with no service imports. A
 * developer mistake surfaces when the process starts rather than the first time
 * somebody opens their settings screen.
 *
 * ## Why a registry at all, for a JSON column
 *
 * The column is open; the vocabulary is not. Without a registry, a preference
 * is whatever the last feature happened to write — two spellings of the same
 * switch, a value nothing reads any more, and no way to answer "what CAN I
 * turn off?" without grepping. With one, `GET /me/preferences` can describe
 * itself, the write path can refuse an unknown key, and retiring a preference
 * is a deletion in code rather than a migration over live rows.
 */

/**
 * What kind of answer a preference takes.
 *
 * One member today, and the `switch` in the coercer is exhaustive over it — so
 * adding a second type is a compile error at every place that has to handle it,
 * which is the only reason this is a union rather than a bare boolean.
 */
export const PREFERENCE_TYPES = ["boolean"] as const;
export type PreferenceType = (typeof PREFERENCE_TYPES)[number];
export type PreferenceValue = boolean;

export interface PreferenceDefinition {
  /** Stable machine key, dotted + snake_case, e.g. "notifications.order_updates". */
  key: string;
  type: PreferenceType;
  /** What the preference reads as for somebody who has never touched it. */
  default: PreferenceValue;
  /** Message key for the person-facing label (M27) — resolved at the edge. */
  labelKey: string;
  /** Message key for the sentence under it, when one helps. */
  descriptionKey?: string;
  /**
   * Notification events this preference switches OFF when it is set `false`.
   *
   * Naming an event here is the ONLY way it can ever be suppressed, and the
   * registry refuses the ones that must always be sent. So the blast radius of
   * a preference is readable in one place rather than distributed across the
   * events themselves — the question a security review asks is "what can a
   * person stop hearing about", and this is the file that answers it.
   */
  silences?: readonly string[];

  /**
   * Which channel KINDS this preference silences on (M41 T41.3c AC4).
   *
   * Omitted means every kind, which is what every preference written before
   * M41 meant. Naming kinds narrows it — "stop putting these in my inbox" is a
   * different request from "stop emailing me about these", and a person who
   * quiets a category in the bell icon has not asked to stop getting the email.
   */
  channelKinds?: readonly string[];
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** Validates and returns one definition. Throws at module load, never at read time. */
export function definePreference(def: PreferenceDefinition): PreferenceDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Preference key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.labelKey.trim()) {
    throw new Error(`Preference "${def.key}" needs a labelKey.`);
  }
  if (def.silences && def.silences.length === 0) {
    throw new Error(
      `Preference "${def.key}" declares an empty \`silences\` — omit it rather than implying ` +
        `it suppresses something.`,
    );
  }
  if (def.channelKinds && def.channelKinds.length === 0) {
    throw new Error(
      `Preference "${def.key}" declares an empty \`channelKinds\` — omit it to mean every kind ` +
        `rather than implying it silences nothing.`,
    );
  }
  if (def.silences && def.default !== true) {
    // A preference that silences something must default to hearing it. The
    // other way round is a product that quietly withholds notices from every
    // account that has never opened its settings.
    throw new Error(`Preference "${def.key}" silences events, so it must default to true.`);
  }
  return def;
}
