import { validateSeo, type SeoInput } from "./seo-validation.js";
import { NO_SEO_DEFAULTS, type SeoDefaults } from "../../settings/seo-settings.js";

/**
 * The public, fully-resolved SEO object the storefront renders. Always carries a
 * `metaTitle`. `ogImage` is the chosen asset id (per-entry or the site default);
 * `ogImageUrl` is its resolved absolute URL, filled by the read layer once the
 * asset is loaded (null here / when the asset is missing).
 */
export interface ResolvedSeo {
  metaTitle: string;
  metaDescription: string | null;
  ogImage: string | null;
  ogImageUrl: string | null;
  ogType: string | null;
  canonicalPath: string | null;
  keywords: string[];
  noindex: boolean;
  twitterCard: string | null;
  twitterHandle: string | null;
  /** schema.org JSON-LD nodes for this entry (filled by the read layer). */
  jsonLd: Record<string, unknown>[];
}

const DESCRIPTION_FALLBACK_MAX = 200;

/** Picks the first non-empty string field value as a description fallback. */
function firstTextValue(fields: Record<string, unknown>): string | null {
  for (const value of Object.values(fields)) {
    if (typeof value === "string") {
      const s = value.trim();
      if (s) return s;
    }
  }
  return null;
}

function truncate(text: string | null): string | null {
  if (!text) return null;
  return text.length > DESCRIPTION_FALLBACK_MAX
    ? `${text.slice(0, DESCRIPTION_FALLBACK_MAX - 1).trimEnd()}…`
    : text;
}

/** Applies the site title template (`%s`) to a bare page title. */
function applyTitleTemplate(title: string, template: string | null): string {
  return template && template.includes("%s") ? template.replace("%s", title) : title;
}

export interface ResolveSeoInput {
  title: string;
  /** The stored `Entry.seo` blob (possibly legacy or null). */
  seo: unknown;
  /** The entry's already-resolved public fields (for a description fallback). */
  fields: Record<string, unknown>;
}

/**
 * Resolves the stored SEO blob into the public shape, filling fallbacks in
 * priority order: explicit entry SEO → derived-from-entry (title / first text
 * field) → site-wide defaults. An author's explicit `metaTitle` is used verbatim;
 * a bare entry title is wrapped by the site `titleTemplate`. Tolerates a legacy
 * `{ title, description, ogImage }` blob and never throws on a bad stored value.
 */
export function resolveSeo(
  input: ResolveSeoInput,
  defaults: SeoDefaults = NO_SEO_DEFAULTS,
): ResolvedSeo {
  const result = validateSeo(input.seo);
  const seo: SeoInput = result.ok && result.value ? result.value : {};

  const metaTitle = seo.metaTitle
    ? seo.metaTitle
    : applyTitleTemplate(input.title || defaults.defaultTitle || "", defaults.titleTemplate);

  const metaDescription =
    seo.metaDescription ??
    truncate(firstTextValue(input.fields)) ??
    defaults.defaultDescription ??
    null;

  return {
    metaTitle,
    metaDescription,
    ogImage: seo.ogImage ?? defaults.defaultOgImage ?? null,
    ogImageUrl: null, // filled by the read layer once the asset is loaded
    ogType: seo.ogType ?? null,
    canonicalPath: seo.canonicalPath ?? null,
    keywords: seo.keywords ?? [],
    noindex: seo.noindex ?? false,
    twitterCard: seo.twitterCard ?? null,
    twitterHandle: defaults.twitterHandle ?? null,
    jsonLd: [], // filled by the read layer (entry-jsonld builders)
  };
}
