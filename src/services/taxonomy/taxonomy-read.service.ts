import {
  ancestorsOf,
  descendantsOf,
  facetCounts,
  findTaxonomyByKey,
  findTermBySlug,
  listTerms,
  publishedEntryPageForTerms,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import { findPublishedEntrySummaries } from "../../repositories/content/entry.repository.js";
import {
  toPublicTaxonomy,
  toPublicTermNode,
  type PublicTaxonomy,
  type PublicTermNode,
} from "../../models/taxonomy/taxonomy.mappers.js";
import {
  getCachedTaxonomyTree,
  setCachedTaxonomyTree,
  getCachedTermPage,
  setCachedTermPage,
} from "../../lib/cache/taxonomy-cache.js";
// 🔒 Both reads here are asked for a guest (#336): they take no session, and one
// cached answer serves everybody, so an entry only a member may open is neither
// listed nor counted. A member finds it in the type's own list (`?terms=`).
import { dependencyToken } from "../../lib/cache/content-page-cache.js";
import { findPicturesByIds } from "../../repositories/media/asset.repository.js";
import { GUEST_GATE } from "../content/content-read.service.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { taxonomyTranslatable, termTranslatable } from "../content/content.translatables.js";

/** Localize a list of term rows' `name`/`description` for a locale (batched, D6). */
async function hydrateTerms<T extends { id: string }>(terms: T[], locale: string): Promise<T[]> {
  if (terms.length === 0) return terms;
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "term",
      terms.map((t) => t.id),
    ),
    getDefaultLocale(),
  ]);
  return terms.map((t) =>
    mergeRecord(t, bundle.get(t.id) ?? {}, termTranslatable.fields, locale, defaultLocale),
  );
}

/** The assets the images of these terms name, by id: one read, none where no term has one. */
async function picturesOf(terms: readonly { imageAssetId: string | null }[]) {
  const ids = new Set(terms.flatMap((term) => (term.imageAssetId ? [term.imageAssetId] : [])));
  return new Map((await findPicturesByIds([...ids])).map((asset) => [asset.id, asset] as const));
}

const filedUnder = (pictures: ReadonlyMap<string, unknown>) =>
  [...pictures.keys()].map((id) => dependencyToken("asset", id));

