import { composedMap } from "../../modules/composed.js";
import { assistActions } from "./actions.js";
import type { AssistActionDefinition } from "./types.js";

/**
 * The assist-action registry (M45 T45.3a).
 *
 * Built from explicit imports the way every other registry here is — no
 * filesystem scan, so the set is deterministic and an action cannot appear
 * because of an import order nobody controls. One guard, and it catches the
 * failure that would otherwise be silent: two actions with one key, where the
 * second wins invisibly and which one that is depends on import order.
 *
 * Which actions an instance offers is its modules' (M72 T72.2): content
 * contributes the six the core has, and the registry holds the ones the
 * answering app composed; where nothing was composed, every one.
 */
function buildRegistry(
  definitions: readonly AssistActionDefinition[],
): Map<string, AssistActionDefinition> {
  const map = new Map<string, AssistActionDefinition>();
  for (const def of definitions) {
    const existing = map.get(def.key);
    if (existing) {
      throw new Error(
        `Duplicate assist action key "${def.key}" — declared as "${existing.label}" and again as ` +
          `"${def.label}". One of them silently wins, and which one depends on import order.`,
      );
    }
    map.set(def.key, def);
  }
  return map;
}

const REGISTRY = composedMap("assistActions", assistActions, buildRegistry);

export function allAssistActions(): AssistActionDefinition[] {
  return [...REGISTRY.values()];
}

export function getAssistAction(key: string): AssistActionDefinition | undefined {
  return REGISTRY.get(key);
}

export function assistActionKeys(): string[] {
  return [...REGISTRY.keys()].sort();
}

/** Test seam — build a registry from arbitrary definitions to assert the guard. */
export { buildRegistry as buildAssistRegistryForTests };
