import { composedMap } from "../../../modules/composed.js";
import { assertReminderScanner, type ReminderScanner } from "./define.js";

/**
 * The reminder scanners here (M41 T41.5a, M72 T72.3).
 *
 * A lookup reads the scanners composed where it runs: commerce contributes
 * the five the core has, and a reminder whose scanner is not composed finds
 * none. Nothing registers a scanner by being imported (M72 T72.4), and the
 * kernel keeps no list of them (M76 D76.4): where nothing is composed a
 * lookup is refused by name, and "defined, running here or not" is read from
 * the units the composition knows.
 */
function buildRegistry(scanners: readonly ReminderScanner[]): ReadonlyMap<string, ReminderScanner> {
  const map = new Map<string, ReminderScanner>();
  for (const scanner of scanners) {
    assertReminderScanner(scanner);
    if (map.has(scanner.key)) throw new Error(`Duplicate reminder scanner: "${scanner.key}"`);
    map.set(scanner.key, scanner);
  }
  return map;
}

const REGISTRY = composedMap("reminderScanners", buildRegistry);

export function getScanner(key: string): ReminderScanner | undefined {
  return REGISTRY.get(key);
}

/**
 * Whether the core defines this scanner, running here or not (M72 T72.3): a
 * stored reminder naming one of a disabled module's is that module's, kept
 * for when it is back, and not a mistake to warn about.
 */
export function isDefinedScanner(key: string): boolean {
  return REGISTRY.defined(key) !== undefined;
}

export function registeredScanners(): ReminderScanner[] {
  return [...REGISTRY.values()];
}
