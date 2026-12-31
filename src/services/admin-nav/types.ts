import type { AnyCapability } from "../authz/capabilities.js";

/**
 * The admin navigation contract (M21 T21.1). The sidebar is **derived from RBAC**
 * — each item declares the capability that guards its route, so the menu can
 * never drift from what an admin may actually reach. The tree is code-owned: each
 * unit contributes its own groups (`contributes.navGroups`, M72 T72.2), the
 * kernel's in `nav-items.ts` and a module's in its `<module>.nav.ts`, mirroring
 * the M19 dashboard-widget and M10 notification-event registries.
 *
 * `GET /admin/navigation` returns this filtered to the acting admin's
 * capabilities, with the declared live badges resolved server-side (fail-soft).
 */

/**
 * A live count on a nav item (M21 T21.1): resolved server-side, only for an
 * item that survived the capability filter, cached briefly, and fail-soft.
 *
 * The count travels with the item (M76 T76.2), so the unit that owns the data
 * counts it and the sidebar only shows the number: there is no list of badges
 * the kernel knows, and a module outside the core badges its own item. A view's
 * owner sets its own badge in VS Code (`TreeView.badge`), and a WordPress
 * plugin puts its own count in its menu title.
 */
export interface NavBadgeDefinition {
  /**
   * Stable dotted snake_case key, e.g. "cases.open". The cache keys on it per
   * organisation, so one key is one count wherever it is shown.
   */
  key: string;
  /**
   * The page's permission, for a count of rows that carry no organisation: the
   * badge is left out for whoever does not speak for the instance under it.
   */
  instanceOnly?: string;
  /** The count within the acting organisation. */
  count: (organizationId: string) => Promise<number>;
}

/** What the acting operator holds, in both vocabularies, in the acting organisation. */
export interface NavAccess {
  capabilities: ReadonlySet<string>;
  /** Permissions, with their scope suffixes: what the route guards compare. */
  grants: readonly string[];
  /** The organisation they are acting in. */
  organizationId: string;
}

/** A code-owned navigation item — one sidebar link. */
export interface NavItemDefinition {
  /** Stable dotted snake_case key `group.name`, e.g. "commerce.orders". */
  key: string;
  /** Default label: what is shown where `labelKey` is absent or has no message. */
  label: string;
  /** The message key of the label, in the unit's own namespace. */
  labelKey?: string;
  /** An icon token the frontend maps to a glyph. */
  icon: string;
  /** The panel SPA route this item links to (must start with "/"). */
  path: string;
  /**
   * Required capability; `null` = any authenticated admin may see it. The
   * core's, or one a module declares (`defineCapability`): the composition
   * refuses an item guarded by a capability no composed unit brings.
   */
  capability: AnyCapability | null;
  /**
   * The permission the screen's first read asks for, or several of which one is
   * enough. The sidebar then shows the item to exactly the operators that read
   * serves, whichever capability they hold it through.
   */
  permission?: string | readonly string[];
  /**
   * For a screen over a registry, where each thing has a permission of its own
   * (a report, an exporter): whether any of them is this operator's.
   */
  visibleTo?: (access: NavAccess) => boolean;
  /**
   * The permission of a screen that is all the instance's: the item is left out
   * for whoever does not speak for the instance under it, since every read of
   * the screen refuses them.
   */
  instanceOnly?: string;
  /** Optional live-count badge (only resolved for a surviving item). */
  badge?: NavBadgeDefinition;
  /** Optional white-label feature key (M23) — the item hides when the feature is disabled. */
  feature?: string;
  /** True when this resource can be created (feeds the "+ New" quick-create menu). */
  creatable?: boolean;
  /** The permission creating one asks for; without it, an item that shows is creatable. */
  createPermission?: string;
  /**
   * The operation that creates one, `POST /admin/roles`. Where its route
   * refuses whoever acts in one organisation, the item is not creatable there:
   * the route's own guard is asked (`adminOperations.refuses`).
   */
  creates?: string;
  /**
   * The operations that change what the screen shows, where creating is not the
   * whole of it (`creates` stands for them otherwise). When the routes of all
   * of them refuse whoever acts in one organisation, the item is `readOnly`
   * there. A screen one organisation can change a part of names that part too.
   */
  changes?: string | readonly string[];
  /** Ordering within the group (ascending; ties break on declaration order). */
  order?: number;
}

/** A code-owned navigation group — one sidebar section. */
export interface NavGroupDefinition {
  key: string;
  label: string;
  labelKey?: string;
  icon: string;
  order: number;
  items: NavItemDefinition[];
}

/**
 * An item a unit places in a section it does not own (`contributes.navItems`,
 * #1287): a module's screen under People, where an operator looks for it,
 * instead of in a section opened for one item.
 *
 * `group` is the section's key. Where the section is another unit's and may
 * not be composed, `fallback` names one that is: the item is placed there
 * instead. Without a fallback, an item whose section is not composed stops the
 * boot, so a module that places an item in a module's section depends on it.
 */
export interface NavItemPlacement {
  group: string;
  fallback?: string;
  item: NavItemDefinition;
}

/** ---- Response DTOs (capability-filtered, badges resolved) ---- */

export interface NavItem {
  key: string;
  label: string;
  icon: string;
  path: string;
  creatable: boolean;
  /** Shared by every organisation, and changed from the instance's own: shown here, and no more. */
  readOnly: boolean;
  /** What a search box finds it by and does not show. */
  keywords: string[];
  /** Present only when the item declares a badge and it resolved to a number. */
  badge?: number;
}

export interface NavGroup {
  key: string;
  label: string;
  icon: string;
  items: NavItem[];
}

export interface QuickCreateItem {
  key: string;
  label: string;
  icon: string;
  path: string;
}

/** An item the admin hid and may still reach: what a panel offers to show again (F-228). */
export interface HiddenNavItem {
  key: string;
  label: string;
  icon: string;
  path: string;
  /** The key of the group the item belongs to, for placing it back. */
  group: string;
}

export interface NavigationResponse {
  groups: NavGroup[];
  quickCreate: QuickCreateItem[];
  /**
   * What the admin hid and may still reach. Absent from `groups` by their own
   * choice, listed here so the way back exists; never an item the capability
   * filter dropped (F-228).
   */
  hidden: HiddenNavItem[];
  /** The order they saved, by group, naming only what they may still reach. */
  order: Record<string, string[]>;
}

/**
 * A per-admin personalization layer (M21 T21.2). All keys are nav **item** keys
 * (the `order` map keys are **group** keys). Applied after the capability
 * filter, so it can only hide / reorder / hoist — never reveal a forbidden item.
 */
export interface NavPref {
  /** Item keys hoisted into a leading "Pinned" group (in this order). */
  pinned: string[];
  /** Item keys the admin has hidden. */
  hidden: string[];
  /** Per-group desired item order (`{ [groupKey]: itemKey[] }`). */
  order: Record<string, string[]>;
}
