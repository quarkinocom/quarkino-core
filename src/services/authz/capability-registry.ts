import { composedMap, currentComposition } from "../../modules/composed.js";
import {
  CAPABILITIES,
  DEVELOPER_CAPABILITIES,
  type AnyCapability,
  type Capability,
} from "./capabilities.js";
import { SYSTEM_ROLE_KEYS, SYSTEM_ROLES, type SystemRoleKey } from "./system-roles.js";

/**
 * The capabilities an instance has: the kernel's, and each enabled module's
 * (M72 T72.5).
 *
 * A unit declares the capabilities its guards check, and which system roles
 * hold each by default. The system roles' grants are reference data (M71), so
 * a capability a module brings reaches those roles on the next sync, with no
 * migration. The core's own capabilities keep their literal union
 * (`Capability`) for compile-time checking; their owners are the manifests.
 *
 * Three questions, three answers:
 *
 * - **composed here** — what this instance has: what a role may be granted,
 *   what the role editor lists, and what a guard may name.
 * - **known** — what a stored grant may resolve to: the core's, whether or not
 *   its module runs here, and any composed here. Not composition-dependent for
 *   the core's, because a user's resolved set is cached across processes.
 * - **kept** — the core's that are not composed here: a disabled module's.
 *   Stored grants of one stay in the database and out of sight.
 */

export interface CapabilityDeclaration {
  readonly key: AnyCapability;
  /**
   * The system roles that hold it on every install and upgrade. Empty for a
   * capability registered and held by nobody (#560). The developer role, the
   * install tier, holds whatever any system role holds.
   */
  readonly grantedTo: readonly SystemRoleKey[];
}

const KEY = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;
const ROLE_KEYS: ReadonlySet<string> = new Set(SYSTEM_ROLE_KEYS);
const DEVELOPER_ONLY: ReadonlySet<string> = new Set(DEVELOPER_CAPABILITIES);

/** Hold a declaration to the vocabulary's rules. Registers nothing. */
export function defineCapability(declaration: {
  key: string;
  grantedTo: readonly SystemRoleKey[];
}): CapabilityDeclaration {
  const name = `Capability "${String(declaration.key)}"`;
  if (typeof declaration.key !== "string" || !KEY.test(declaration.key)) {
    throw new Error(`${name}: expected <resource>:<verb>, each lower snake_case.`);
  }
  const unknown = declaration.grantedTo.filter((role) => !ROLE_KEYS.has(role));
  if (unknown.length > 0) {
    throw new Error(
      `${name} is granted to ${unknown.map((r) => `"${r}"`).join(", ")}, which is not a system ` +
        `role (${SYSTEM_ROLE_KEYS.join(", ")}). A custom role is the instance's, and gets it from ` +
        "an operator.",
    );
  }
  if (new Set(declaration.grantedTo).size !== declaration.grantedTo.length) {
    throw new Error(`${name} names a role in grantedTo twice.`);
  }
  if (declaration.grantedTo.length > 0 && !declaration.grantedTo.includes("developer")) {
    throw new Error(
      `${name} is granted to ${declaration.grantedTo.join(", ")} and not to "developer". The ` +
        "install tier holds everything a system role holds: nobody may be given what the " +
        "developer cannot hand out.",
    );
  }
  if (
    DEVELOPER_ONLY.has(declaration.key) &&
    declaration.grantedTo.some((role) => role !== "developer")
  ) {
    throw new Error(`${name} is developer-only, and may be granted to the developer alone.`);
  }
  return Object.freeze({
    key: declaration.key as AnyCapability,
    grantedTo: Object.freeze([...declaration.grantedTo]),
  });
}

/**
 * Every capability of the core, each granted to the system roles whose specs
 * name it: `system-roles.ts` states who holds what, and the declarations are
 * read from it rather than stated twice.
 */
const FIRST_PARTY: ReadonlyMap<Capability, CapabilityDeclaration> = new Map(
  CAPABILITIES.map((key) => [
    key,
    defineCapability({
      key,
      grantedTo: SYSTEM_ROLES.filter((role) => role.capabilities.includes(key)).map(
        (role) => role.key,
      ),
    }),
  ]),
);

/** The core's declarations for these keys, for the manifest that owns them. */
export function capabilitiesNamed(keys: readonly Capability[]): CapabilityDeclaration[] {
  return keys.map((key) => FIRST_PARTY.get(key)!);
}

function buildRegistry(
  declarations: readonly CapabilityDeclaration[],
): ReadonlyMap<string, CapabilityDeclaration> {
  const map = new Map<string, CapabilityDeclaration>();
  for (const declaration of declarations) {
    if (map.has(declaration.key)) {
      throw new Error(`Capability "${declaration.key}" is declared twice.`);
    }
    map.set(declaration.key, declaration);
  }
  return map;
}

const REGISTRY = composedMap("capabilities", [...FIRST_PARTY.values()], buildRegistry);

/** What this instance has, in the core's order and then any module's. */
export function composedCapabilities(): readonly CapabilityDeclaration[] {
  return REGISTRY.values();
}

/**
 * Every capability any registered unit declares, its unit enabled here or not:
 * the vocabulary a role body is validated against (F-233). Whether this
 * instance HAS one is the service's question, and its refusal names it.
 */
export function declaredCapabilities(): readonly CapabilityDeclaration[] {
  return REGISTRY.definedValues();
}

/** Whether this instance has the capability: its owner is enabled here. */
export function isComposedCapability(key: string): boolean {
  return REGISTRY.has(key);
}

const CORE: ReadonlySet<string> = new Set(CAPABILITIES);

/**
 * Whether a stored grant of this may resolve to anything: the core's, enabled
 * here or not, or one composed here. Everything else is nothing — a removed
 * capability, a typo written straight to the database.
 */
export function isKnownCapability(key: string): key is AnyCapability {
  return CORE.has(key) || REGISTRY.has(key);
}

/**
 * The core's capability, not composed here: its module is not enabled. A
 * stored grant of one is kept and not shown (M72 T72.3's rule), so the role
 * editor neither lists it nor drops it.
 */
export function isKeptCapability(key: string): boolean {
  return CORE.has(key) && !REGISTRY.has(key);
}

/** What the capabilities composed here grant this system role. */
export function capabilityGrantsFor(role: SystemRoleKey): string[] {
  return REGISTRY.values()
    .filter((declaration) => declaration.grantedTo.includes(role))
    .map((declaration) => declaration.key);
}

/** The unit that contributed each capability composed here, where anything was composed. */
export function capabilityOwners(): ReadonlyMap<string, string> {
  const owned = currentComposition()?.slot<CapabilityDeclaration>("capabilities").owned;
  return new Map((owned ?? []).map(({ entry, owner }) => [entry.key, owner]));
}

/**
 * Add a capability as a project module would declare it, for a test.
 *
 * Call it BEFORE `buildApp`: the role schemas read the composed list when the
 * routes are registered (F-233).
 */
export function addTestCapability(declaration: CapabilityDeclaration): void {
  REGISTRY.addForTests([declaration], (entry) => entry.key);
}

export function removeTestCapability(key: string): void {
  REGISTRY.removeForTests([key]);
}
