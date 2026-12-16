import {
  bustManyUserCapabilities,
  bustUserCapabilities,
  getCachedCapabilities,
  setCachedCapabilities,
} from "../../lib/cache/capability-cache.js";
import { loadUserGrants, userIdsWithRole } from "../../repositories/authz/role.repository.js";
import type { AnyCapability } from "./capabilities.js";
import { isKnownCapability } from "./capability-registry.js";
import { soonestExpiry } from "./grant-expiry.js";
import { widestScope, type GrantScope } from "./actions.js";

/**
 * "What may this user do", answered from rows (M33 T33.1b).
 *
 * The effective set is the **union** of the grants of every role the user holds,
 * because a user may hold several. Nothing is inferred from a role's name or
 * rank: `instance:manage` reaches a user only through a role that explicitly
 * grants it, so a second role can never launder a developer-tier capability
 * into someone's set.
 *
 ## Deny by default
 *
 * A grant row holding a string that is no longer in the vocabulary — a
 * capability removed from the code, a typo written straight to the database —
 * resolves to nothing. An unrecognised permission is never a permission.
 *
 * The vocabulary is `isKnownCapability` (M72 T72.5): the core's capabilities,
 * whether or not their module runs here, and any a module composed here
 * declares. The core's answer does not depend on the composition, because the
 * set resolved from it is cached per user across processes.
 */

/**
 * A capability, with the scope the role attached to it (#989).
 *
 * Serialised as `capability@scope` for the cache, because the cache holds a
 * `string[]` and a shape change there is a rolling-deploy hazard — see the
 * KEY_PREFIX bump in `capability-cache.ts`. `@` and not `:` because a
 * capability already contains a colon (`users:manage`) and `parseGrant` splits
 * on the LAST one: a `:` here would make `users:manage:own` parse as the
 * capability `users:manage` with suffix `own` in one reader and as something
 * else in another, which is exactly the class of bug this issue is about.
 */
export type ScopedCapability = AnyCapability | `${AnyCapability}@${GrantScope}`;

const SCOPES: ReadonlySet<string> = new Set<string>(["own", "all_orgs"]);

/** Split the stored form. An unrecognised scope resolves to unscoped, never to a grant. */
export function parseScopedCapability(raw: string): {
  capability: string;
  scope: GrantScope | null;
} {
  const at = raw.lastIndexOf("@");
  if (at === -1) return { capability: raw, scope: null };
  const suffix = raw.slice(at + 1);
  if (!SCOPES.has(suffix)) return { capability: raw, scope: null };
  return { capability: raw.slice(0, at), scope: suffix as GrantScope };
}

const serialise = (capability: string, scope: GrantScope | null): string =>
  scope ? `${capability}@${scope}` : capability;

/**
 * Resolve from the database, ignoring any cached answer.
 *
 * Returns the soonest end date among the grants that produced the set, because
 * that is what bounds the cache entry (#150). Without it an expired grant
 * survives in a warm key for up to the standard TTL — the failure T33.1b built
 * `effectiveTtlSeconds` for, a milestone before anything could set a date.
 */
export async function resolveCapabilitiesUncached(
  userId: string,
  options: { includeExpired?: boolean; now?: Date } = {},
): Promise<AnyCapability[]> {
  return (await resolveGrants(userId, options)).capabilities;
}

export interface ResolvedGrants {
  capabilities: AnyCapability[];
  /**
   * The same set, each carrying the scope its role attached (#989). Ordered
   * with `capabilities`; a capability granted unscoped appears bare.
   */
  scoped: string[];
  /** The soonest end date among the grants read, or null when none of them ends. */
  expiresAt: Date | null;
}

export async function resolveGrants(
  userId: string,
  options: { includeExpired?: boolean; now?: Date } = {},
): Promise<ResolvedGrants> {
  const row = await loadUserGrants(userId, options);
  if (!row) return { capabilities: [], scoped: [], expiresAt: null };

  // Keyed by CAPABILITY, so two roles granting the same one resolve to a single
  // answer rather than to two grants the reader would have to reconcile. The
  // value is the widest of the two scopes \u2014 see `widestScope` for why the
  // union may not quietly intersect.
  const scopes = new Map<AnyCapability, GrantScope | null>();
  for (const assignment of row.roleAssignments) {
    for (const grant of assignment.role.capabilities) {
      if (!isKnownCapability(grant.capability)) continue;
      const capability = grant.capability;
      // The column is CHECK-constrained, so anything else came from a hand-edit
      // or a future value this build does not know. Unscoped is the reading
      // that grants no widening.
      const scope = grant.scope === "own" || grant.scope === "all_orgs" ? grant.scope : null;
      scopes.set(
        capability,
        scopes.has(capability) ? widestScope(scopes.get(capability), scope) : scope,
      );
    }
  }
  return {
    capabilities: [...scopes.keys()],
    scoped: [...scopes].map(([capability, scope]) => serialise(capability, scope)),
    expiresAt: soonestExpiry(row.roleAssignments.map((a) => a.expiresAt)),
  };
}

/**
 * The user's effective capability set WITH scopes, cached per user (#989).
 *
 * The cache stores this scoped form, and `resolveCapabilities` strips it, so
 * one round trip answers both questions. The alternative \u2014 a second cache
 * keyed the same way \u2014 is a second thing to invalidate, and the whole reason
 * this cache busts explicitly is that a stale positive here is a hole.
 */
export async function resolveScopedCapabilities(userId: string): Promise<string[]> {
  const cached = await getCachedCapabilities(userId);
  if (cached) return cached.filter((c) => isKnownCapability(parseScopedCapability(c).capability));

  const resolved = await resolveGrants(userId);
  // The entry expires with the earliest grant in it, never after.
  await setCachedCapabilities(userId, resolved.scoped, { expiresAt: resolved.expiresAt });
  return resolved.scoped;
}

/** The user's effective capability set, cached per user. Scopes stripped. */
export async function resolveCapabilities(userId: string): Promise<AnyCapability[]> {
  const scoped = await resolveScopedCapabilities(userId);
  return scoped
    .map((raw) => parseScopedCapability(raw).capability)
    .filter((c): c is AnyCapability => isKnownCapability(c));
}

/** Whether this user holds a capability. The hot path of every admin request. */
export async function userHasCapability(
  userId: string,
  capability: AnyCapability,
): Promise<boolean> {
  return (await resolveCapabilities(userId)).includes(capability);
}

/**
 * Invalidation. These are the mechanism, not the TTL — call one on every write
 * that could change an answer:
 *
 * | Write                          | Call                                    |
 * | ------------------------------ | --------------------------------------- |
 * | a user assigned or unassigned  | `invalidateUser(userId)`                |
 * | a grant added or removed       | `invalidateRole(roleId)`                |
 * | a role edited                  | `invalidateRole(roleId)`                |
 * | a role about to be deleted     | `invalidateRole(roleId)` **before** it  |
 *
 * A role delete must be busted BEFORE the row goes, because afterwards there is
 * no assignment left to tell us whose answer changed.
 */
export async function invalidateUser(userId: string): Promise<void> {
  await bustUserCapabilities(userId);
}

export async function invalidateRole(roleId: string): Promise<void> {
  await bustManyUserCapabilities(await userIdsWithRole(roleId));
}
