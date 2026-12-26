import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { termsForEntries } from "../../repositories/taxonomy/taxonomy.repository.js";
import { bustTaxonomy } from "../../lib/cache/taxonomy-cache.js";
import { findEntryPageKeys } from "../../repositories/content/entry.repository.js";
import {
  listIncoming,
  listOutgoing,
} from "../../repositories/content/entry-reference.repository.js";
import { entryReaderGate, getPublishedEntry, sharedAudience } from "./content-read.service.js";
import { withOwnMarks } from "./engagement-read.service.js";
import { nextBlockBoundary } from "../../repositories/content/entry-block.repository.js";
import { getBreadcrumb, type BreadcrumbNode } from "./content-breadcrumb.service.js";
import { getAllReverseRelations, type ReverseListResult } from "./content-reverse.service.js";
import { getSpecSheetForEntry, type SpecSheet } from "../spec/spec-read.service.js";
import { ifDisplayed } from "../ugc/display-gate.js";
import { resolveUgcConfig } from "../ugc/ugc-config.service.js";
import {
  countApprovedComments,
  ratingBreakdown,
  ratingSummary,
} from "../../repositories/ugc/ugc-post.repository.js";
import type { PublicEntry } from "./content-view.js";
import {
  audienceFor,
  PUBLIC_AUDIENCE,
  bustAllAudiences,
  bustDependency,
  getCachedPage,
  pageKey,
  setCachedPage,
} from "../../lib/cache/content-page-cache.js";
import {
  PageDependencySet,
  invalidationModeFor,
  type PageDependencyKind,
} from "./layout/page-dependencies.js";
import { enqueueRevalidation } from "./revalidation.service.js";
import { assembleLayout, layoutEnabledFor, type PublicLayoutRow } from "./layout/layout-view.js";
import { SEO_SETTING_KEYS } from "../settings/seo-settings.js";
import { NotFoundError } from "../../utils/app-error.js";
import { bustCatalogFacets } from "../../lib/cache/catalog-facets-cache.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * Single-request page composition (M14 T14.5): the entry (with inherited fields,
 * resolved references/media, blocks) + its default breadcrumb trail + every
 * declared reverse relation's first page. Redis-cached (`page:v1:<type>:<slug>`)
 * and busted on writes to the entry OR any entry linked to it.
 */

export interface ContentPage {
  entry: PublicEntry;
  breadcrumbs: BreadcrumbNode[];
  reverse: Record<string, ReverseListResult>;
  /**
   * The composition — rows, widths and nesting (M46 T46.3a).
   *
   * ABSENT for a content type that has not turned layout on, which is the
   * opt-in showing through the payload: such a type's response is
   * byte-identical to the one it had before this milestone. `entry.blocks`
   * carries the same blocks in the same order either way, so a storefront that
   * has never heard of `layout` keeps working unchanged.
   */
  layout?: PublicLayoutRow[];
  /** The assembled spec sheet — present only when a spec form applies (M15). */
  specs?: SpecSheet;
  /** UGC aggregate — present only when the type is UGC-enabled + displayed (M24). */
  ugc?: {
    reviews: { average: number | null; count: number; breakdown: Record<number, number> };
    comments: { count: number };
  };
}

export async function getContentPage(
  typeKey: string,
  slug: string,
  opts: { locale?: string } = {},
  baseUrl = "",
  webUrl = "",
  /**
   * Who is asking (M48 T48.2b, T48.2c AC4).
   *
   * Decides both what the page CONTAINS and which cache entry it comes from.
   * The two must be decided from the same identity or the cache becomes the
   * disclosure: a member's rendering handed to the next anonymous visitor.
   */
  userId: string | null = null,
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   *
   * Part of the cache key, like the audience and for the same reason: a slug
   * is unique across the instance, so without it one shop's rendering of an
   * entry would be served from the cache to another shop's storefront, which
   * must answer 404 for it.
   */
  storefront: string | null = null,
): Promise<ContentPage> {
  const locale = await localeOrDefault(opts.locale);
  // Everything below, the cache key and a rebuild behind a stale body included,
  // works with the language that was resolved here (F-257).
  opts = { ...opts, locale };
  // 🔴 The audience is part of the key. Resolved BEFORE the cache is consulted,
  // because a page read is a cache read first and there is nothing later to
  // correct a wrong hit.
  const readers = audienceFor(await sharedAudience(userId));
  const audience = storefront ? `${readers}@${storefront}` : readers;
  const cached = await getCachedPage(typeKey, slug, locale, Date.now(), audience);
  if (cached) {
    // Stale-while-revalidate (T46.3b AC4): answer NOW from the stale body and
    // rebuild behind it. A bust that made the next visitor wait for a full
    // reassembly would turn one editor's save into a latency spike for everyone
    // who happened to arrive next.
    if (cached.stale) {
      scheduleRevalidation(typeKey, slug, opts, baseUrl, webUrl, userId, audience, storefront);
    }
    return forReader(JSON.parse(cached.page) as ContentPage, userId);
  }
  return forReader(
    await assembleAndCache(typeKey, slug, opts, baseUrl, webUrl, userId, audience, storefront),
    userId,
  );
}

