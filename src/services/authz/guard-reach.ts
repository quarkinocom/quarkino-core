import { grantCovers } from "./actions.js";
import { CAPABILITIES, type Capability } from "./capabilities.js";
import type { CapabilityDeclaration } from "./capability-registry.js";
import { expandAlias } from "./legacy-aliases.js";

/**
 * Every guard a route declares, held to the capabilities this instance has
 * (M72 T72.5 AC3).
 *
 * The catalog check (`assertDeclaredPermissions`) asks whether a permission
 * EXISTS. This asks whether anybody here could ever HOLD it: a permission no
 * composed capability expands to, or a capability no enabled unit declares, is
 * a gate nobody passes, and it looks exactly like a gate that works until
 * somebody needs through it. With modules, the answer depends on which are
 * enabled — a route of one unit guarded on a capability only a disabled unit
 * declares — so it is answered per composition, at boot, naming the route.
 */

export interface DeclaredPermission {
  endpoint: string;
  permission: string;
}

export interface DeclaredCapability {
  endpoint: string;
  capability: string;
}

const CORE: ReadonlySet<string> = new Set(CAPABILITIES);
const expansions = new Map<Capability, readonly string[]>();
const expansionOf = (capability: Capability): readonly string[] => {
  let grants = expansions.get(capability);
  if (!grants) {
    grants = expandAlias(capability);
    expansions.set(capability, grants);
  }
  return grants;
};

/** What each guard names that no capability composed here grants, one line per guard. */
export function unreachableGuards(
  permissions: readonly DeclaredPermission[],
  capabilities: readonly DeclaredCapability[],
  composed: readonly CapabilityDeclaration[],
): string[] {
  const keys = new Set<string>(composed.map((declaration) => declaration.key));
  // A module's own capability grants nothing but itself: a route guards on it
  // with `requireCapability`. Only the core's expand to permissions.
  const grants = [
    ...new Set(
      composed
        .map((declaration) => declaration.key)
        .filter((key): key is Capability => CORE.has(key))
        .flatMap((key) => expansionOf(key)),
    ),
  ];
  const reachable = new Map<string, boolean>();
  const reaches = (permission: string) => {
    let answer = reachable.get(permission);
    if (answer === undefined) {
      answer = grants.some((grant) => grantCovers(grant, permission));
      reachable.set(permission, answer);
    }
    return answer;
  };
  return [
    ...permissions
      .filter(({ permission }) => !reaches(permission))
      .map(({ endpoint, permission }) => `  ${endpoint} requires the permission "${permission}"`),
    ...capabilities
      .filter(({ capability }) => !keys.has(capability))
      .map(({ endpoint, capability }) => `  ${endpoint} requires the capability "${capability}"`),
  ];
}

export function assertGuardsReachable(
  permissions: readonly DeclaredPermission[],
  capabilities: readonly DeclaredCapability[],
  composed: readonly CapabilityDeclaration[],
): void {
  const problems = unreachableGuards(permissions, capabilities, composed);
  if (problems.length === 0) return;
  throw new Error(
    "These guards name what no capability this instance has grants, so nobody could ever " +
      `pass them:\n${problems.join("\n")}\n` +
      "Declare the capability in the manifest of a unit this instance runs, or fix the spelling.",
  );
}
