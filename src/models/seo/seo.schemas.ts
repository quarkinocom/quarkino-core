/** JSON schemas for the public SEO endpoints (M8). */
import {
  OPEN_REASON,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";

const jsonLdNode = openResponse(OPEN_REASON.jsonLd);

export const jsonLdResponseSchema = {
  type: "object",
  required: ["jsonLd"],
  properties: {
    jsonLd: { type: "array", items: jsonLdNode },
  },
} as const;

/**
 * The page asked for (#1139). 1-based, like every other list here.
 *
 * There is no `pageSize`: the size is the sitemap protocol's 50,000 per file,
 * which is what makes a page a page here rather than a caller's preference.
 */
export const sitemapQuerySchema = {
  type: "object",
  properties: {
    page: { ...paginationQueryProperties.page, description: "1-based page of the URL set." },
  },
  additionalProperties: false,
} as const;

export const sitemapResponseSchema = {
  type: "object",
  required: ["urls", "total", "page", "pageSize"],
  properties: {
    urls: {
      type: "array",
      items: {
        type: "object",
        properties: {
          loc: { type: "string" },
          lastmod: { type: ["string", "null"] },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const robotsResponseSchema = {
  type: "object",
  required: ["rules", "sitemapUrl"],
  properties: {
    rules: {
      type: "array",
      items: {
        type: "object",
        properties: {
          userAgent: { type: "string" },
          allow: { type: "array", items: { type: "string" } },
          disallow: { type: "array", items: { type: "string" } },
        },
      },
    },
    sitemapUrl: { type: "string" },
  },
} as const;

/**
 * "What is the canonical URL for this?" (M65 T65.2, #505).
 *
 * Three mutually exclusive ways in — a path, or a type plus one of the two
 * addresses an entry answers on — and the combination is checked by the service
 * rather than by the schema. JSON Schema can express "exactly one of these"
 * with `oneOf`, and it expresses it as an error message no operator can read;
 * the service's refusal names the field and the rule.
 */
export const canonicalQuerySchema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1, maxLength: 512 },
    typeKey: { type: "string", minLength: 1, maxLength: 128 },
    slug: { type: "string", minLength: 1, maxLength: 512 },
    urlKey: { type: "string", minLength: 1, maxLength: 512 },
    locale: { type: "string", minLength: 2, maxLength: 16 },
  },
  additionalProperties: false,
} as const;

const canonicalAddressSchema = {
  type: "object",
  required: ["locale", "path", "url"],
  properties: {
    locale: { type: "string" },
    path: { type: "string" },
    /** Null when the instance has no storefront address configured (#712). */
    url: { type: ["string", "null"] },
  },
} as const;

export const canonicalResponseSchema = {
  type: "object",
  required: [
    "requestedPath",
    "redirected",
    "canonical",
    "alternates",
    "xDefault",
    "localeAmbiguous",
  ],
  properties: {
    requestedPath: { type: ["string", "null"] },
    /**
     * The requested path redirects to the canonical rather than being it. The
     * storefront may want to 301 as well, and it cannot know from the canonical
     * alone.
     */
    redirected: { type: "boolean" },
    canonical: canonicalAddressSchema,
    /**
     * The locale sisters the CALLER may read. Never a list of what exists.
     *
     * **Empty when `localeAmbiguous` is true** (#948): the sisters share an
     * address, so there is no per-language annotation to make.
     */
    alternates: { type: "array", items: canonicalAddressSchema },
    /**
     * The `hreflang="x-default"` target — what a crawler serves a reader whose
     * language matches none of the alternates (§6.8 A). Never absent, so a
     * storefront has one rule rather than a branch.
     */
    xDefault: { type: ["string", "null"] },
    /**
     * The sisters share an address and cannot be told apart as URLs, so
     * `alternates` is empty and only `x-default` may be emitted. A canonical
     * path carries no locale and the public read negotiates the language.
     */
    localeAmbiguous: { type: "boolean" },
  },
} as const;
