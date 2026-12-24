import { createHash } from "node:crypto";
import { FALLBACK_LOCALE, isKnownLocale } from "../../i18n/locales.js";
import { baseMessage, baseMessageFor } from "../../i18n/message-catalog.js";

/**
 * What an override may say, and what state a stored one is in (#20 D14, ADR
 * D-012 C). Pure over the composed catalogues: the write, the snapshot's load,
 * the operator's list and `quarkino doctor` all ask these, so an override is
 * judged the same way wherever it is looked at.
 */

/** The longest override, in characters (Q4). */
export const MESSAGE_OVERRIDE_MAX_LENGTH = 1000;

/** The most overrides one instance holds (Q4). Bounds the snapshot at about 1 MB. */
export const MESSAGE_OVERRIDE_CAP = 5000;

/**
 * Where a message stands for an operator.
 *
 * - `base`: nobody overrode it.
 * - `overridden`: an override answers, written against the base as it is now.
 * - `outdated`: an override answers, and the base changed since it was written.
 * - `orphaned`: the override names a key or locale this composition does not
 *   have. It answers nowhere, and can be deleted.
 * - `invalid`: its placeholders no longer match the base's. The base answers,
 *   since a sentence missing its amount is worse than an un-customised one.
 */
export type MessageState = "base" | "overridden" | "outdated" | "orphaned" | "invalid";

/** The states a stored override can be in. */
export type OverrideState = Exclude<MessageState, "base">;

/** The placeholder names of a template, by `interpolate`'s own rule (`{name}`, `\w+`), sorted and unique. */
export function placeholdersOf(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!))].sort();
}

const placeholderSets = new Map<string, string>();
const PLACEHOLDER_SETS_HELD = 20_000;

/**
 * The placeholders of a text as one comparable string, remembered by the text:
 * a reload compares 5,000 overrides with their bases, and both are mostly the
 * same texts as last time (#20 D14, measured).
 */
function placeholderSetOf(text: string): string {
  let set = placeholderSets.get(text);
  if (set === undefined) {
    if (placeholderSets.size >= PLACEHOLDER_SETS_HELD) placeholderSets.clear();
    set = placeholdersOf(text).join(",");
    placeholderSets.set(text, set);
  }
  return set;
}

/** SHA-256 of a base text, hex: what `base_digest` holds. */
export function digestOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The digest of a base, remembered by its text: the bases are the build's, so
 * a state read over 5,000 overrides hashes each base once per process, not on
 * every list. Keyed by the text itself, so a changed base is a new entry.
 */
const baseDigests = new Map<string, string>();
const BASE_DIGESTS_HELD = 20_000;

function baseDigestOf(text: string): string {
  let digest = baseDigests.get(text);
  if (digest === undefined) {
    if (baseDigests.size >= BASE_DIGESTS_HELD) baseDigests.clear();
    digest = digestOf(text);
    baseDigests.set(text, digest);
  }
  return digest;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

/** A refusal of one proposed override: a message key and its parameters. */
export interface OverrideProblem {
  messageKey: string;
  params?: Record<string, string>;
}

/**
 * Why `message` may not override `key` in `locale`, or null when it may.
 *
 * The message is expected trimmed. The `en` base decides what exists. The
 * placeholders are the `en` base's, or those of the base the override replaces
 * in its locale: a translation may drop one its language does not need
 * (`{noun}`, an English plural, in Persian), and an override of it may too.
 * Markup is refused unless the base itself has it, in English or in the locale.
 */
export function overrideProblem(
  locale: string,
  key: string,
  message: string,
): OverrideProblem | null {
  if (!isKnownLocale(locale)) {
    return { messageKey: "message_override.unknown_locale", params: { locale } };
  }
  const english = baseMessage(FALLBACK_LOCALE, key);
  if (english === undefined) {
    return { messageKey: "message_override.unknown_key", params: { key } };
  }
  if (message.length === 0) return { messageKey: "message_override.blank" };
  if (message.length > MESSAGE_OVERRIDE_MAX_LENGTH) {
    return {
      messageKey: "message_override.too_long",
      params: { max: String(MESSAGE_OVERRIDE_MAX_LENGTH) },
    };
  }
  const local = baseMessageFor(locale, key) ?? english;
  const given = placeholdersOf(message);
  if (!sameSet(placeholdersOf(english), given) && !sameSet(placeholdersOf(local), given)) {
    // Named as the operator sees the sentence: the base in their language.
    return {
      messageKey: "message_override.placeholders",
      params: { expected: listOf(placeholdersOf(local)), given: listOf(given) },
    };
  }
  if (/[<>]/.test(message)) {
    if (!/[<>]/.test(english) && !/[<>]/.test(local)) {
      return { messageKey: "message_override.markup" };
    }
  }
  return null;
}

function listOf(names: readonly string[]): string {
  // Bare names: a value in braces would read, to the reader and to the
  // contract's own check, as a placeholder the throw site never bound.
  return names.length === 0 ? "—" : names.join(", ");
}

/** The stored fields the state is read from. */
export interface StoredOverride {
  locale: string;
  key: string;
  message: string;
  baseDigest: string;
}

/** Where a stored override stands against the catalogues this process composes. */
export function overrideState(row: StoredOverride): OverrideState {
  const english = baseMessage(FALLBACK_LOCALE, row.key);
  if (english === undefined || !isKnownLocale(row.locale)) return "orphaned";
  const base = baseMessageFor(row.locale, row.key) ?? english;
  const given = placeholderSetOf(row.message);
  if (given !== placeholderSetOf(english) && given !== placeholderSetOf(base)) return "invalid";
  return baseDigestOf(base) === row.baseDigest ? "overridden" : "outdated";
}

/** Whether a stored override answers: `overridden` and `outdated` do; the rest are skipped. */
export function overrideApplies(state: OverrideState): boolean {
  return state === "overridden" || state === "outdated";
}
