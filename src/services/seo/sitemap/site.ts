import {
  organizationById,
  resolveSettingValuesOfEveryOrganization,
  type OrganizationContext,
} from "../../settings/setting-resolution.js";
import { asOrigin, getStorefrontUrl, STOREFRONT_URL_KEY } from "../../settings/storefront-url.js";
import type { SitemapSite } from "./types.js";

/** The organisations whose storefront answers at an address that is not the instance's. */
export async function organizationsElsewhere(): Promise<string[]> {
  const [here, { organizations }] = await Promise.all([
    getStorefrontUrl(),
    resolveSettingValuesOfEveryOrganization([STOREFRONT_URL_KEY]),
  ]);
  return [...organizations]
    .filter(([, values]) => {
      const own = asOrigin(values.get(STOREFRONT_URL_KEY));
      return own !== null && own !== here;
    })
    .map(([id]) => id);
}

/** The site of a request: its storefront's organisation, or the instance's with no key. */
export async function siteOf(organizationId: string | null): Promise<SitemapSite> {
  return {
    organizationId,
    elsewhere: organizationId === null ? await organizationsElsewhere() : [],
  };
}

export const settingsOf = (site: Pick<SitemapSite, "organizationId">): OrganizationContext | null =>
  organizationById(site.organizationId);

/** Which organisations' rows a site lists, as a filter on `organization_id`. */
export function rowsOf(site: SitemapSite): { organizationId?: string | { notIn: string[] } } {
  if (site.organizationId !== null) return { organizationId: site.organizationId };
  return site.elsewhere.length > 0 ? { organizationId: { notIn: [...site.elsewhere] } } : {};
}
