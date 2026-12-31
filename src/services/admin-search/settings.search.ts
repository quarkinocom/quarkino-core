import { settingNames } from "../settings/setting-names.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";
import { bestMatches } from "./words.js";

/**
 * The settings, by name, by what an operator would call them, or by their key, in
 * every language of the instance: "logo" and «لوگو» lead to one field.
 *
 * 🔒 A name and never a value, so a secret is found and not shown; and only the
 * groups the settings screen would list to this operator.
 */
export const settingsSearchProvider = defineAdminSearchProvider({
  key: "settings",
  order: 5,
  label: "Settings",
  labelKey: "search.group.settings",
  type: "setting",
  capability: "settings:manage",
  permission: "settings.list",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const settings = await settingNames(ctx.capabilities, ctx.locale);
    return bestMatches(
      query,
      settings,
      ({ key, label, otherLabels, searchWords, heading }) => ({
        names: [label, ...otherLabels, key],
        words: [...searchWords, heading],
      }),
      limit,
    ).map(({ key, group, label, heading }) => ({
      id: key,
      title: label,
      subtitle: heading,
      type: "setting",
      adminPath: `/system/settings?group=${encodeURIComponent(group)}&setting=${encodeURIComponent(key)}`,
    }));
  },
});
