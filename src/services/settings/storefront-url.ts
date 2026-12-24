import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";

/**
 * The address the public storefront answers on (#712).
 *
 * ## Why it stopped being an environment variable
 *
 * It was `PUBLIC_WEB_URL`, read directly from `fastify.config` by twenty call
 * sites across seven areas — the sitemap and its shards, JSON-LD for the site
 * and for entries, short links, redirects and their import, the newsletter
 * confirm/unsubscribe redirects, email-verification redirects, content preview,
 * search results and catalogue reads. The concept is right: the backend lives at
 * `api.example.com` and the storefront at `example.com`. Storing it in the
 * process environment is what was wrong. This is a white-label product an
 * operator runs, and the address their own storefront answers on is
 * configuration they should be able to see and change — not something that
 * requires a deployment and shell access to the box.
 *
 * ## The environment variable still works, as the FALLBACK
 *
 * An instance that never sets the setting behaves exactly as it does today, and
 * that is deliberate rather than transitional: `PUBLIC_WEB_URL` is what the
 * setting is SEEDED from, and it remains the answer when the row is missing or
 * blank. No deployment breaks, and the value an operator sees in the panel on
 * day one is the value the instance was deployed with.
 *
 * ## Resolved, never read
 *
 * Through `resolveSettingValue` rather than `findSetting`, like every reader in
 * this directory since T62.1 (#674). That is not ceremony: a reader that goes
 * to the repository ignores the organisation overlay BY ACCIDENT, and then
 * nothing can tell a key that is instance-only by decision from one that is
 * instance-only because its reader never heard of the table.
 * `test/unit/setting-reader-overlay.test.ts` derives the reader list from this
 * filesystem and fails naming any file that does.
 *
 * ## Per shop, since #1106
 *
 * It was the instance's alone. The 2026-08-24 ruling that organisations own
 * CONTENT rather than run shops of their own was one reason; the other was
 * mechanical, and it was the one that held: no public request carried an
 * organisation, so an override would have been a value written and never
 * read.
 *
 * A public request can now name its shop, with `x-storefront-key`
 * (`storefront-key.service.ts`), and the key's organisation is what a public
 * URL builder passes here (`storefrontSettingsContext`). So an organisation
 * that runs its own storefront sets its own address, and its canonical links,
 * its search results and the QR code printed for its short links carry it. An
 * organisation that sets nothing inherits the instance's address — the answer
 * every caller got before.
 *
 * What still reads the INSTANCE's address, on purpose: the sitemap and
 * robots.txt, which describe the one crawlable site (`robots_*` stays
 * instance-only); and a newsletter confirmation, which belongs to an address
 * rather than to a shop. An address link of an account lands on the storefront
 * of the one organisation the account belongs to (`email-link-landing.ts`).
 *
 * Nothing in this file changed for that. Whether a key may be overridden is
 * decided INSIDE `resolveSettingValue`, by `isOverridable`, in one place; this
 * reader never had an opinion about it, and deleting one line from
 * `INSTANCE_ONLY_KEYS` was the whole switch. That is exactly the property #674
 * was filed to obtain.
 */
export const STOREFRONT_URL_KEY = "storefront_url";

/** The compiled-in last resort, matching `env.schema.ts`'s own default. */
const DEV_FALLBACK = "http://localhost:3000";

/**
 * An absolute `http(s)` ORIGIN, or null.
 *
 * Origin-only, and the path is what this is really about: `new URL("/sitemap",
 * "https://x.test/shop")` answers `https://x.test/sitemap`, silently dropping
 * the path an operator typed — while string concatenation elsewhere produces
 * `https://x.test/shop//sitemap`. One of those is wrong and the other is ugly,
 * and neither is worth allowing when the fix is to refuse the trailing path at
 * the point somebody writes it.
 */
export function asOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  return url.origin;
}

/**
 * Where this organisation's storefront lives.
 *
 * Never throws and never returns an empty string: a URL builder handed one
 * produces a relative link that looks like it worked, which is the failure mode
 * this whole issue is about. A malformed setting falls back to the environment,
 * and a malformed environment to the development default — in that order, so a
 * bad value an operator typed cannot take the instance's links down.
 */
export async function getStorefrontUrl(organization?: OrganizationContext | null): Promise<string> {
  const configured = asOrigin(await resolveSettingValue(STOREFRONT_URL_KEY, organization));
  return configured ?? asOrigin(process.env.PUBLIC_WEB_URL) ?? DEV_FALLBACK;
}
