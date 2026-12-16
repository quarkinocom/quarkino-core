import { composedDerived } from "../../../modules/composed.js";
import type { PreferenceDefinition, PreferenceValue } from "./define.js";
import { notificationPreferences } from "./notification.preferences.js";

/**
 * The aggregated preference registry (M34 T34.6a).
 *
 * Built the way the notification-event registry is built, for the same reasons:
 * explicit imports rather than a filesystem scan, a hard uniqueness guard, and
 * every check run at module load so a mistake cannot reach a request.
 *
 * Four things are refused, and each of them is a bug that would otherwise be
 * silent. Two are refused here:
 *
 * 1. **Two preferences with one key** — the second would win, invisibly, and
 *    which one that is would depend on import order.
 * 2. **Two preferences silencing one event** — two switches for one
 *    notification disagree the first time either is used.
 *
 * and two where a preference is composed with the events it silences
 * (`preferences` in `src/modules/composition.ts`), since the registry holds no
 * list of the events (M76 D76.4):
 *
 * 3. **A preference silencing an event that does not exist** — a switch wired
 *    to nothing. It looks like it works, because turning it off changes no
 *    behaviour anybody notices.
 * 4. **A preference silencing an event that must always be sent** — the actual
 *    security failure this task can cause, refused with the reason from
 *    `silenceable.ts` quoted in the message.
 *
 * Which preferences exist is the modules' (M72 T72.1): each is contributed by
 * the manifest of the module whose events it silences, and the registry holds
 * the ones the answering app composed. The checks run once per composition,
 * the first time it is read; where nothing was composed, every preference the
 * core has is checked here, at module load.
 */

const ALL_DEFINITIONS: readonly PreferenceDefinition[] = [...notificationPreferences];

function buildRegistry(
  definitions: readonly PreferenceDefinition[],
): Map<string, PreferenceDefinition> {
  const map = new Map<string, PreferenceDefinition>();
  const claimedBy = new Map<string, string>();

  for (const def of definitions) {
    if (map.has(def.key)) {
      throw new Error(`Duplicate preference key registered: "${def.key}"`);
    }
    for (const eventKey of def.silences ?? []) {
      const owner = claimedBy.get(eventKey);
      if (owner) {
        throw new Error(
          `Preference "${def.key}" silences "${eventKey}", which "${owner}" already silences — ` +
            `two switches for one notification disagree the first time either is used.`,
        );
      }
      claimedBy.set(eventKey, def.key);
    }
    map.set(def.key, def);
  }
  return map;
}

function buildSilencers(registry: Map<string, PreferenceDefinition>): Map<string, string> {
  const out = new Map<string, string>();
  for (const def of registry.values()) {
    for (const eventKey of def.silences ?? []) out.set(eventKey, def.key);
  }
  return out;
}

interface Built {
  registry: Map<string, PreferenceDefinition>;
  silencers: Map<string, string>;
  definitions: readonly PreferenceDefinition[];
}

function build(definitions: readonly PreferenceDefinition[]): Built {
  const registry = buildRegistry(definitions);
  return {
    registry,
    silencers: buildSilencers(registry),
    definitions: Object.freeze([...registry.values()]),
  };
}

/**
 * The registry of the preferences composed where this runs: checked for every
 * preference the core has at module load, and for each composed list the
 * first time it is read.
 */
const active = composedDerived("preferences", ALL_DEFINITIONS, build);

/** The preferences that exist where this runs, in declaration order. */
export function preferenceDefinitions(): readonly PreferenceDefinition[] {
  return active().definitions;
}

export function getPreferenceDefinition(key: string): PreferenceDefinition | undefined {
  return active().registry.get(key);
}

/**
 * Whether the core defines this preference, enabled here or not (M72 T72.3).
 * A stored answer to one a disabled module owns is kept, never pruned: the
 * person answered it, and re-enabling the module must find their answer.
 */
export function isCorePreference(key: string): boolean {
  return active.every.registry.has(key);
}

export function silencingPreference(eventKey: string): string | undefined {
  return active().silencers.get(eventKey);
}

export function preferenceDefaults(): Record<string, PreferenceValue> {
  return Object.fromEntries(preferenceDefinitions().map((def) => [def.key, def.default]));
}

export { buildRegistry as buildRegistryForTests };
