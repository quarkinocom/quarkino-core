import { getTermPathPattern, termPathOf, vocabularyPattern } from "../term-path.js";
import { withComposedPaths } from "../composed-address.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../../database/prisma.js";
import { logger } from "../../../lib/logger.js";
import { canonicalPathOf } from "../canonical-url.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import { isVisible } from "../../membership/content-gate.js";
import { defineSitemapContributor } from "./define.js";
import { rowsOf } from "./site.js";
import type { SitemapContributor, SitemapUrl } from "./types.js";

/**
 * The instance's public URLs, by source (M47 T47.4a).
 *
 * Each contributor answers one question — "what does THIS part of the site
 * publish" — and knows nothing about shards, formats, locales or exclusion.
 * That separation is what lets T47.4b add alternate-language links and T47.4c
 * add an HTML format without any contributor changing.
 */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The public path of an entry — `canonicalPathOf`, which since M65 T65.2 is the
 * one implementation of this rule rather than the third of five.
 *
 * It NORMALISES, which this contributor did not: a sitemap that publishes
 * `/Shoes/` while the redirect mirror points at `/shoes` publishes a URL that
 * redirects, and a crawler reading it has been sent to fetch the same page
 * twice. `null` for an entry whose declared path is not a path, which is
 * skipped rather than published.
 */
function entryPath(slug: string, seo: unknown, composedPath?: string | null): string | null {
  return canonicalPathOf({ slug, seo: seo as Prisma.JsonValue, composedPath });
}

/** One locale's address within a sister group. */
interface Sister {
  locale: string;
  path: string;
}

/**
 * The `hreflang` set for one page of a sister group — and the one case where
 * there is no honest set to emit (#948).
 *
 * ## Self is in the set, and it was not
 *
 * The rule is Google's and it is not a preference: every page in an `hreflang`
 * set must list **all** versions **including itself**, and the set must be
 * reciprocal. A set whose members name only the others is "no return tags", the
 * documented failure mode, and a crawler discards it. This used to say
 * `if (sister.locale !== row.locale)` — self was excluded by construction, so
 * every multi-locale entry in this sitemap emitted a set the protocol rejects.
 *
 * ## Two sisters at one path are ONE URL
 *
 * A canonical path here is `/{slug}` and carries no locale: the public read is
 * `/{typeKey}/{slug}` with the language NEGOTIATED per request. And
 * `createTranslation` defaults a new sister's slug to its source's, so two
 * sisters sharing a path is not an exotic case — it is what every
 * machine-translated sister gets unless somebody gives it a slug of its own.
 *
 * 🔴 The issue asks for both to be listed, each in its own locale shard. They
 * cannot be, and the reason is the same standard AC2 cites: `hreflang` annotates
 * DISTINCT URLs per language. Listing one `<loc>` twice is a duplicate the
 * sitemap protocol forbids, and annotating it as both `en` and `fa` is the
 * self-pointing set the issue is complaining about — emitting it deliberately
 * rather than by accident is not an improvement.
 *
 * So an ambiguous group gets what the standard prescribes for a URL that serves
 * several languages by negotiation: **`x-default` alone**, pointing at the
 * default locale's sister, with no per-language tags claiming one URL is two.
 * One group, one entry per distinct path, and the ambiguity is reported by the
 * caller rather than swallowed.
 */
export function hreflangFor(
  sisters: readonly Sister[],
  locale: string,
  path: string,
  defaultLocale: string,
): { alternates: Record<string, string>; ambiguous: boolean } {
  // ONE member set, self included, and everything below derives from it. Self
  // used to be appended at the end, after `x-default` had already been chosen
  // from a set it was missing from — so a page that WAS the default locale
  // could hand `x-default` to a sister. The contributor's list happens to
  // contain the page already, which is why no test could see it.
  const members = new Map<string, string>();
  for (const sister of sisters) members.set(sister.locale, sister.path);
  members.set(locale, path);

  // A page with no sister needs no set at all: `hreflang` annotates a
  // RELATIONSHIP, and self-inclusion is a rule about the members of a set that
  // exists rather than a reason to invent one. Emitting `hreflang="en"` on every
  // page of a single-language instance would be noise in every shard.
  if (members.size <= 1) return { alternates: {}, ambiguous: false };

  const localesAtPath = new Map<string, Set<string>>();
  for (const [memberLocale, memberPath] of members) {
    const set = localesAtPath.get(memberPath) ?? new Set<string>();
    set.add(memberLocale);
    localesAtPath.set(memberPath, set);
  }
  // Ambiguous when ANY path in the group serves more than one locale — not only
  // this one. A group of three where two share a path has no consistent set at
  // all: the third page would have to name one locale for a URL that answers to
  // two, and the reciprocity check it is asserted under would fail from the
  // other side.
  const ambiguous = [...localesAtPath.values()].some((set) => set.size > 1);

  // The default locale's path, for `x-default`: what a crawler serves a reader
  // whose language matches nothing (§6.8 A). Falls back to the first path in a
  // STABLE order — lexicographic, never "the first row the query returned",
  // because a sitemap that changes with row order makes every shard look
  // modified to a crawler on every build.
  const xDefault = members.get(defaultLocale) ?? [...localesAtPath.keys()].sort()[0]!;

  if (ambiguous) return { alternates: { "x-default": xDefault }, ambiguous: true };
  return {
    alternates: { ...Object.fromEntries(members), "x-default": xDefault },
    ambiguous: false,
  };
}

