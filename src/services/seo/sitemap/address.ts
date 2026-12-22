import { TERM_PATH_PATTERN_KEY } from "../term-path.js";
import { defineDecorator } from "../../decoration/define.js";
import { SETTING_INVALIDATE } from "../../settings/setting-invalidation.js";
import { STOREFRONT_URL_KEY } from "../../settings/storefront-url.js";
import { ROBOTS_DISALLOW_KEY } from "./robots-keys.js";
import { requestSitemapRegeneration } from "./shards.js";

/**
 * The stored sitemap follows the instance's storefront address (#1146).
 *
 * The address is baked into every stored sitemap document, so changing it
 * makes all three formats wrong — and nothing else would rebuild them until the
 * next content write, which may be months away on a finished site. Deleting the
 * row is a change too: the address falls back to `PUBLIC_WEB_URL`.
 *
 * Asking for a regeneration rather than doing one: the debounce is what keeps
 * an operator saving a form three times from rebuilding the site's sitemap
 * three times, and a setting write must not wait for it either. Only the
 * instance's value: the stored documents are built from it, and an
 * organisation's override of the address changes none of them.
 *
 * A decorator on the kernel's `kernel.settings.invalidate` rather than a call
 * in the settings service (M76 T76.2, #1319): the sitemap is content's, and a
 * rebuild request is not a page the kernel's dependency index can drop. It
 * runs after the kernel's busts, in the write, as the call it replaces did.
 */
export const sitemapFollowsTheAddress = defineDecorator(SETTING_INVALIDATE, {
  key: "content.sitemap-address",
  order: 100,
  decorate: (inner) => async (change) => {
    await inner(change);
    // …and its disallow list: a disallowed path is left out of every format
    // (F-417), so changing the list changes the documents.
    if (
      change.level === "instance" &&
      (change.key === STOREFRONT_URL_KEY ||
        change.key === ROBOTS_DISALLOW_KEY ||
        change.key === TERM_PATH_PATTERN_KEY)
    ) {
      requestSitemapRegeneration();
    }
  },
});
