import { composedDerived } from "../../modules/composed.js";
import { permissionGranted } from "../authz/catalog.js";
import { assertUniqueNavKeys, placeNavItems } from "./define.js";
import type {
  NavAccess,
  NavGroupDefinition,
  NavItemDefinition,
  NavItemPlacement,
} from "./types.js";

/**
 * The keyed nav registry. Two hard guards fail at composition, not at request
 * time: no two groups may share a `key`, and no two items may share a `key`
 * anywhere in the tree (a dupe would make an admin's pref/badge ambiguous).
 *
 * Which groups an instance's sidebar has is its units' (M72 T72.2): the kernel
 * owns the overview, people and system, and each module its own section. The
 * sidebar holds the ones the answering app composed, and the kernel keeps no
 * list of them (M76 T76.2, D76.4): a module's group carries its badges' counts,
 * so a list of every group would import every module. Where nothing is
 * composed, a read is refused by name. The order is each group's declared
 * `order`, whatever the composition.
 */

/** Test seam — assert the dup-key guard against arbitrary groups. */
export { assertUniqueNavKeys as assertUniqueNavKeysForTests };

/** Groups sorted by declared order, each with items sorted by their order. */
function sortedGroups(groups: readonly NavGroupDefinition[]): NavGroupDefinition[] {
  assertUniqueNavKeys(groups);
  return [...groups]
    .sort((a, b) => a.order - b.order)
    .map((g) => ({
      ...g,
      items: [...g.items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    }));
}

// The sections as their units declare them, and the items other units place in
// them (#1287). Each is its slot's composed list, the same array on every read
// of one composition, so the sidebar is built once for each pair.
const DECLARED = composedDerived("navGroups", (groups: readonly NavGroupDefinition[]) => groups);
const PLACED = composedDerived("navItems", (placements: readonly NavItemPlacement[]) => placements);
const built = new WeakMap<
  readonly NavGroupDefinition[],
  WeakMap<readonly NavItemPlacement[], NavGroupDefinition[]>
>();

function GROUPS(): NavGroupDefinition[] {
  const declared = DECLARED();
  const placed = PLACED();
  let forDeclared = built.get(declared);
  if (!forDeclared) built.set(declared, (forDeclared = new WeakMap()));
  let groups = forDeclared.get(placed);
  if (!groups) forDeclared.set(placed, (groups = sortedGroups(placeNavItems(declared, placed))));
  return groups;
}

/** Every registered group (ordered). */
export function allNavGroups(): NavGroupDefinition[] {
  return GROUPS();
}

/** Whether the operator may reach an item: every condition it states, and all of them. */
function mayReach(item: NavItemDefinition, access: NavAccess): boolean {
  if (item.capability !== null && !access.capabilities.has(item.capability)) return false;
  if (item.permission !== undefined) {
    const wanted = [item.permission].flat();
    if (!wanted.some((permission) => permissionGranted(access.grants, permission))) return false;
  }
  return item.visibleTo === undefined || item.visibleTo(access);
}

/** Whether the operator may create what an item they reach lists. */
export function mayCreate(item: NavItemDefinition, access: NavAccess): boolean {
  if (item.creatable !== true) return false;
  return (
    item.createPermission === undefined || permissionGranted(access.grants, item.createPermission)
  );
}

/** The set of item keys an operator may reach (fail-closed). */
export function allowedItemKeys(access: NavAccess): Set<string> {
  return new Set(filterNavFor(access).flatMap((group) => group.items.map((item) => item.key)));
}

/**
 * Pure filter (test seam): keep only the items the operator may reach, dropping
 * any group left empty. An item that states no condition shows to every admin.
 */
export function filterNavFor(access: NavAccess): NavGroupDefinition[] {
  const out: NavGroupDefinition[] = [];
  for (const group of GROUPS()) {
    const items = group.items.filter((item) => mayReach(item, access));
    if (items.length > 0) out.push({ ...group, items });
  }
  return out;
}
