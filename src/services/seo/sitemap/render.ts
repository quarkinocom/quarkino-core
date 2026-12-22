import type { AssembledUrl } from "./assemble.js";
import { encodeUrlNonAscii } from "../../../utils/http-encoding.js";
import { sitemapHtmlPath } from "./paths.js";

/**
 * Rendering a shard, in either format (M47 T47.4b, T47.4c).
 *
 * Both renderers take the SAME already-assembled, already-excluded set. Neither
 * of them filters anything — that decision was made once, in `exclusion.ts`, and
 * a renderer that could exclude would be a second place for the two formats to
 * start disagreeing.
 */

/** XML-escape. Applied to every interpolated value without exception. */
function xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** HTML-escape. Same idea; `'` is left alone because attributes are double-quoted. */
function html(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * An address on the storefront, percent-encoded (F-422). A path with a Persian
 * slug is not a valid `<loc>` as it stands; one already encoded is not touched.
 */
function absolute(webUrl: string, path: string): string {
  return `${webUrl.replace(/\/+$/, "")}${encodeUrlNonAscii(path)}`;
}

/**
 * One `<urlset>` document.
 *
 * The `xhtml` namespace is declared unconditionally rather than only when an
 * alternate is present: a shard whose namespaces depend on its contents is a
 * shard that renders differently for the same code, which makes a diff between
 * two builds unreadable.
 */
export function renderSitemapXml(webUrl: string, urls: readonly AssembledUrl[]): string {
  const body = urls
    .map((url) => {
      const parts = [`    <loc>${xml(absolute(webUrl, url.path))}</loc>`];
      if (url.lastModified) parts.push(`    <lastmod>${url.lastModified.toISOString()}</lastmod>`);
      parts.push(`    <changefreq>${url.changeFrequency}</changefreq>`);
      // One decimal: the protocol reads it as a float and more precision is
      // noise that makes every rebuild look like a change.
      parts.push(`    <priority>${url.priority.toFixed(1)}</priority>`);
      for (const [locale, altPath] of Object.entries(url.alternates ?? {})) {
        parts.push(
          `    <xhtml:link rel="alternate" hreflang="${xml(locale)}" href="${xml(absolute(webUrl, altPath))}"/>`,
        );
      }
      return `  <url>\n${parts.join("\n")}\n  </url>`;
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    body,
    "</urlset>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

export interface IndexEntry {
  /** The shard's own URL. */
  loc: string;
  lastModified: Date;
}

/** The `<sitemapindex>` that references every shard (T47.4b AC1). */
export function renderSitemapIndexXml(entries: readonly IndexEntry[]): string {
  const body = entries
    .map(
      (entry) =>
        `  <sitemap>\n    <loc>${xml(entry.loc)}</loc>\n    <lastmod>${entry.lastModified.toISOString()}</lastmod>\n  </sitemap>`,
    )
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    body,
    "</sitemapindex>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * The human-readable sitemap (T47.4c).
 *
 * Grouped by the contributor's declared group, because an ungrouped list of
 * every URL on a site is a wall of links nobody reads — which would make this
 * page exist without doing its job.
 *
 * Built from the SAME set as the XML, which is the property AC1 asserts by
 * comparing the two.
 */
export function renderSitemapHtml(webUrl: string, urls: readonly AssembledUrl[]): string {
  const groups = new Map<string, AssembledUrl[]>();
  for (const url of urls) {
    const group = url.group ?? "Other";
    const list = groups.get(group) ?? [];
    list.push(url);
    groups.set(group, list);
  }

  const sections = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, groupUrls]) => {
      const items = groupUrls
        .map(
          (url) =>
            `      <li><a href="${html(absolute(webUrl, url.path))}">${html(url.title ?? url.path)}</a></li>`,
        )
        .join("\n");
      return `    <section>\n      <h2>${html(group)}</h2>\n      <ul>\n${items}\n      </ul>\n    </section>`;
    })
    .join("\n");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="utf-8"/>',
    "    <title>Sitemap</title>",
    // A human index of a public site is itself public and indexable; what it
    // must not do is compete with the pages it lists, hence the canonical.
    // Where it is SERVED, not where a storefront might mount it (F-622).
    `    <link rel="canonical" href="${html(absolute(webUrl, sitemapHtmlPath()))}"/>`,
    "  </head>",
    "  <body>",
    "    <h1>Sitemap</h1>",
    sections,
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

/** One stored page of the JSON sitemap: paths, and the size of the whole set. */
export interface SitemapJsonPage {
  /** How many URLs the site publishes in total, across every page. */
  total: number;
  urls: { path: string; lastmod: string | null }[];
}

/**
 * One page of the storefront's JSON data (#1139).
 *
 * Stored as PATHS rather than as addresses, unlike its two siblings. The base
 * is joined at read time, so changing the instance's storefront address does
 * not make every stored page wrong until something rebuilds them — and the
 * response is the same shape it has always been, built from this.
 *
 * `total` is written into every page rather than derived by counting rows,
 * because a client on page two asking "how many are there" must not need a
 * second request, and because all the pages are written in one pass and
 * therefore agree by construction.
 */
export function renderSitemapJson(urls: readonly AssembledUrl[], total: number): string {
  const page: SitemapJsonPage = {
    total,
    urls: urls.map((url) => ({
      path: url.path,
      lastmod: url.lastModified?.toISOString() ?? null,
    })),
  };
  return JSON.stringify(page);
}

/**
 * The plain sitemap in the request's language and direction (F-622).
 *
 * The stored document is one for every reader and says `en`; the page a person
 * opens takes its `lang` and `dir` from the locale the request negotiated, at
 * the moment it is served, so a Persian visitor does not get an English,
 * left-to-right page.
 */
export function withDocumentLanguage(body: string, lang: string, dir: "ltr" | "rtl"): string {
  return body.replace(
    /<html lang="[^"]*"( dir="[^"]*")?>/,
    `<html lang="${html(lang)}" dir="${dir}">`,
  );
}