/** Somebody who holds nothing: the only reader a public document has. */
const NOBODY = { keys: new Set<string>(), graceBoundary: null, inGrace: false };

/** Whether the public may not open this entry: a role, an entitlement, or a window not yet open. */
function restricted(row: { visibleToRoleIds: string[]; data: unknown; publishedAt: Date | null }) {
  return row.visibleToRoleIds.length > 0 || !isVisible(row, NOBODY);
}

/**
 * Every published, routable entry.
 *
 * ONE contributor for every content type rather than one per type, because
 * routability is a property of the TYPE and is data: a type created through the
 * API is publicly addressable the moment somebody ticks the box, and a
 * per-type contributor would need registering by hand — which is precisely the
 * silence `assertEveryRoutableTypeIsCovered` exists to prevent.
 */
export const entriesContributor: SitemapContributor = defineSitemapContributor({
  key: "content.entries",
  label: "Content entries",
  group: "Content",
  perSite: true,
  urls: async (site) => {
    const found = await prisma.entry.findMany({
      where: {
        ...rowsOf(site),
        status: "PUBLISHED",
        deletedAt: null,
        contentType: { isRoutable: true },
      },
      select: {
        id: true,
        contentTypeId: true,
        path: true,
        title: true,
        slug: true,
        locale: true,
        seo: true,
        updatedAt: true,
        publishedAt: true,
        translationGroupId: true,
        visibleToRoleIds: true,
        // M48 T48.2b: the entry's own entitlement declaration lives in `data`.
        data: true,
        contentType: { select: { key: true, name: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    // The composed address where the type has one (F-419): what moving a page
    // writes its redirects to, so the sitemap cannot list a URL that redirects.
    const rows = await withComposedPaths(found);

    // Sisters, so each locale's URL can carry alternates to the others
    // (T47.4b AC2). Built from the rows already read rather than by a second
    // query per entry, which at fifty thousand URLs is the difference between
    // one query and fifty thousand.
    const byGroup = new Map<string, { locale: string; path: string }[]>();
    for (const row of rows) {
      const path = entryPath(row.slug, row.seo, row.composedPath);
      // A sister the public may not open is not named as an alternate either: the
      // address is the disclosure, wherever the document prints it (#336).
      if (!path || restricted(row)) continue;
      const list = byGroup.get(row.translationGroupId) ?? [];
      list.push({ locale: row.locale, path });
      byGroup.set(row.translationGroupId, list);
    }
    const defaultLocale = await getDefaultLocale();
    const emitted = new Set<string>();

    return rows.flatMap((row): SitemapUrl[] => {
      const path = entryPath(row.slug, row.seo, row.composedPath);
      // An entry whose declared `canonicalPath` is not a path at all publishes
      // nothing rather than a guessed URL. It was previously published verbatim
      // — a sitemap entry a crawler cannot resolve.
      if (!path) return [];
      // A row that will be dropped takes no address from a sister that will not be.
      const sisters = restricted(row) ? [] : (byGroup.get(row.translationGroupId) ?? []);
      const annotation = hreflangFor(sisters, row.locale, path, defaultLocale);
      // An ambiguous group yields ONE url for the shared path, not one per
      // locale — see `hreflangFor`. Whichever row reaches it first wins, and the
      // rest are not produced at all rather than produced and de-duplicated by
      // the assembler, which could only drop them silently.
      if (annotation.ambiguous) {
        const seenKey = `${row.translationGroupId}\u0000${path}`;
        if (emitted.has(seenKey)) return [];
        emitted.add(seenKey);
        // Reported, not swallowed. The old behaviour dropped the second sister
        // in a generic path de-duplication three files away, where nothing knew
        // it was a locale sister — so an operator whose Persian page was missing
        // from the sitemap had nothing anywhere to read about it.
        logger.warn(
          { contributor: "content.entries", path, group: row.translationGroupId },
          "locale sisters share a path, so it is listed once with x-default and no per-language " +
            "hreflang — give a sister its own slug to have them addressed separately (#948)",
        );
      }
      const alternates = annotation.alternates;

      const seo = row.seo;
      return [
        {
          path,
          lastModified: row.updatedAt ?? row.publishedAt ?? null,
          // Per-URL, from what the entry itself says, with a sensible default —
          // the precedent's `map_links` carries both columns per row for exactly
          // this reason.
          changeFrequency:
            isRecord(seo) && typeof seo.changeFrequency === "string"
              ? (seo.changeFrequency as SitemapUrl["changeFrequency"])
              : "weekly",
          priority: isRecord(seo) && typeof seo.priority === "number" ? seo.priority : 0.6,
          // An ambiguous path is not IN a language — it serves several, chosen
          // per request — so it shards under the default locale rather than
          // under whichever sister the query happened to return first.
          locale: annotation.ambiguous ? defaultLocale : row.locale,
          // 🔒 Both of these are STATED, never filtered here. A contributor that
          // dropped its own restricted rows would be a second place deciding
          // "may this be published", and the whole point of D47.4 is that there
          // is exactly one.
          noindex: isRecord(seo) && seo.noindex === true,
          // Per-entry role restriction (M33 T33.3b) IS an entitlement — it is the
          // one this codebase already had — and since M48 T48.2b a membership
          // entitlement is the other. A restricted page listed in a public
          // sitemap is the disclosure, whichever mechanism restricted it.
          //
          // A sitemap has no reader: it is generated by a background job and
          // served to a crawler, so there is nobody whose entitlements could be
          // resolved. The only correct answer is therefore the PUBLIC one:
          // what a reader who holds nothing may open, its window included.
          entitlementRestricted: restricted(row),
          ...(Object.keys(alternates).length > 0 ? { alternates } : {}),
          title: row.title,
          group: row.contentType.name,
        },
      ];
    });
  },
});

/**
 * Taxonomy terms an instance publishes as browse pages.
 *
 * Inactive terms are excluded at the SOURCE rather than by the predicate,
 * because "active" is this contributor's own word for published and the
 * predicate speaks in `published`.
 */
export const taxonomyContributor: SitemapContributor = defineSitemapContributor({
  key: "content.taxonomy_terms",
  label: "Taxonomy terms",
  group: "Categories",
  // The vocabularies are the instance's, and every storefront serves their pages.
  perSite: true,
  urls: async () => {
    const pattern = await getTermPathPattern();
    const rows = await prisma.term.findMany({
      where: { isActive: true, taxonomy: { isActive: true } },
      select: {
        name: true,
        slug: true,
        updatedAt: true,
        taxonomy: { select: { key: true, name: true, pathPattern: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map((row): SitemapUrl => ({
      // The vocabulary's own pattern, where it has one, over the instance's.
      path: termPathOf(
        vocabularyPattern(row.taxonomy.pathPattern, pattern),
        row.taxonomy.key,
        row.slug,
      ),
      lastModified: row.updatedAt,
      // A browse page changes when its members do, which is more often than
      // an article and less often than a listing.
      changeFrequency: "weekly",
      // Below an entry: a term page is a route TO content rather than the
      // content, and ranking it above the thing it lists helps nobody.
      priority: 0.4,
      title: row.name,
      group: row.taxonomy.name,
    }));
  },
});

/**
 * The addresses that are not rows.
 *
 * A short list on purpose. Everything an instance actually publishes is data;
 * these are the handful of paths the storefront serves that no table knows
 * about, and hard-coding more of them here is how a registry becomes the
 * generator it replaced.
 */
export const staticRoutesContributor: SitemapContributor = defineSitemapContributor({
  key: "seo.static_routes",
  label: "Static routes",
  group: "Site",
  perSite: true,
  urls: async (site) => {
    // The home page of a content site changes when its CONTENT does, so its
    // last-modified is the newest published change rather than null. Saying
    // "we do not know" about the one URL a crawler checks most often is the
    // answer least likely to be true — and a sitemap entry with no lastmod
    // gives a crawler no reason to come back.
    const newest = await prisma.entry.aggregate({
      _max: { updatedAt: true },
      where: {
        ...rowsOf(site),
        status: "PUBLISHED",
        deletedAt: null,
        contentType: { isRoutable: true },
      },
    });
    return [
      {
        path: "/",
        lastModified: newest._max.updatedAt ?? null,
        changeFrequency: "daily",
        // The one URL that is genuinely the most important on the site.
        priority: 1,
        title: "Home",
        group: "Site",
      },
    ] satisfies SitemapUrl[];
  },
});