/**
 * The shared body, with the reader's own reaction and favourite put in. They are
 * one person's, so the cache never holds them (#336): it held whoever filled it,
 * and told the next reader, a guest included, that they had liked the page.
 */
async function forReader(page: ContentPage, userId: string | null): Promise<ContentPage> {
  // A teaser says nothing of the reader, cached or not.
  if (!userId || "gated" in page.entry) return page;
  const engagement = await withOwnMarks(page.entry.engagement, page.entry.id, userId);
  return { ...page, entry: { ...page.entry, engagement } };
}

/**
 * Rebuilds in flight, keyed by page.
 *
 * Two purposes. It collapses a stampede — twenty simultaneous stale reads
 * schedule one rebuild, not twenty — and it gives a test something to await, so
 * "served stale, then fresh" is an assertion rather than a sleep.
 */
const revalidating = new Map<string, Promise<unknown>>();

function scheduleRevalidation(
  typeKey: string,
  slug: string,
  opts: { locale?: string },
  baseUrl: string,
  webUrl: string,
  userId: string | null,
  audience: string,
  storefront: string | null,
): void {
  // Keyed by AUDIENCE too: two readers with different entitlements reading the
  // same stale page need two rebuilds, and collapsing them would refill one
  // audience's entry with the other's body.
  const key = pageKey(typeKey, slug, opts.locale ?? "", audience);
  if (revalidating.has(key)) return;
  const run = assembleAndCache(typeKey, slug, opts, baseUrl, webUrl, userId, audience, storefront)
    // A rebuild that throws — the entry was unpublished, say — must not become
    // an unhandled rejection. The stale body stays until its grace runs out,
    // after which the next read rebuilds synchronously and gets the real answer.
    .catch(() => undefined)
    .finally(() => revalidating.delete(key));
  revalidating.set(key, run);
}

/**
 * Wait for every in-flight background rebuild.
 *
 * For tests. Stale-while-revalidate is only assertable if "the rebuild
 * finished" is observable, and the alternative — sleeping and hoping — is how a
 * suite acquires a flake that fails once a fortnight on a loaded machine.
 */
export async function settlePageRevalidations(): Promise<void> {
  while (revalidating.size > 0) {
    await Promise.all([...revalidating.values()]);
  }
}