export interface PublicTermPage {
  taxonomyKey: string;
  term: PublicTermNode;
  breadcrumb: { name: string; slug: string }[];
  children: PublicTermNode[];
  entries: { id: string; type: string; slug: string; title: string }[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * The taxonomy + its assembled ACTIVE term tree (icons resolved, facet counts),
 * preferring the Redis cache. A cache hit skips the DB assembly; a miss builds
 * and populates. Every admin write busts the key (see `bustTaxonomy`), so a
 * miss (`null`) is never cached and shows up immediately.
 */
export async function getPublicTaxonomy(
  key: string,
  baseUrl: string,
  locale = "en",
  /**
   * The storefront's organisation, or null for the whole instance (#1106). The
   * tree is shared; its counts are the shop's, so it is part of the cache key.
   */
  storefront: string | null = null,
): Promise<PublicTaxonomy | null> {
  const variant = storefront ? `${locale}@${storefront}` : locale;
  const cached = await getCachedTaxonomyTree(key, variant);
  if (cached) return JSON.parse(cached) as PublicTaxonomy;

  const taxonomy = await findTaxonomyByKey(key);
  if (!taxonomy || !taxonomy.isActive) return null;
  const [terms, counts, taxTranslations, defaultLocale] = await Promise.all([
    listTerms(taxonomy.id),
    facetCounts(taxonomy.id, storefront, GUEST_GATE.sql("e")),
    loadEntityTranslations("taxonomy", [taxonomy.id]),
    getDefaultLocale(),
  ]);
  const localizedTaxonomy = mergeRecord(
    taxonomy,
    taxTranslations.get(taxonomy.id) ?? {},
    taxonomyTranslatable.fields,
    locale,
    defaultLocale,
  );
  const pictures = await picturesOf(terms);
  const result = toPublicTaxonomy(
    localizedTaxonomy,
    await hydrateTerms(terms, locale),
    baseUrl,
    counts,
    pictures,
  );
  await setCachedTaxonomyTree(key, variant, JSON.stringify(result), filedUnder(pictures));
  return result;
}

export interface TermPageOptions {
  includeSubtree?: boolean;
  page?: number;
  pageSize?: number;
}

/** A term page: the term + breadcrumb + active children + paginated published entries. */
export async function getPublicTermPage(
  key: string,
  slug: string,
  baseUrl: string,
  opts: TermPageOptions = {},
  locale = "en",
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
): Promise<PublicTermPage | null> {
  const page = Math.max(opts.page ?? 1, 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
  // Locale is part of the cache key so per-language term pages never bleed (D2),
  // and so is the storefront, whose entries are the only ones it lists.
  const shop = storefront ? `@${storefront}` : "";
  const suffix = `${locale}${shop}:${slug}:${opts.includeSubtree ? "sub" : "self"}:p${page}:s${pageSize}`;

  const cached = await getCachedTermPage(key, suffix);
  if (cached) return JSON.parse(cached) as PublicTermPage;

  const taxonomy = await findTaxonomyByKey(key);
  if (!taxonomy || !taxonomy.isActive) return null;
  const term = await findTermBySlug(taxonomy.id, slug);
  if (!term || !term.isActive) return null;

  const [allTerms, counts, ancestors, descendants] = await Promise.all([
    listTerms(taxonomy.id),
    facetCounts(taxonomy.id, storefront, GUEST_GATE.sql("e")),
    ancestorsOf(term),
    opts.includeSubtree ? descendantsOf(term) : Promise.resolve([]),
  ]);

  // F-370: a term is live only while its whole chain is. The tree read already
  // hides a retired term's subtree; this page answered for a term (and listed
  // its entries) under one. The same chain test serves the breadcrumb, which
  // therefore never names a retired ancestor, and the subtree below.
  const termById = new Map(allTerms.map((t) => [t.id, t]));
  const chainIsLive = (start: { parentId: string | null }, stopAt: string | null): boolean => {
    let parentId = start.parentId;
    while (parentId && parentId !== stopAt) {
      const parent = termById.get(parentId);
      if (!parent || !parent.isActive) return false;
      parentId = parent.parentId;
    }
    return true;
  };
  if (!chainIsLive(term, null)) return null;

  const childrenRows = allTerms
    .filter((t) => t.parentId === term.id && t.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  // Localize the term, its children, and its breadcrumb ancestors in one batch.
  const [[localizedTerm], localizedChildren, localizedAncestors] = await Promise.all([
    hydrateTerms([term], locale),
    hydrateTerms(childrenRows, locale),
    hydrateTerms(ancestors, locale),
  ]);

  const pictures = await picturesOf([term, ...childrenRows]);
  const children = localizedChildren.map((t) => toPublicTermNode(t, baseUrl, counts, pictures));

  const termIds = [
    term.id,
    ...descendants.filter((d) => d.isActive && chainIsLive(d, term.id)).map((d) => d.id),
  ];
  const { ids, total } = await publishedEntryPageForTerms(
    termIds,
    (page - 1) * pageSize,
    pageSize,
    storefront,
    GUEST_GATE.sql("e"),
  );
  const summaries = await findPublishedEntrySummaries(ids, GUEST_GATE.sql("e"));
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const entries = ids.map((id) => byId.get(id)).filter((s): s is NonNullable<typeof s> => !!s);

  const result: PublicTermPage = {
    taxonomyKey: taxonomy.key,
    term: toPublicTermNode(localizedTerm ?? term, baseUrl, counts, pictures),
    breadcrumb: localizedAncestors.map((a) => ({ name: a.name, slug: a.slug })),
    children,
    entries,
    total,
    page,
    pageSize,
  };
  await setCachedTermPage(key, suffix, JSON.stringify(result), filedUnder(pictures));
  return result;
}
