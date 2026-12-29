import { bustKernelInput } from "../../lib/cache/content-page-cache.js";
import { bustLocaleConfigCache } from "../../lib/cache/locale-cache.js";
import { bustSaleRulesCache } from "../../lib/cache/sale-rules-cache.js";
import { bustClientVersions } from "../clients/client-versions.js";
import { defineDecoratable } from "../decoration/define.js";
import { decorated } from "../decoration/registry.js";

/**
 * What a changed setting makes stale, settled in the write that changed it
 * (M76 T76.2, #1319).
 *
 * The kernel's part is the page-dependency index: every composed page that
 * baked the setting in, in the mode the kernel declares for a setting
 * (`bustKernelInput`). That reaches every cached body that recorded the
 * setting while it was assembled, and none of them is named here.
 *
 * A module whose own artifact bakes a setting in, and is not a cached body the
 * index can drop, wraps this call to add what that artifact needs. Content's
 * sitemap is the one: the storefront address is written into every stored
 * sitemap document, which is REBUILT rather than dropped, on a debounce
 * (#1146). A rebuild request is not a page bust, so it has no place in the
 * index; it is a decorator on this call, declared here so that the kernel
 * names no module's artifact (`services/seo/sitemap/address.ts`).
 *
 * Synchronous, in the write, as the busts were: a decorator runs before the
 * write answers.
 */

export interface SettingChange {
  readonly key: string;
  /**
   * Whose value changed: the instance's row, or one organisation's override of
   * it (#153). A page bakes in the effective value either way; an artifact
   * built from the instance's value alone (the sitemap) follows only the first.
   */
  readonly level: "instance" | "organization";
  /**
   * What the instance's row held before the write, as stored (a secret's is its
   * envelope), and null where there was no row. Left out by a writer that does
   * not know it, and for an organisation's override.
   */
  readonly before?: unknown;
}

export type InvalidateSetting = (change: SettingChange) => Promise<void>;

export const SETTING_INVALIDATE = defineDecoratable<InvalidateSetting>({
  id: "kernel.settings.invalidate",
  since: "1.0.0",
  contractTest: "test/contract/setting-invalidation.test.ts",
  description:
    "What a changed setting value makes stale, after the write and before it answers: the kernel busts the composed pages that baked the setting in. A module whose artifact bakes a setting in and is rebuilt rather than dropped adds its rebuild here.",
});

/** The kernel's own part: the pages, and whatever else the index filed under the setting. */
async function bustSettingInput(change: SettingChange): Promise<void> {
  await bustKernelInput("setting", change.key);
}

/** Settle one setting write: the kernel's busts, and what the composed modules wrap around them. */
export function invalidateSetting(change: SettingChange): Promise<void> {
  return decorated(SETTING_INVALIDATE, bustSettingInput)(change);
}

/**
 * Drop the caches that resolve a whole settings GROUP, for a write to any row
 * of it: the locale configuration for `locales` (M27 T27.1), the sale-rule
 * bundles for `commerce`, whose rows are the legacy level of the rule chain
 * (M29 T29.3), and the client versions for `clients` (M80 T80.12). Every write to a setting owes this beside `invalidateSetting`:
 * a create, an edit, a delete and a restore alike (#1311).
 */
export async function bustSettingGroupCaches(...groups: (string | undefined)[]): Promise<void> {
  if (groups.some((group) => group === "locales")) await bustLocaleConfigCache();
  if (groups.some((group) => group === "commerce")) await bustSaleRulesCache();
  // M80 T80.12: which client versions are served is read once per process and
  // kept for a moment; the process that changed it reads it again at once.
  if (groups.some((group) => group === "clients")) bustClientVersions();
}
