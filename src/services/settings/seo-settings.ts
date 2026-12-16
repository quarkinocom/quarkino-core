import { resolveSettingValues, type OrganizationContext } from "./setting-resolution.js";
/**
 * Site-wide SEO defaults from the settings store — the fallbacks the resolver
 * fills under each entry's own SEO. `titleTemplate` uses `%s` for the page title
 * (e.g. `"%s · Acme Store"`); `defaultOgImage` is an asset id resolved
 * to a proxied URL on public read.
 */
export const SEO_DEFAULT_TITLE_KEY = "seo_default_title";
export const SEO_TITLE_TEMPLATE_KEY = "seo_title_template";
export const SEO_DEFAULT_DESCRIPTION_KEY = "seo_default_description";
export const SEO_DEFAULT_OG_IMAGE_KEY = "seo_default_og_image";
export const SEO_TWITTER_HANDLE_KEY = "seo_twitter_handle";

/**
 * The setting keys a composed page bakes in (M46 T46.3b).
 *
 * Listed here rather than at the page assembler, because this is the module
 * that KNOWS which settings the defaults are made of — a list kept next to the
 * consumer would be a second place to update when a sixth default is added.
 */
export const SEO_SETTING_KEYS: readonly string[] = [
  SEO_DEFAULT_TITLE_KEY,
  SEO_TITLE_TEMPLATE_KEY,
  SEO_DEFAULT_DESCRIPTION_KEY,
  SEO_DEFAULT_OG_IMAGE_KEY,
  SEO_TWITTER_HANDLE_KEY,
];

export interface SeoDefaults {
  defaultTitle: string | null;
  titleTemplate: string | null;
  defaultDescription: string | null;
  /** Asset id of the fallback OG image (resolved to a URL by the caller). */
  defaultOgImage: string | null;
  twitterHandle: string | null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * The five defaults, as this organisation sees them.
 *
 * Batched (T62.1). Five separate reads became two — the registry rows in one
 * query and the overlay in one more — so adding the overlay made this cheaper
 * than it was rather than dearer, which is the shape every multi-key reader
 * here now has.
 */
export async function getSeoDefaults(
  organization?: OrganizationContext | null,
): Promise<SeoDefaults> {
  const values = await resolveSettingValues(SEO_SETTING_KEYS, organization);
  return {
    defaultTitle: str(values.get(SEO_DEFAULT_TITLE_KEY)),
    titleTemplate: str(values.get(SEO_TITLE_TEMPLATE_KEY)),
    defaultDescription: str(values.get(SEO_DEFAULT_DESCRIPTION_KEY)),
    defaultOgImage: str(values.get(SEO_DEFAULT_OG_IMAGE_KEY)),
    twitterHandle: str(values.get(SEO_TWITTER_HANDLE_KEY)),
  };
}

/** Empty defaults — for reads that don't need the settings round-trip (or tests). */
export const NO_SEO_DEFAULTS: SeoDefaults = {
  defaultTitle: null,
  titleTemplate: null,
  defaultDescription: null,
  defaultOgImage: null,
  twitterHandle: null,
};
