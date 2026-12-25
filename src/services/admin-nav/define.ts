import { CAPABILITIES } from "../authz/capabilities.js";
import { isDeclaredPermission } from "../authz/catalog.js";
import type {
  NavBadgeDefinition,
  NavGroupDefinition,
  NavItemDefinition,
  NavItemPlacement,
} from "./types.js";

/** Group keys are a single snake_case token; item and badge keys are dotted `group.name`. */
const CORE_CAPABILITIES: ReadonlySet<string> = new Set(CAPABILITIES);
/** `<resource>:<verb>`, as `defineCapability` holds a module's own to. */
const CAPABILITY_KEY = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;

/**
 * Every item of a composed sidebar is guarded by a capability that exists
 * there: the core's, or one a composed unit declares. An item guarded by
 * anything else is a screen nobody could be granted, shown to nobody, and it
 * would look exactly like a role that lacks the grant.
 */
export function assertNavCapabilities(
  groups: readonly NavGroupDefinition[],
  declared: ReadonlySet<string>,
): void {
  for (const group of groups) {
    for (const item of group.items) {
      if (
        item.capability !== null &&
        !CORE_CAPABILITIES.has(item.capability) &&
        !declared.has(item.capability)
      ) {
        throw new Error(
          `Nav item "${item.key}" is guarded by "${item.capability}", a capability no unit ` +
            "composed here declares. Contribute it (`capabilities` in the module's definition), " +
            "or depend on the module that does.",
        );
      }
    }
  }
}

const GROUP_KEY = /^[a-z][a-z0-9_]*$/;
const OPERATION = /^(POST|PUT|PATCH|DELETE) \/admin\/[^ :]*[^ :/]$/;
const ITEM_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/**
 * Validates and freezes a single navigation group (with its items). Throwing
 * here means a developer mistake surfaces at module load (fail fast), never at
 * request time on an admin's sidebar — the same contract the widget registry
 * enforces.
 */
export function defineNavGroup(group: NavGroupDefinition): NavGroupDefinition {
  if (!GROUP_KEY.test(group.key)) {
    throw new Error(`Nav group key must be snake_case: "${group.key}"`);
  }
  if (!group.label.trim()) throw new Error(`Nav group "${group.key}" needs a label.`);
  if (!group.icon.trim()) throw new Error(`Nav group "${group.key}" needs an icon.`);
  if (group.labelKey !== undefined && !ITEM_KEY.test(group.labelKey)) {
    throw new Error(`Nav group "${group.key}" label key must be dotted: "${group.labelKey}"`);
  }
  if (group.items.length === 0) throw new Error(`Nav group "${group.key}" must declare an item.`);

  for (const item of group.items) assertNavItem(item);
  return Object.freeze(group);
}

/** Every permission an item names, its own and the one for creating. */
function permissionsOf(item: NavItemDefinition): string[] {
  return [item.permission ?? [], item.createPermission ?? []].flat();
}

/** One item's shape, wherever it is declared: in its group, or placed in another's. */
function assertNavItem(item: NavItemDefinition): void {
  if (!ITEM_KEY.test(item.key)) {
    throw new Error(`Nav item key must be dotted snake_case: "${item.key}"`);
  }
  if (!item.label.trim()) throw new Error(`Nav item "${item.key}" needs a label.`);
  if (!item.icon.trim()) throw new Error(`Nav item "${item.key}" needs an icon.`);
  if (!item.path.startsWith("/")) {
    throw new Error(`Nav item "${item.key}" path must start with "/": "${item.path}"`);
  }
  // The core's capabilities are known here. A module's is known only where
  // the units are composed, so what is held here is its shape, and
  // `assertNavCapabilities` holds the rest.
  if (
    item.capability !== null &&
    !CORE_CAPABILITIES.has(item.capability) &&
    !CAPABILITY_KEY.test(item.capability)
  ) {
    throw new Error(
      `Nav item "${item.key}" references an unknown capability: "${item.capability}"`,
    );
  }
  for (const permission of permissionsOf(item)) {
    if (!isDeclaredPermission(permission)) {
      throw new Error(`Nav item "${item.key}" names an unknown permission: "${permission}"`);
    }
  }
  for (const operation of [item.creates ?? [], item.changes ?? []].flat()) {
    if (!OPERATION.test(operation)) {
      throw new Error(
        `Nav item "${item.key}" names "${operation}", which is not an operation: write it as ` +
          '"POST /admin/roles", or "PATCH /admin/roles/{id}".',
      );
    }
  }
  if (item.visibleTo !== undefined && typeof item.visibleTo !== "function") {
    throw new Error(`Nav item "${item.key}": \`visibleTo\` is a function.`);
  }
  if (item.labelKey !== undefined && !ITEM_KEY.test(item.labelKey)) {
    throw new Error(`Nav item "${item.key}" label key must be dotted: "${item.labelKey}"`);
  }
  if (item.badge !== undefined) assertNavBadge(`Nav item "${item.key}"`, item.badge);
}

