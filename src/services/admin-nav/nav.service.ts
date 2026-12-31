import type {} from "../../generated/prisma/enums.js";
import { getCachedNavBadge, setCachedNavBadge } from "../../lib/cache/nav-badge-cache.js";
import { getNavPref, upsertNavPref } from "../../repositories/admin/admin-nav-pref.repository.js";
import { BadRequestError } from "../../utils/app-error.js";
import { type CapabilitySet } from "../authz/capabilities.js";
import { grantsSpeakForTheInstance } from "../authz/admin-access.js";
import { getFeatureStates } from "../features/feature-flags.service.js";
import { applyNavPrefs } from "./apply-prefs.js";
import { NAV_BADGE_TTL_SECONDS } from "./badges.js";
import { allNavGroups, allowedItemKeys, filterNavFor, mayCreate } from "./registry.js";
import { resolveMessage, searchWordsAt } from "../../i18n/message-catalog.js";
import { getEnabledLocales } from "../i18n/locale-settings.js";
import type {
  NavBadgeDefinition,
  NavGroup,
  NavItemDefinition,
  HiddenNavItem,
  NavPref,
  NavigationResponse,
  QuickCreateItem,
} from "./types.js";

export interface NavAdmin {
  id: string;
  capabilities: CapabilitySet;
  /** Their permissions, as the route guards read them. */
  grants: readonly string[];
  /** The acting organisation (M33 T33.5b) — badges are counted within it. */
  organizationId: string;
  /** Whether an operation's route refuses them as not speaking for the instance. */
  refuses: (operation: string) => boolean;
}

/** Whether they may create what the item lists: by their rights, and by whose it is. */
const createsHere = (item: NavItemDefinition, admin: NavAdmin): boolean =>
  mayCreate(item, admin) && !(item.creates && admin.refuses(item.creates));

/** Whether every operation that changes what the item shows is the instance's to send. */
function readOnlyHere(item: NavItemDefinition, admin: NavAdmin): boolean {
  const changes = [item.changes ?? item.creates ?? []].flat();
  return changes.length > 0 && changes.every((operation) => admin.refuses(operation));
}

/**
 * Builds the acting admin's sidebar: the capability-filtered tree (T21.1) with
 * its live badges resolved, then the admin's personal preferences applied
 * (T21.2 — hide / reorder / pin). Empty groups are dropped and a `quickCreate`
 * list is derived from the creatable items the admin may use. Badge resolution
 * is parallel + **fail-soft** — a resolver that throws simply omits its badge,
 * never failing the response. Prefs are applied AFTER the capability filter, so
 * a stale pref can never reveal a forbidden item.
 */
export async function buildNavigation(
  admin: NavAdmin,
  opts: { withBadges?: boolean; locale: string },
): Promise<NavigationResponse> {
  const labelOf = (entry: { label: string; labelKey?: string }) =>
    entry.labelKey
      ? resolveMessage(entry.labelKey, opts.locale, { fallback: entry.label })
      : entry.label;
  // What the palette finds an item by and does not show: its name in the instance's other
  // languages, and the words people use for it.
  const locales = [...new Set([opts.locale, ...(await getEnabledLocales())])];
  const keywordsOf = ({ label, labelKey }: { label: string; labelKey?: string }) =>
    labelKey
      ? [
          ...new Set([
            ...locales
              .slice(1)
              .map((other) => resolveMessage(labelKey, other, { fallback: label })),
            ...searchWordsAt(`${labelKey}.search_words`, locales),
          ]),
        ]
      : [];
  const states = await getFeatureStates();
  // Capability filter first, then drop items whose white-label feature is off
  // (a disabled module vanishes from the sidebar as if never installed — M23),
  // and a screen of the instance for an operator acting in one organisation.
  const groups = filterNavFor(admin)
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          (!item.feature || states[item.feature] !== false) &&
          (!item.instanceOnly || grantsSpeakForTheInstance(admin, item.instanceOnly)),
      ),
    }))
    .filter((group) => group.items.length > 0);
  const withBadges = opts.withBadges !== false;

  // Resolve each distinct badge once, only for items that survived the filter.
  // One key is one badge (`assertUniqueNavKeys`), so keying on it loses nothing.
  const badges = new Map<string, NavBadgeDefinition>();
  for (const group of groups) {
    for (const item of group.items) if (item.badge) badges.set(item.badge.key, item.badge);
  }
  const badgeValues = withBadges
    ? await resolveBadges(
        [...badges.values()].filter(
          ({ instanceOnly }) => !instanceOnly || grantsSpeakForTheInstance(admin, instanceOnly),
        ),
        admin.organizationId,
      )
    : new Map<string, number>();

  const outGroups: NavGroup[] = groups.map((group) => ({
    key: group.key,
    label: labelOf(group),
    icon: group.icon,
    items: group.items.map((item) => {
      const badge = item.badge ? badgeValues.get(item.badge.key) : undefined;
      return {
        key: item.key,
        label: labelOf(item),
        icon: item.icon,
        path: item.path,
        creatable: createsHere(item, admin),
        readOnly: readOnlyHere(item, admin),
        keywords: keywordsOf(item),
        ...(badge !== undefined ? { badge } : {}),
      };
    }),
  }));

  const quickCreate: QuickCreateItem[] = groups
    .flatMap((group) => group.items)
    .filter((item) => createsHere(item, admin))
    .map((item) => ({ key: item.key, label: labelOf(item), icon: item.icon, path: item.path }));

  const pref = await getNavPref(admin.id);
  // What the admin hid and may still reach (F-228), read off the filtered tree:
  // an item the capability filter or a disabled feature dropped is not in it.
  const hiddenKeys = new Set(pref?.hidden ?? []);
  const hidden: HiddenNavItem[] = outGroups.flatMap((group) =>
    group.items
      .filter((item) => hiddenKeys.has(item.key))
      .map((item) => ({
        key: item.key,
        label: item.label,
        icon: item.icon,
        path: item.path,
        group: group.key,
      })),
  );
  return {
    groups: applyNavPrefs(outGroups, pref, resolveMessage("nav.group.pinned", opts.locale)),
    quickCreate,
    hidden,
    order: reachableOrder(pref?.order ?? {}, outGroups),
  };
}

