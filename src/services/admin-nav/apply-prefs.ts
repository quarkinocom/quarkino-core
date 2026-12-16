import type { NavGroup, NavItem, NavPref } from "./types.js";

/**
 * Applies a per-admin preference layer to the **already capability-filtered**
 * navigation (M21 T21.2). Because it only ever operates on items the admin may
 * reach, it is fail-closed by construction: a pinned/ordered key that names a
 * forbidden or unknown item simply isn't found and is ignored — a pref can
 * never reveal an item the capability filter dropped.
 *
 * Order of operations: hide → reorder within groups → hoist pinned into a
 * leading "Pinned" group (removed from their home group).
 */
export function applyNavPrefs(
  groups: NavGroup[],
  pref: NavPref | null,
  pinnedLabel = "Pinned",
): NavGroup[] {
  if (!pref) return groups;

  const hidden = new Set(pref.hidden);
  let working: NavGroup[] = groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !hidden.has(item.key)) }))
    .filter((group) => group.items.length > 0);

  // Reorder items within a group to match the admin's desired order; any item
  // not named keeps its relative position after the named ones (stable sort).
  working = working.map((group) => {
    const desired = pref.order[group.key];
    if (!desired || desired.length === 0) return group;
    const rank = new Map(desired.map((key, i) => [key, i]));
    const items = [...group.items].sort(
      (a, b) =>
        (rank.get(a.key) ?? Number.POSITIVE_INFINITY) -
        (rank.get(b.key) ?? Number.POSITIVE_INFINITY),
    );
    return { ...group, items };
  });

  // Hoist pinned items (in the admin's pin order) into a leading group, removing
  // them from their home groups. Unknown/forbidden keys drop out here.
  if (pref.pinned.length > 0) {
    const byKey = new Map<string, NavItem>();
    for (const group of working) for (const item of group.items) byKey.set(item.key, item);
    const pinnedItems = pref.pinned
      .map((key) => byKey.get(key))
      .filter((item): item is NavItem => item !== undefined);

    if (pinnedItems.length > 0) {
      const pinnedKeys = new Set(pinnedItems.map((item) => item.key));
      working = working
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => !pinnedKeys.has(item.key)),
        }))
        .filter((group) => group.items.length > 0);
      working = [
        { key: "pinned", label: pinnedLabel, icon: "star", items: pinnedItems },
        ...working,
      ];
    }
  }

  return working;
}
