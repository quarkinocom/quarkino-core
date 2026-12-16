import { findUserById, updateUserPreferences } from "../../repositories/user/user.repository.js";
import { UnauthorizedError, ValidationError } from "../../utils/app-error.js";
import type { PreferenceValue } from "./preferences/define.js";
import {
  getPreferenceDefinition,
  isCorePreference,
  preferenceDefinitions,
  silencingPreference,
} from "./preferences/registry.js";

/**
 * Reading and writing one person's own choices (M34 T34.6a).
 *
 * Every function here goes through the registry, on the way in AND on the way
 * out. That looks redundant for exactly as long as the registry never changes —
 * the same argument the settings resolver makes about classification (#153). A
 * preference retired in code leaves its value behind in a JSON column nobody
 * migrates, and a read path that trusted the write path would go on serving it.
 */

/** A preference as the person sees it: what it is, and what they chose. */
export interface PreferenceDescriptor {
  key: string;
  type: string;
  default: PreferenceValue;
  value: PreferenceValue;
  label: string;
  labelKey: string;
  description?: string;
  descriptionKey?: string;
}

function asBag(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The stored bag projected through the registry: every registered preference,
 * the person's answer where they gave one and the declared default where they
 * did not, and nothing else at all.
 */
export function resolvePreferences(stored: unknown): Record<string, PreferenceValue> {
  const bag = asBag(stored);
  const out: Record<string, PreferenceValue> = {};
  for (const def of preferenceDefinitions()) {
    const value = bag[def.key];
    out[def.key] = typeof value === "boolean" ? value : def.default;
  }
  return out;
}

/** The self-describing form: the registry plus this person's answers. */
export function describePreferences(
  stored: unknown,
  translate: (key: string) => string,
): PreferenceDescriptor[] {
  const values = resolvePreferences(stored);
  return preferenceDefinitions().map((def) => {
    const descriptor: PreferenceDescriptor = {
      key: def.key,
      type: def.type,
      default: def.default,
      value: values[def.key]!,
      label: translate(def.labelKey),
      labelKey: def.labelKey,
    };
    if (def.descriptionKey) {
      descriptor.description = translate(def.descriptionKey);
      descriptor.descriptionKey = def.descriptionKey;
    }
    return descriptor;
  });
}

/**
 * Is this event one the recipient has switched off, on this channel kind?
 *
 * False for an event no preference silences, which is most of them and every
 * protected one — so the default answer to "may I drop this message" is no.
 *
 * `channelKind` is optional and, when a preference names kinds, decides whether
 * it applies here (M41 T41.3c AC4). Omitting it asks the pre-M41 question —
 * "is this switched off at all" — which is what the callers that do not know
 * their kind still want.
 */
export function eventSilencedFor(eventKey: string, stored: unknown, channelKind?: string): boolean {
  const key = silencingPreference(eventKey);
  if (!key) return false;
  if (channelKind) {
    const kinds = getPreferenceDefinition(key)?.channelKinds;
    if (kinds && !kinds.includes(channelKind)) return false;
  }
  return resolvePreferences(stored)[key] === false;
}

async function loadUser(userId: string) {
  const user = await findUserById(userId);
  if (!user) throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  return user;
}

export async function getPreferences(
  userId: string,
  translate: (key: string) => string,
): Promise<PreferenceDescriptor[]> {
  return describePreferences((await loadUser(userId)).preferences, translate);
}

/**
 * Apply a partial update. Unknown keys and wrong-typed values are refused
 * together, with the offending key named — a 422 saying "invalid" would leave
 * the client guessing which of the five switches it got wrong.
 *
 * The write PRUNES: what lands in the column is the merge of the stored bag and
 * the patch, projected through the registry. A value for a preference that no
 * longer exists is not carried forward by an unrelated edit, so the column
 * never accumulates answers to questions the product stopped asking.
 *
 * An answer to a preference of a module this instance does not run is not
 * such a value (M72 T72.3): it is kept as it is, so re-enabling the module
 * finds it. What is pruned is an answer the core no longer defines at all.
 */
export async function updatePreferences(
  userId: string,
  patch: Record<string, unknown>,
  translate: (key: string) => string,
): Promise<PreferenceDescriptor[]> {
  const user = await loadUser(userId);

  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch)) {
    const definition = getPreferenceDefinition(key);
    if (!definition) {
      fields[key] = "account.preference_unknown";
      continue;
    }
    if (typeof value !== "boolean") {
      fields[key] = "account.preference_type";
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, { messageKey: "account.preference_invalid" });
  }

  // Only what the person has actually ANSWERED is stored. Writing the resolved
  // set instead — defaults included — would freeze today's default into every
  // account that has never been asked, so an instance changing a default later
  // would change it for nobody.
  const bag = asBag(user.preferences);
  const next: Record<string, PreferenceValue> = {};
  for (const [key, answered] of Object.entries(bag)) {
    const kept = getPreferenceDefinition(key) !== undefined || isCorePreference(key);
    if (kept && typeof answered === "boolean") next[key] = answered;
  }
  for (const [key, value] of Object.entries(patch)) next[key] = value as PreferenceValue;

  const updated = await updateUserPreferences(userId, next);
  return describePreferences(updated.preferences, translate);
}