async function assembleAndCache(
  typeKey: string,
  slug: string,
  opts: { locale?: string },
  baseUrl: string,
  webUrl: string,
  userId: string | null = null,
  audience: string = PUBLIC_AUDIENCE,
  storefront: string | null = null,
): Promise<ContentPage> {
  const locale = await localeOrDefault(opts.locale);
  // Everything this assembly touches is recorded as it is read (T46.3b). The
  // set is written to the reverse index with the body, so a page cannot be
  // cached without its dependencies being filed.
  const deps = new PageDependencySet();

  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });
  deps.add("content_type", type.id);

  // Throws NotFound for a draft/missing/soft-deleted entry — never cached.
  // 🔒 Gated (M48 T48.2b): a restricted entry throws NotFound here, so a page
  // the reader may not see is never assembled and therefore never cached.
  const now = new Date();
  const entry = await getPublishedEntry(
    typeKey,
    slug,
    locale,
    baseUrl,
    webUrl,
    null,
    userId,
    storefront,
    undefined,
    true,
  );
  // The parents pass the same reader's gate as the entry (F-653). The reader is
  // the one the cache key was built from — the audience and the storefront —
  // so a member's trail is never filed under a guest's key.
  const breadcrumb = await getBreadcrumb(typeKey, slug, {
    locale: opts.locale,
    reader: { userId, storefront },
    entryAlreadyRead: true,
  });
  // …and so do the entries that point here (#336).
  const reverse = await getAllReverseRelations(
    type,
    entry.id,
    await entryReaderGate(userId),
    undefined,
    storefront,
  );
  const specs = await getSpecSheetForEntry(entry.id, type.id, locale);

  // The entry itself, its blocks, the entries it embeds, the terms it shows and
  // the assets it resolves — recorded from the assembled payload rather than
  // from a second enumeration that could disagree with it.
  deps.add("entry", entry.id);
  deps.addMany(
    "block",
    entry.blocks.map((block) => block.id),
  );
  // F-359: the sheet's structure is part of the page, so a write to the form, its
  // groups, keys or translations has to reach it.
  deps.add("spec_form", specs.formKey);
  deps.addMany("term", collectTermTokens(entry));
  // F-365: …and the vocabularies themselves, which a term token does not reach.
  deps.addMany("taxonomy", new Set(entry.terms.map((term) => term.taxonomy)));
  deps.addMany("reference", collectReferenceTargets(reverse));
  deps.addMany("asset", collectAssetIds(entry));
  // The instance settings the payload BAKES IN. Named here because they are
  // read inside the entry assembler rather than at this level — the alternative
  // is threading a collector through six functions to record three constants,
  // and a page that stopped reading them would keep a harmless dead entry in
  // the index rather than acquiring a silent staleness bug.
  deps.addMany("setting", SEO_SETTING_KEYS);

  const page: ContentPage = { entry, breadcrumbs: breadcrumb.trail, reverse };
  // Absent, not empty, for a type that never asked for layout (D46.1).
  if (layoutEnabledFor(type.config)) page.layout = await assembleLayout(entry.id, entry.blocks);
  if (specs.formKey) page.specs = specs; // omit the section when no form applies

  // UGC aggregate (M24): only when the type accepts UGC and displays it publicly.
  const ugcConfig = resolveUgcConfig(type.config);
  if (ugcConfig) {
    // Through the same gate as the two public readers (#899), so the section is
    // omitted for the same reason and at the same moment they withhold theirs.
    const ugc = await ifDisplayed(ugcConfig, null, async () => {
      const [summary, breakdown, comments] = await Promise.all([
        ratingSummary(entry.id),
        ratingBreakdown(entry.id),
        countApprovedComments(entry.id, ugcConfig.maxDepth),
      ]);
      return {
        reviews: { average: summary.average, count: summary.count, breakdown },
        comments: { count: comments },
      };
    });
    // Absent, not empty — an operator who switched the surface off asked for it
    // not to be there, and an empty section is still a section.
    if (ugc) page.ugc = ugc;
  }

  // 🔴 M63 T63.3 AC 9 — a scheduled block's due moment must not be served past.
  //
  // The decision, with its reason: a SHORTER TTL where a schedule exists,
  // rather than a boundary baked into the cache key. A key carrying the next
  // boundary would mean every reader computes the same boundary to find the
  // same entry — so the boundary query happens on every READ instead of every
  // write, and a reader whose clock crossed it mid-request would miss the entry
  // its own write just made. Expiry is the mechanism the cache already has for
  // "this answer stops being true at a known moment", and using it means a
  // block due in ten minutes cannot be served for the hour the default allows.
  //
  // Read from the BLOCK ROWS rather than the assembled payload, deliberately:
  // the payload no longer contains the hidden block, so the moment it is due to
  // appear is exactly the moment that is not in it.
  const boundary = await nextBlockBoundary(entry.id, now);
  const ttlSeconds =
    boundary === null ? undefined : Math.ceil((boundary.getTime() - now.getTime()) / 1000);

  // Written under the SAME audience it was assembled for. Storing it under any
  // other would be the disclosure this key exists to prevent, committed by the
  // write rather than by the read.
  await setCachedPage(
    typeKey,
    slug,
    locale,
    JSON.stringify(page),
    deps.tokens(),
    audience,
    ttlSeconds,
  );
  return page;
}

/**
 * The referenced entries the payload embeds.
 *
 * Read off the assembled `reverse` sections rather than re-queried, so the set
 * cannot disagree with what the payload actually contains — a second
 * enumeration is a second thing that goes stale.
 */
function collectReferenceTargets(reverse: Record<string, ReverseListResult>): string[] {
  const ids: string[] = [];
  for (const relation of Object.values(reverse)) {
    for (const summary of relation.entries) ids.push(summary.id);
  }
  return ids;
}

/** The terms shown on the page, addressed the way a term write knows itself. */
function collectTermTokens(entry: PublicEntry): string[] {
  return entry.terms.map((term) => `${term.taxonomy}:${term.slug}`);
}

/** Every asset id resolved into a URL anywhere in the payload. */
function collectAssetIds(entry: PublicEntry): string[] {
  const found: string[] = [];
  walk(entry.fields, found);
  for (const block of entry.blocks) walk(block.fields, found);
  if (entry.seo.ogImage) found.push(entry.seo.ogImage);
  return found;
}