/** The saved order, without a group or an item this admin no longer reaches. */
function reachableOrder(
  order: NavPref["order"],
  groups: readonly NavGroup[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const group of groups) {
    const items = new Set(group.items.map((item) => item.key));
    const kept = (order[group.key] ?? []).filter((key) => items.has(key));
    if (kept.length > 0) out[group.key] = kept;
  }
  return out;
}

/**
 * Saves the acting admin's sidebar preferences (T21.2) and returns the freshly
 * recomposed navigation. Every referenced item key must be one the admin may
 * currently reach and every `order` group key must exist — otherwise 400. The
 * fail-closed compose is the second line of defence (a later demotion still
 * can't surface a pinned item), but rejecting here keeps stored prefs honest.
 */
export async function saveNavPreferences(
  admin: NavAdmin,
  body: { pinned?: string[]; hidden?: string[]; order?: Record<string, string[]> },
  locale: string,
): Promise<NavigationResponse> {
  const allowed = allowedItemKeys(admin);
  const groupKeys = new Set(allNavGroups().map((group) => group.key));

  // Only what was sent: a panel that saves a pin says nothing about the order,
  // and writing an empty one there would lose the arrangement.
  const pref: Partial<NavPref> = {
    ...(body.pinned ? { pinned: body.pinned } : {}),
    ...(body.hidden ? { hidden: body.hidden } : {}),
    ...(body.order ? { order: body.order } : {}),
  };

  for (const key of [...(pref.pinned ?? []), ...(pref.hidden ?? [])]) {
    if (!allowed.has(key))
      throw new BadRequestError({ messageKey: "admin.unknown_nav_item", params: { key } });
  }
  for (const [group, keys] of Object.entries(pref.order ?? {})) {
    if (!groupKeys.has(group))
      throw new BadRequestError({ messageKey: "admin.unknown_nav_group", params: { group } });
    for (const key of keys) {
      if (!allowed.has(key))
        throw new BadRequestError({ messageKey: "admin.unknown_nav_item", params: { key } });
    }
  }

  await upsertNavPref(admin.id, pref);
  return buildNavigation(admin, { withBadges: true, locale });
}

/** Resolve badges in parallel, cache-first, fail-soft (a throw omits the badge). */
async function resolveBadges(
  badges: NavBadgeDefinition[],
  organizationId: string,
): Promise<Map<string, number>> {
  const values = new Map<string, number>();
  await Promise.all(
    badges.map(async ({ key, count }) => {
      try {
        const cacheKey = `${organizationId}:${key}`;
        const cached = await getCachedNavBadge(cacheKey);
        if (cached !== null) {
          values.set(key, cached);
          return;
        }
        const value = await count(organizationId);
        values.set(key, value);
        await setCachedNavBadge(cacheKey, value, NAV_BADGE_TTL_SECONDS);
      } catch {
        // fail-soft: omit this badge, never fail the navigation response.
      }
    }),
  );
  return values;
}
