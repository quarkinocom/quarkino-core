import {
  getCachedFeatureStates,
  setCachedFeatureStates,
} from "../../lib/cache/feature-flags-cache.js";
import { listFeatureFlags } from "../../repositories/features/feature-flag.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { defaultFeatureStates, hasFeature, isCoreFeature, knownFeatureKeys } from "./registry.js";

/**
 * Whether a feature is on (M23 T23.2): the reads, apart from the writes in
 * `feature-flags.service.ts`, which audit and notify. Anything the switches
 * gate reads from here, `notify()` included, so a notification can ask
 * whether its feature is on without importing the service that sends one when
 * a feature is toggled (M72 T72.9).
 */

/**
 * What the operator stored, per key, cached. Every row, whatever the modules:
 * which features exist is decided per app (M70 T70.6) and the cache is shared
 * by every app and process, so it holds the rows and never a view of them. A
 * row of a module that is off is kept and not read, and is the operator's
 * choice again when the module returns (OD5).
 */
async function storedFlags(): Promise<Record<string, boolean>> {
  const cached = await getCachedFeatureStates();
  if (cached) return cached;
  const stored: Record<string, boolean> = {};
  for (const row of await listFeatureFlags()) stored[row.key] = row.enabled;
  await setCachedFeatureStates(stored);
  return stored;
}

/**
 * The whole flag map: the installed features' defaults overlaid with stored
 * rows. A core feature is forced `true` regardless of any stray stored value.
 *
 * A feature of a module that is off is `false` here, not missing: callers test
 * `states[key] !== false` (the navigation, bulk actions, admin search), and a
 * missing key would read as on.
 */
export async function getFeatureStates(): Promise<Record<string, boolean>> {
  return statesFromStored(await storedFlags());
}

/** The flag map for a given set of stored rows: what `getFeatureStates` makes of the cache. */
export function statesFromStored(stored: Record<string, boolean>): Record<string, boolean> {
  const states: Record<string, boolean> = {};
  for (const key of knownFeatureKeys()) states[key] = false;
  for (const [key, fallback] of Object.entries(defaultFeatureStates())) {
    states[key] = isCoreFeature(key) ? true : (stored[key] ?? fallback);
  }
  return states;
}

/** Whether a feature is enabled here (unknown key, or a module that is off → false). */
export async function isFeatureEnabled(key: string): Promise<boolean> {
  if (!hasFeature(key)) return false;
  if (isCoreFeature(key)) return true;
  const states = await getFeatureStates();
  return states[key] ?? false;
}

/** Route-guard primitive: throw a 404 when a feature is off (hides its existence, D3). */
export async function assertFeatureEnabled(key: string): Promise<void> {
  if (!(await isFeatureEnabled(key))) throw new NotFoundError({ messageKey: "feature.not_found" });
}