function walk(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, out, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  // A resolved media DTO carries its own id; a raw stored value carries
  // `assetId`. Both mean "this page shows that asset".
  if (typeof record.assetId === "string") out.push(record.assetId);
  if (typeof record.id === "string" && typeof record.mimeType === "string") {
    out.push(record.id);
    // A video's poster is shown on the page too (#1129), and its DTO carries no
    // `mimeType` of its own — so a deleted poster would otherwise leave every
    // page showing the video with a dead image.
    const poster = record.poster as { id?: unknown } | null | undefined;
    if (poster && typeof poster.id === "string") out.push(poster.id);
  }
  for (const nested of Object.values(record)) walk(nested, out, depth + 1);
}

/**
 * Invalidate every page that embedded this input (M46 T46.3b).
 *
 * THE invalidation entry point. There is no hook per input and nothing branches
 * on the kind: the assembler recorded what it read, and a write says what it
 * changed. A payload input added next year is invalidated by the line that
 * reads it, because reading and recording are the same call — which is the
 * property AC5 asks for and the reason a hook list was rejected.
 *
 * `hard` deletes the body instead of marking it stale. Reserved for a write
 * that REMOVES visibility — an unpublish, a delete — where serving the stale
 * body even once is a disclosure rather than a delay.
 *
 * Returns the fan-out, so one term change busting the whole site is a number
 * somebody can see rather than a mystery.
 */
export async function bustPageDependency(
  kind: PageDependencyKind,
  id: string,
  opts: { hard?: boolean } = {},
): Promise<number> {
  // The mode is a property of the INPUT, declared beside it, rather than a
  // decision each caller makes — so "does unapproving a review take effect now"
  // has one answer written down instead of one per call site. The bust and its
  // fan-out report are the kernel's index's, which the kernel's own inputs
  // reach without this module (M76 T76.2, #1319).
  const hard = opts.hard ?? invalidationModeFor(kind) === "hard";
  return bustDependency(kind, id, hard ? "hard" : "stale");
}

/**
 * Invalidate every composed page affected by a write to `entryId`:
 *   - the entry's own page,
 *   - pages of entries that REFERENCE it (incoming edges — they resolve its
 *     summary or inherit from it),
 *   - pages of entries it references (outgoing edges — their reverse lists
 *     include it).
 * Best-effort; a miss is bounded by the cache TTL.
 */
export async function bustContentPagesForEntry(entryId: string): Promise<void> {
  // Whatever named this entry while it was assembled — its own page, and every
  // page that embedded it as a reference. This is the derived half, and it
  // reaches pages the reference edges alone do not.
  //
  // Both are `hard` by declaration, which is what this function has always
  // meant: an entry write is narrow, and there is no stampede to protect
  // against. M46 does not get to turn every existing invalidation in the
  // codebase into a thirty-second delay on the way past.
  await bustPageDependency("entry", entryId);
  await bustPageDependency("reference", entryId);
  // The storefront's facet counts are an aggregate over entries (#1138). Here,
  // because this is the one call every entry write already makes: a product
  // made members-only stops being counted on the next request.
  await bustCatalogFacets();
  // F-367: …and so are the taxonomy tree's counts and a term page's list, which
  // are published-entry aggregates too. A publish, an unpublish, a delete or a
  // restore moves an entry in or out of them without touching a term, and only a
  // change of terms used to bust them.
  const classified = await termsForEntries([entryId]);
  await Promise.all(
    [...new Set(classified.map((row) => row.term.taxonomy.key))].map((key) => bustTaxonomy(key)),
  );

  const [incoming, outgoing] = await Promise.all([listIncoming(entryId), listOutgoing(entryId)]);
  const affected = new Set<string>([entryId]);
  for (const edge of incoming) affected.add(edge.fromEntryId);
  for (const edge of outgoing) affected.add(edge.toEntryId);

  const keys = await findEntryPageKeys([...affected]);
  // Bust the composed-page cache per (type, locale, slug) so no locale bleeds
  // (D2) — and per AUDIENCE, so no member is left holding an edited page until
  // the TTL (M48 T48.2c). Naming only the public key would invalidate the copy
  // most readers never see and leave every member's untouched.
  await bustAllAudiences(keys);
  // Same fan-out drives the frontend revalidation webhook (M16). No-op if unset.
  // (Per-locale revalidation paths are a follow-up; the webhook path is locale-less.)
  await enqueueRevalidation(keys.map((k) => ({ typeKey: k.typeKey, slug: k.slug })));
}
