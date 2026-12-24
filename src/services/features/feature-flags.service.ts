import { featureText } from "./labels.js";
import { prisma } from "../../database/prisma.js";
import {
  deleteFeatureFlag,
  listFeatureFlags,
  upsertFeatureFlag,
  withFeatureLock,
} from "../../repositories/features/feature-flag.repository.js";
import { bustFeatureStatesCache } from "../../lib/cache/feature-flags-cache.js";
import { bustSaleRulesCache } from "../../lib/cache/sale-rules-cache.js";
import { recordAudit } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import { resolvePolicyFor } from "../security/two-factor-policy.js";
import { AppError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { errorKeyOf } from "../../i18n/error-keys.js";
import {
  allFeatures,
  defaultFeatureStates,
  dependenciesOf,
  dependencyDepth,
  dependentsOf,
  getFeature,
  hasFeature,
  knownFeatureKeys,
} from "./registry.js";
import type { FeatureDefinition, FeatureView } from "./types.js";

/**
 * The runtime feature-flag layer (M23 T23.2). Reads answer "is X on?" fast
 * (cached), falling back to the registry default when no row exists. Writes
 * (`setFeature`) enforce integrity so the surface can never end up incoherent:
 * a core feature can't be disabled, a feature can't be enabled while a
 * dependency is off, and a feature can't be disabled while an enabled feature
 * depends on it. Disabling `two_factor` while an admin role's policy = required
 * is refused so admins can't be stranded (owner decision).
 */

/**
 * The safety guard asks "would turning 2FA off strand an account that is
 * required to hold one". Since #537 that question is asked of the ROLES that
 * exist in this instance, not of a fixed enum — an operator's own role can
 * demand a second factor too, and the enum could never have known about it.
 */

import { getFeatureStates, statesFromStored } from "./feature-state.js";

export { assertFeatureEnabled, getFeatureStates, isFeatureEnabled } from "./feature-state.js";

/** Whether any admin role's 2FA policy demands the second factor (the safety guard). */
async function anyAdminRoleRequiresTwoFactor(): Promise<boolean> {
  const roles: { key: string }[] = await prisma.role.findMany({ select: { key: true } });
  const modes = await Promise.all(
    roles.map((role) => resolvePolicyFor({ role: "ADMIN", roleKeys: [role.key] })),
  );
  // Plus the broad "any admin" entry, for an instance whose roles say nothing.
  modes.push(await resolvePolicyFor({ role: "ADMIN", roleKeys: [] }));
  return modes.includes("required");
}

export interface ToggleActor {
  id: string;
}

/**
 * Toggle a feature with full integrity enforcement. Returns the resulting state.
 * Throws: 404 unknown key · 409 core / dependency / two_factor-policy violations.
 */
export async function setFeature(
  key: string,
  enabled: boolean,
  actor: ToggleActor,
): Promise<{ key: string; enabled: boolean }> {
  const def = getFeature(key);
  if (!def) throw new NotFoundError({ messageKey: "feature.unknown", params: { key } });

  // The check and the write are one step under one lock, on the rows as they are
  // now and not on the cache (F-318): the cache is up to 30 s old, and two
  // operators who each saw a state that allowed their switch could otherwise
  // both write one that no longer holds together (a dependent on, its
  // dependency off).
  await withFeatureLock(async (tx) => {
    await assertToggleAllowed(def, key, enabled, await storedStates(tx));
    // A no-op toggle (already in the target state) is fine but still idempotent.
    await upsertFeatureFlag(key, enabled, actor.id, tx);
  });
  await bustFeatureStatesCache();
  // A toggled module changes which sale rules exist at all (M29 T29.3), so no
  // cached bundle may survive it.
  await bustSaleRulesCache();
  await recordAudit({
    actorId: actor.id,
    action: enabled ? "feature.enabled" : "feature.disabled",
    targetType: "feature",
    targetId: key,
  });
  await notify(
    "admin.feature_toggled",
    { feature: def.label, key, state: enabled ? "enabled" : "disabled" },
    { dedupeKey: `feature-${key}-${enabled ? "on" : "off"}-${Date.now()}` },
  );
  return { key, enabled };
}

/** The flag map as the rows stand now, read inside the lock's transaction. */
async function storedStates(
  tx: Parameters<Parameters<typeof withFeatureLock>[0]>[0],
): Promise<Record<string, boolean>> {
  const stored: Record<string, boolean> = {};
  for (const row of await listFeatureFlags(tx)) stored[row.key] = row.enabled;
  return statesFromStored(stored);
}

/** The rules a feature's state is held to, whoever moves it: 409 on each. */
async function assertToggleAllowed(
  def: FeatureDefinition,
  key: string,
  enabled: boolean,
  states: Readonly<Record<string, boolean>>,
): Promise<void> {
  if (!enabled) {
    if (def.core)
      throw new ConflictError({ messageKey: "feature.core_cannot_disable", params: { key } });
    // Refuse if an enabled feature depends on this one.
    const activeDependents = dependentsOf(key).filter((d) => states[d]);
    if (activeDependents.length > 0) {
      throw new ConflictError({
        messageKey: "feature.has_active_dependents",
        params: { key, dependents: activeDependents.join(", ") },
      });
    }
    // Safety: never strand admins behind a required 2FA policy.
    if (key === "two_factor" && (await anyAdminRoleRequiresTwoFactor())) {
      throw new ConflictError({ messageKey: "feature.two_factor_required_by_policy" });
    }
  } else {
    // Refuse if any dependency is off.
    const missing = dependenciesOf(key).filter((d) => !states[d]);
    if (missing.length > 0) {
      throw new ConflictError({
        messageKey: "feature.missing_dependencies",
        params: { key, dependencies: missing.join(", ") },
      });
    }
  }
}

/**
 * Put a feature's flag back as it was stored (#1327): `stored` is the row's
 * value, or `null` when there was no row and the feature answered with its
 * default. What takes back a change that was not an operator's decision, a
 * recipe's `feature` step.
 *
 * `null` deletes the row rather than writing the default into one: an instance
 * that followed the default follows it again, and a release that changes the
 * default still reaches it.
 *
 * A feature of a module that is known and off is restored too. An operator's
 * toggle asks the enabled features, since nobody switches a feature of a
 * module that is not running; taking a change back must not wait for the
 * module, as retention and the export do not (M76 D76.9). Nothing depends on
 * such a feature here, so its row is written as it was and no rule is asked.
 * A feature that is running is held to every rule a toggle is.
 */
export async function restoreFeatureFlag(
  key: string,
  stored: boolean | null,
  actor: ToggleActor,
): Promise<void> {
  if (stored !== null && getFeature(key)) {
    await setFeature(key, stored, actor);
    return;
  }
  if (!knownFeatureKeys().includes(key)) {
    throw new NotFoundError({ messageKey: "feature.unknown", params: { key } });
  }
  await withFeatureLock(async (tx) => {
    if (stored === null) {
      const running = getFeature(key);
      if (running) {
        // Back to the default, held to what a toggle to that state is held to.
        const target = defaultFeatureStates()[key] ?? false;
        const states = await storedStates(tx);
        if (states[key] !== target) await assertToggleAllowed(running, key, target, states);
      }
      await deleteFeatureFlag(key, tx);
    } else {
      await upsertFeatureFlag(key, stored, actor.id, tx);
    }
  });
  await bustFeatureStatesCache();
  await bustSaleRulesCache();
  const state = stored ?? defaultFeatureStates()[key] ?? false;
  await recordAudit({
    actorId: actor.id,
    action: state ? "feature.enabled" : "feature.disabled",
    targetType: "feature",
    targetId: key,
    metadata: { restored: true, stored },
  });
}

/** One row of the bulk answer, before the controller localises its message. */
export interface BulkFeatureResult {
  key: string;
  ok: boolean;
  enabled?: boolean;
  error?: string;
  errorKey?: string;
  params?: Record<string, string | number>;
}

/**
 * Apply many toggles in dependency order with per-key partial success (T23.3
 * bulk). Each key is validated against the state *resulting* from the prior keys,
 * so a batch that enables a dependency and its dependent together succeeds.
 */
export async function setFeatures(
  changes: Record<string, boolean>,
  actor: ToggleActor,
): Promise<BulkFeatureResult[]> {
  // Enables applied shallow→deep (a dependency before its dependent), then
  // disables deep→shallow (a dependent before its dependency) — a safe order for
  // interdependent batches. Unknown keys sort last (they'll fail per-key).
  const rank = (k: string) => (hasFeature(k) ? dependencyDepth(k) : Number.MAX_SAFE_INTEGER);
  const entries = Object.entries(changes);
  const ordered = [
    ...entries.filter(([, v]) => v).sort(([a], [b]) => rank(a) - rank(b)),
    ...entries.filter(([, v]) => !v).sort(([a], [b]) => rank(b) - rank(a)),
  ];
  const results: BulkFeatureResult[] = [];
  for (const [key, enabled] of ordered) {
    if (typeof enabled !== "boolean") {
      results.push({ key, ok: false, error: "Value must be a boolean." });
      continue;
    }
    try {
      const res = await setFeature(key, enabled, actor);
      results.push({ key, ok: true, enabled: res.enabled });
    } catch (err) {
      // A refusal keeps what the single switch answers with: its registered key
      // and the values its message is made of (F-317), so the caller can name
      // the dependents and the controller can write the message in the
      // caller's language.
      if (err instanceof AppError) {
        results.push({
          key,
          ok: false,
          error: err.message,
          errorKey: errorKeyOf(err),
          ...(err.messageParams ? { params: err.messageParams } : {}),
        });
      } else {
        results.push({ key, ok: false, error: err instanceof Error ? err.message : "Failed." });
      }
    }
  }
  return results;
}

// 🔴 `assertKnownFeature` was deleted here (#932). It threw
// `BadRequestError({ messageKey: "feature.unknown" })` — a second answer to a
// question `requireFeature` twenty lines above already answers with
// `NotFoundError`, for the feature key a path addresses — and its doc comment
// said "used by the admin API". It had **no callers at all**, in src, in test,
// or in scripts. A second answer that nothing reaches is still a second
// answer: the next person to need this guard would have found it, used it, and
// the vocabulary would have split for real.

/** The enabled feature keys the public `GET /config` advertises (public + on). */
export async function enabledPublicFeatures(): Promise<string[]> {
  const states = await getFeatureStates();
  return allFeatures()
    .filter((def) => def.public && states[def.key] !== false)
    .map((def) => def.key);
}

/**
 * The full feature catalog with live state + computed dependents — the payload
 * the admin feature-management screen renders (T23.3).
 */
export async function getFeatureCatalog(locale: string): Promise<FeatureView[]> {
  const states = await getFeatureStates();
  return allFeatures().map((def) => ({
    key: def.key,
    ...featureText(def, locale),
    group: def.group,
    core: def.core === true,
    enabled: states[def.key] ?? false,
    dependsOn: [...(def.dependsOn ?? [])],
    dependents: dependentsOf(def.key),
    capability: def.capability ?? null,
    public: def.public === true,
  }));
}