/**
 * Validates and freezes an item placed in a section its unit does not own
 * (#1287). The section is looked up when the units are composed
 * (`placeNavItems`), since which sections exist is the composition's.
 */
export function defineNavItem(placement: NavItemPlacement): NavItemPlacement {
  const name = `Nav item "${String(placement?.item?.key)}"`;
  if (typeof placement?.group !== "string" || !GROUP_KEY.test(placement.group)) {
    throw new Error(`${name} names no section: \`group\` is a nav group's key.`);
  }
  if (placement.fallback !== undefined) {
    if (!GROUP_KEY.test(placement.fallback)) {
      throw new Error(`${name}: \`fallback\` is a nav group's key.`);
    }
    if (placement.fallback === placement.group) {
      throw new Error(`${name} falls back to the section it names.`);
    }
  }
  assertNavItem(placement.item);
  return Object.freeze({ ...placement });
}

/**
 * The sections with every placed item in the one it names, or in its fallback
 * where that one is not here (#1287). Refuses an item neither of whose
 * sections is composed: it would be a screen with no link to it, which is the
 * state the placement exists to end.
 */
export function placeNavItems(
  groups: readonly NavGroupDefinition[],
  placements: readonly NavItemPlacement[],
): NavGroupDefinition[] {
  if (placements.length === 0) return [...groups];
  const added = new Map<string, NavItemDefinition[]>();
  const here = new Set(groups.map((group) => group.key));
  for (const placement of placements) {
    const target = here.has(placement.group)
      ? placement.group
      : placement.fallback !== undefined && here.has(placement.fallback)
        ? placement.fallback
        : undefined;
    if (target === undefined) {
      throw new Error(
        `Nav item "${placement.item.key}" is placed in "${placement.group}"` +
          (placement.fallback !== undefined ? `, or "${placement.fallback}"` : "") +
          ", and no unit composed here contributes that section. Depend on the module that " +
          "does, or name a fallback section that is always here.",
      );
    }
    added.set(target, [...(added.get(target) ?? []), placement.item]);
  }
  return groups.map((group) => {
    const items = added.get(group.key);
    return items === undefined ? group : { ...group, items: [...group.items, ...items] };
  });
}

/**
 * A badge's key and count (M76 T76.2). The badge brings its own count, so what
 * is checked is its shape: a key the cache can hold, and something to call.
 */
function assertNavBadge(where: string, badge: NavBadgeDefinition): void {
  if (!ITEM_KEY.test(badge.key)) {
    throw new Error(`${where} badge key must be dotted snake_case: "${badge.key}"`);
  }
  if (typeof badge.count !== "function") {
    throw new Error(`${where} badge "${badge.key}" needs a count.`);
  }
}

/**
 * Validates and freezes a badge, for the unit whose item shows it (M76 T76.2).
 * Declared beside its group, so the count lives with the data it counts.
 */
export function defineNavBadge(badge: NavBadgeDefinition): NavBadgeDefinition {
  assertNavBadge("Nav", badge);
  return Object.freeze(badge);
}

/**
 * No two groups may share a key, and no two items may share one anywhere in the
 * tree: a duplicate would make an admin's preference or badge ambiguous. A rule
 * over the whole sidebar, so the composition runs it over every unit's groups
 * together (M72 T72.2).
 *
 * Two items may show one badge, but a badge key is one count: the sidebar
 * resolves and caches each key once, so two different badges under one key
 * would show whichever was asked first on both items (M76 T76.2).
 */
export function assertUniqueNavKeys(groups: readonly NavGroupDefinition[]): void {
  const groupKeys = new Set<string>();
  const itemKeys = new Set<string>();
  const badges = new Map<string, { badge: NavBadgeDefinition; item: string }>();
  for (const group of groups) {
    if (groupKeys.has(group.key)) {
      throw new Error(`Duplicate nav group key registered: "${group.key}"`);
    }
    groupKeys.add(group.key);
    for (const item of group.items) {
      if (itemKeys.has(item.key)) {
        throw new Error(`Duplicate nav item key registered: "${item.key}"`);
      }
      itemKeys.add(item.key);
      if (!item.badge) continue;
      const first = badges.get(item.badge.key);
      if (first && first.badge !== item.badge) {
        throw new Error(
          `Nav badge "${item.badge.key}" is two badges: "${first.item}" and "${item.key}" count ` +
            "it differently. Share one badge, or give one of them its own key.",
        );
      }
      badges.set(item.badge.key, { badge: item.badge, item: item.key });
    }
  }
}
