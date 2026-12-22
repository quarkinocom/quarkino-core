import { expandAlias } from "./legacy-aliases.js";
import { permissionGranted } from "./catalog.js";
import { parseScopedCapability, resolveScopedCapabilities } from "./capability-resolver.js";
import { withScope } from "./actions.js";
import { CAPABILITIES, isCoreCapability, type AnyCapability } from "./capabilities.js";

/**
 * A user's permissions, during the migration (M33 T33.2b).
 *
 * Roles still grant the twenty coarse capabilities. A route that declares
 * `orders.process` has to be answerable today, so the capability set is
 * expanded through the alias table into permission strings. When T33.2c
 * finishes and roles grant permissions directly, this becomes the union of the
 * two and then just the rows — the alias table is the only thing that goes.
 *
 * Since #989 a grant also carries a SCOPE, and {@link scopedPermissionsFor} is
 * the expansion that keeps it. The function below is the unscoped form and
 * stays for the callers that are asking a different question — which
 * capability covers this permission, for a catalogue or a suggestion — where
 * how far a grant reaches is not part of the answer.
 *
 * Expansion happens per request over an already-cached capability set, so it
 * costs no query. It is deliberately NOT cached itself: a second cache with its
 * own invalidation is a second thing to get wrong, and the expensive half
 * (reading the roles) is already cached.
 */

export function permissionsForCapabilities(capabilities: Iterable<AnyCapability>): string[] {
  const out = new Set<string>();
  for (const capability of capabilities) {
    // A module's own capability expands to nothing (M72 T72.5): it is checked
    // by name, with `requireCapability`, and has no alias to expand through.
    if (!isCoreCapability(capability)) continue;
    for (const p of expandAlias(capability)) out.add(p);
  }
  return [...out];
}

/**
 * The same expansion, carrying each capability's SCOPE onto every permission it
 * produces (#989).
 *
 * This is the writer the scope suffixes never had. `expandAlias` emits bare
 * `resource.action` strings and always will \u2014 an alias is a statement about
 * which permissions a capability covers, not about how far they reach \u2014 so the
 * suffix is attached here, at the one place the two facts meet.
 *
 * A capability granted unscoped expands exactly as it did before, which is why
 * a database with no scoped rows in it produces byte-identical grants.
 *
 * 🔴 The scope rides on EVERY permission the capability expands to, and it has
 * to. `users:manage` covers eight permissions; granting it `:own` and having
 * the suffix land on one of them would be a narrowing an operator did not ask
 * for and could not see. The capability is the unit an operator grants, so it
 * is the unit a scope attaches to \u2014 finer than that needs the permission-level
 * grant layer, and that is a different feature, not a smaller version of this.
 */
export function scopedPermissionsFor(scopedCapabilities: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const raw of scopedCapabilities) {
    const { capability, scope } = parseScopedCapability(raw);
    if (!isCoreCapability(capability)) continue;
    for (const p of expandAlias(capability)) {
      out.add(withScope(p, scope));
    }
  }
  return [...out];
}

export async function resolvePermissions(userId: string): Promise<string[]> {
  return scopedPermissionsFor(await resolveScopedCapabilities(userId));
}

/** Whether this user holds a permission. The question a route asks. */
export async function userHasPermission(userId: string, wanted: string): Promise<boolean> {
  return permissionGranted(await resolvePermissions(userId), wanted);
}

/**
 * Does a capability set hold ANY capability that delivers this permission?
 *
 * The admin panel's search and bulk actions were gated by one coarse capability
 * while the single-record routes ask for a permission (F-408): a writer who
 * may delete one file at a time, or a reader who may list them, was refused
 * there. Asking for the route's own permission answers both with the same
 * fact the route reads.
 */
export function capabilitiesHoldPermission(
  capabilities: Iterable<AnyCapability>,
  permission: string,
): boolean {
  const held = new Set(capabilities);
  return CAPABILITIES.some((c) => held.has(c) && expandAlias(c).includes(permission));
}
