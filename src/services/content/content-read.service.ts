import { Prisma } from "../../generated/prisma/client.js";
import { PUBLIC_VIEWER } from "../authz/visibility.js";
import {
  findContentTypeById,
  findContentTypeByKey,
} from "../../repositories/content/content-type.repository.js";
import {
  findEntriesByIds,
  findEntryByUrlEncode,
  findEntryBySlug,
  findAddressedEntrySummaries,
  findPublishedGroupIdBySlug,
  findPublishedGroupIdByUrlEncode,
  findReadableSisters,
  publishedEntryExists,
  listEntries,
  type EntryWithComposition,
  type AddressedEntrySummary,
  type PublicEntrySummary,
} from "../../repositories/content/entry.repository.js";
import { findFilteredPublishedEntryIds } from "../../repositories/content/content-query.repository.js";
import { buildSearchQuery } from "../../repositories/content/search-sql.js";
import {
  termIdsBySlugForType,
  termsForEntries,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import { compileFilters } from "./filters/registry.js";
import { allowedFilterFieldKeys } from "./filters/allowed-fields.js";
import { resolveFields } from "./entry-mappers.js";
import { resolveSeo } from "./seo/seo-resolve.js";
import { validateSeo } from "./seo/seo-validation.js";
import { entryPathsOf } from "../seo/entry-paths.js";
import { buildEntryJsonLd, hasEntryJsonLd } from "./seo/entry-jsonld.js";
import { priceAudience, resolvePriceForRead, toPublicPrice } from "../catalog/price.service.js";
import { priceInReaderLanguage } from "../catalog/campaign-badge.js";
import {
  ENTRY_VARIANTS_READ,
  type ReadEntryVariants,
} from "../../modules/content/public/entry-points.js";
import { decorated } from "../decoration/registry.js";
import { getSeoDefaults, type SeoDefaults } from "../settings/seo-settings.js";
import {
  collectMediaAssetIds,
  collectReferenceIds,
  resolveData,
  type PublicEntry,
  type PublicEntryPrice,
  type PublicEntryTermRef,
  type PublicLocaleRef,
  type PublicVariant,
} from "./content-view.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { localeDirection } from "../../i18n/locales.js";
import { AppError, BadRequestError, NotFoundError } from "../../utils/app-error.js";
import {
  resolveEntitlements,
  resolveHeldEntitlements,
  type HeldEntitlements,
  type ResolvedEntitlements,
} from "../membership/entitlement.service.js";
import {
  entitlementFingerprint,
  gateMode,
  blockDeclaration,
  hiddenFieldKeys,
  isVisibleDeclared,
  isVisible,
  readableEntrySql,
  requiredEntitlement,
  teaserSafeKeys,
  toTeaser,
  windowOpenedBetweenSql,
} from "../membership/content-gate.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import {
  inheritContext,
  resolveEffectiveData,
  type InheritContext,
} from "./content-inherit.service.js";
import { findAssetsByIds } from "../../repositories/media/asset.repository.js";
import { withPosters } from "../media/posters.js";
import { toAssetDto, type AssetDto } from "../../models/media/media-view.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import {
  publicEntryListContract,
  usesTrending,
} from "../../models/content/content-public.schemas.js";
import { getVisitConfig } from "../settings/engagement-settings.js";
import { saleWindowForEntry, toPublicSaleWindow } from "../inventory/sale-window.js";
import { CONTENT_ENGAGEMENT_INTERVAL_MS } from "../../config/constants.js";
import { resolveEngagement, type PublicEngagement } from "./engagement-read.service.js";
import { engagementConfigFor } from "../../models/content/content-relations.config.js";
import { withheldFromPublic } from "./entry-field-access.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/** Content's own part of `content.entry.readVariants`: it sells nothing in variants. */
const knowsNoVariants: ReadEntryVariants = () => Promise.resolve(null);

/** A resolved payload without the fields that name a read permission (F-053). */
function publicFieldsOnly(
  resolved: Record<string, unknown>,
  specs: ReturnType<typeof resolveFields>,
): Record<string, unknown> {
  for (const key of withheldFromPublic(specs)) delete resolved[key];
  return resolved;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Builds the public shape for one entry: resolves every REFERENCE (in the entry
 * and its blocks) to a summary in a single batch, then maps the ordered blocks.
 * `getType` is a memoized content-type loader shared across a request.
 */
/**
 * What an anonymous reader holds: nothing (M63 T63.3).
 *
 * `entitlements` is optional on this builder because a list read that gates
 * nothing does not pay to resolve them. A block gate still has to be answered
 * for that caller, and the right answer for "we did not ask who this is" is the
 * one an anonymous visitor gets — never "show everything", which would make the
 * gate depend on whether an unrelated caller happened to pass a parameter.
 */
const NO_ENTITLEMENTS: ResolvedEntitlements = {
  keys: new Set(),
  graceBoundary: null,
  inGrace: false,
};

/** Holds every entitlement: the reader of a preview, who is shown the page whole (F-389). */
class EveryKey extends Set<string> {
  override has(): boolean {
    return true;
  }
}
const PREVIEW_ENTITLEMENTS: ResolvedEntitlements = {
  keys: new EveryKey(),
  graceBoundary: null,
  inGrace: false,
};

/** What one entry's mapping must LOAD, worked out before anything is loaded. */
interface EntryNeeds {
  effective: Record<string, unknown>;
  targetIds: Set<string>;
  assetIds: Set<string>;
}

/** One page's needs, and the two batched loads that answer all of them. */
interface PreparedPage {
  needs: Map<string, EntryNeeds>;
  summaries: Map<string, PublicEntrySummary>;
  assets: Map<string, AssetDto>;
  /** Where the entries, and those they point at, live on the site, by id. */
  paths: ReadonlyMap<string, string>;
}

/**
 * The reference and asset ids one entry will need, and its effective data.
 *
 * Split out of `buildPublicEntry` so a list can ask every row what it needs
 * BEFORE loading anything, and then load it all in two queries (#1140). The
 * inheritance context is shared across the page for the same reason: twenty
 * children of one inherited parent read that parent once.
 */
async function entryNeeds(
  entry: EntryWithComposition,
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
  seoDefaults: SeoDefaults,
  inherit: InheritContext = inheritFor(getType),
): Promise<EntryNeeds> {
  const entryType = await getType(entry.contentTypeId);

  // If this type inherits (config.inheritsFrom), the effective field data is the
  // parent's effective data with this entry's overrides applied — published-only
  // so a draft parent never leaks. Types that don't inherit get their own data.
  const effective = await resolveEffectiveData(
    { id: entry.id, contentTypeId: entry.contentTypeId, status: entry.status, data: entry.data },
    inherit,
  );

  // References come from both the entry's own edges (which also cover its blocks)
  // and any REFERENCE ids pulled in through inheritance.
  const targetIds = new Set(entry.outgoingRefs.map((r) => r.toEntryId));
  if (entryType) collectReferenceIds(resolveFields(entryType), effective, targetIds);

  // Every media asset referenced by the entry and by its blocks.
  const assetIds = new Set<string>();
  if (entryType) collectMediaAssetIds(resolveFields(entryType), effective, assetIds);
  for (const block of entry.blocks) {
    const blockType = await getType(block.blockTypeId);
    if (blockType) collectMediaAssetIds(resolveFields(blockType), asRecord(block.data), assetIds);
  }
  // The OG image (per-entry or the site default) is an asset id too — collected
  // here so it resolves to a proxied URL in the same query.
  const ogImageId = validateSeo(entry.seo).value?.ogImage ?? seoDefaults.defaultOgImage ?? null;
  if (ogImageId) assetIds.add(ogImageId);

  return { effective, targetIds, assetIds };
}

/**
 * An inheritance context that shares the read's own content-type loader.
 *
 * Its own cache is for the parent ENTRIES it walks; the types it asks for are
 * the ones the read has already loaded (#1141).
 */
function inheritFor(
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
): InheritContext {
  const base = inheritContext({ publishedOnly: true });
  return { getType, getEntry: base.getEntry };
}

/** The summaries as an answer carries them: the address columns stay behind. */
function summaryMap(rows: AddressedEntrySummary[]): Map<string, PublicEntrySummary> {
  return new Map(rows.map(({ id, type, slug, title }) => [id, { id, type, slug, title }]));
}

/**
 * The addresses the JSON-LD of `entries` states, their own and those of the
 * entries they point at, as the canonical and the sitemap state them. No read,
 * unless a type among them composes its addresses out of ancestors; and
 * nothing at all for entries no JSON-LD is written for.
 */
async function statedPaths(
  entries: readonly EntryWithComposition[],
  targets: readonly AddressedEntrySummary[],
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
): Promise<ReadonlyMap<string, string>> {
  const described = [];
  for (const entry of entries) {
    const type = await getType(entry.contentTypeId);
    if (!type || !hasEntryJsonLd(type.key)) continue;
    const { id, slug, seo, path, contentTypeId } = entry;
    const contentType = { key: type.key, config: type.config };
    described.push({ id, slug, seo, path, contentTypeId, contentType });
  }
  if (described.length === 0) return new Map();
  return entryPathsOf([
    ...described,
    ...targets.map(({ id, slug, seo, path, contentTypeId, type, config }) => ({
      ...{ id, slug, seo, path, contentTypeId },
      contentType: { key: type, config },
    })),
  ]);
}

/**
 * What a description may be made of when nobody wrote one: the fields that hold
 * prose. A choice's value, a date or an address is a string too, and
 * `in_stock` is no description of a page; nor is one word of a text field,
 * which is a stock code or a name.
 */
function proseOf(
  fields: Record<string, unknown>,
  specs: ReturnType<typeof resolveFields>,
): Record<string, unknown> {
  const prose = new Set(specs.filter(({ type }) => PROSE.has(type)).map(({ key }) => key));
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) => prose.has(key) && typeof value === "string" && /\S\s+\S/.test(value),
    ),
  );
}
const PROSE: ReadonlySet<string> = new Set(["TEXT", "TEXTAREA", "RICHTEXT"]);

async function assetMap(ids: string[], baseUrl: string): Promise<Map<string, AssetDto>> {
  if (ids.length === 0) return new Map();
  const rows = await withPosters(await findAssetsByIds(ids));
  return new Map(rows.map((asset) => [asset.id, toAssetDto(asset, baseUrl)]));
}

/**
 * Everything one PAGE of entries needs, in two queries rather than two per row.
 */
async function preparePage(
  entries: readonly EntryWithComposition[],
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
  seoDefaults: SeoDefaults,
  baseUrl: string,
  gate: EntryReaderGate,
): Promise<PreparedPage> {
  const inherit = inheritFor(getType);
  const needs = new Map<string, EntryNeeds>(
    await Promise.all(
      entries.map(
        async (entry) =>
          [entry.id, await entryNeeds(entry, getType, seoDefaults, inherit)] as const,
      ),
    ),
  );
  const targetIds = new Set<string>();
  const assetIds = new Set<string>();
  for (const need of needs.values()) {
    for (const id of need.targetIds) targetIds.add(id);
    for (const id of need.assetIds) assetIds.add(id);
  }
  const targets = await findAddressedEntrySummaries([...targetIds], gate.sql("e"));
  return {
    needs,
    summaries: summaryMap(targets),
    assets: await assetMap([...assetIds], baseUrl),
    paths: await statedPaths(entries, targets, getType),
  };
}

async function buildPublicEntry(
  entry: EntryWithComposition,
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
  baseUrl: string,
  seoDefaults: SeoDefaults,
  webUrl: string,
  terms: PublicEntryTermRef[] = [],
  availableLocales: PublicLocaleRef[] = [],
  // A price costs one query, so only the single-entry reads ask for it; a list
  // resolves its prices in one batched pass instead (M29 T29.9 AC9).
  priceOptions: {
    withPrice?: boolean;
    currency?: string | null;
    userId?: string | null;
    /** The reader's language for a campaign badge (#1118); the entry's when unset. */
    badgeLocale?: string;
  } = {},
  // Resolved for the whole page in one query before the mapping starts (M44
  // T44.1c) — never here, which would be one aggregate per row.
  engagement: PublicEngagement = zeroEngagement(),
  /**
   * The reader's entitlements, for FIELD-level gating (M48 T48.2b AC3).
   *
   * A members-only gallery on an otherwise public page: the entry is readable
   * and the field is absent. Passed in already-resolved rather than resolved
   * here, so a list of fifty costs one resolution.
   */
  entitlements?: ResolvedEntitlements,
  /**
   * What the whole page has already loaded (#1140).
   *
   * Everything this function batches, it batches for ONE entry — so a list
   * mapping twenty rows paid one reference query and one asset query per row,
   * against `GET /content/product`'s 2 000 TOASTed documents: 90 queries for a
   * page of twenty, and the saved search that replays the same read at 253 ms
   * p95. A list resolves them once for the page and passes them here, the way
   * it already does for prices, engagement, terms and entitlements. A single
   * read passes nothing and loads its own, as before.
   */
  page?: PreparedPage,
  /** The moment the blocks' own schedules are judged at: now, unless a preview asks for another (F-389). */
  at?: Date,
  /**
   * Who may be told the entries this one points at (#336). A reference is shown
   * as the target's title and slug, so a target the reader may not open is left
   * unresolved, as a draft is. A caller that names nobody asks for a guest.
   */
  gate: EntryReaderGate = GUEST_GATE,
): Promise<PublicEntry> {
  const entryType = await getType(entry.contentTypeId);
  const { effective, targetIds, assetIds } =
    page?.needs.get(entry.id) ?? (await entryNeeds(entry, getType, seoDefaults));

  // Both maps may be the whole PAGE's — every lookup below is by id, so ids
  // belonging to another row are never reached.
  const targets = page ? [] : await findAddressedEntrySummaries([...targetIds], gate.sql("e"));
  const summaries = page?.summaries ?? summaryMap(targets);
  const paths = page?.paths ?? (await statedPaths([entry], targets, getType));
  const assets = page?.assets ?? (await assetMap([...assetIds], baseUrl));

  // 🔒 Field-level gating. Stripped from the RESOLVED payload rather than
  // filtered out of the field list, so a gated field cannot reappear through
  // any of the other things `resolveData` derives from it — a media URL, a
  // reference summary, a search excerpt.
  const gatedKeys = entitlements
    ? hiddenFieldKeys(entryType ? resolveFields(entryType) : [], entitlements)
    : [];

  const fields = entryType
    ? resolveData(resolveFields(entryType), effective, summaries, assets, {
        typeKey: entryType.key,
        slug: entry.slug,
        baseUrl,
      })
    : effective;

  // …and removed. `delete` on the resolved object rather than a filtered copy,
  // because `resolveSeo` below reads `fields`, and a gated field must not reach
  // the SEO payload either — a members-only gallery whose first image became
  // the page's og:image would be the gate undone in the one place nobody looks.
  for (const key of gatedKeys) delete fields[key];
  // 🔒 …and a field that names a READ PERMISSION (M58 T58.3) is an operators'
  // field: the public reader holds no permission, so it never reaches here
  // (F-053). The panel's serialiser withheld it; the public one did not.
  if (entryType) {
    for (const key of withheldFromPublic(resolveFields(entryType))) {
      delete fields[key];
    }
  }

  // 🔒 Block-level gating and scheduling (M63 T63.3, #475).
  //
  // A refused block is skipped ENTIRELY — not resolved and dropped later, not
  // returned with a flag for the panel to respect. A gate that ships the
  // payload is not a gate (AC 5), and this is also the cheapest place: nothing
  // is resolved for a block nobody may see.
  //
  // It is skipped here rather than in the layout assembler because the flat
  // `blocks` list and the `layout` tree must not be able to disagree —
  // `assembleLayout` arranges these same objects and drops any id it was not
  // given, so a hidden container takes its nested rows with it (AC 8) and
  // leaves no hole (AC 4).
  const now = at ?? new Date();
  const reader = entitlements ?? NO_ENTITLEMENTS;

  // 🔴 AC 8 — a child inside a hidden container is hidden with it.
  //
  // Computed as a CLOSURE over the parentage rather than left to the layout
  // assembler. The assembler drops a hidden container and its nested rows go
  // with it, which is why the `layout` tree looked right — but the flat
  // `blocks` list is a second surface, and the child was still in it. A block
  // absent from the page and present in the payload beside it is the gate not
  // holding, and it is the exact failure the task names.
  //
  // One step, because nesting is capped at one (T46.1b): a block's column
  // belongs to a row, and a row inside a container names it.
  const hiddenContainers = new Set(
    entry.blocks
      .filter((block) => !isVisibleDeclared(blockDeclaration(block), reader, now))
      .map((block) => block.id),
  );

  const blocks = [];
  for (const block of entry.blocks) {
    if (hiddenContainers.has(block.id)) continue;
    const parent = block.column?.row.parentBlockId ?? null;
    if (parent !== null && hiddenContainers.has(parent)) continue;
    const blockType = await getType(block.blockTypeId);
    blocks.push({
      id: block.id,
      type: blockType?.key ?? "unknown",
      fields: blockType
        ? publicFieldsOnly(
            resolveData(resolveFields(blockType), asRecord(block.data), summaries, assets),
            resolveFields(blockType),
          )
        : asRecord(block.data),
    });
  }

  const seo = resolveSeo(
    {
      title: entry.title,
      seo: entry.seo,
      fields: proseOf(fields, entryType ? resolveFields(entryType) : []),
    },
    seoDefaults,
  );
  // Resolve the chosen OG image asset id to its absolute URL (null if the asset
  // is gone — never a broken link).
  seo.ogImageUrl = seo.ogImage ? (assets.get(seo.ogImage)?.url ?? null) : null;
  const price =
    priceOptions.withPrice && entryType
      ? await priceInReaderLanguage(
          await resolvePriceForRead(
            entryType.key,
            { id: entry.id, data: asRecord(entry.data) },
            priceOptions.currency ?? null,
            priceOptions.userId ?? null,
          ),
          priceOptions.badgeLocale ?? entry.locale,
        )
      : null;

  // The sale window (M55 T55.8 AC5), resolved exactly when a PRICE was.
  //
  // Two conditions in one, and both matter. A listing does not spend the query
  // — it resolves its prices in one batched pass and says nothing about
  // seasons. And a thing with no price is not a thing anyone can buy, so an
  // article's page must not carry a window, must not pay for one, and must go
  // on serving byte-identical to what it served before this column existed.
  // The composed-page contract caught exactly that.
  const saleWindow = price ? await saleWindowForEntry(entry.id) : null;

  // Its options and variants (M79 T79.6), asked exactly when a price was, for
  // the reason the sale window is: a listing prices its page in one pass, and
  // an article has nothing to choose. `null` for a product without variants.
  const variants =
    price && entryType
      ? await decorated(
          ENTRY_VARIANTS_READ,
          knowsNoVariants,
        )({
          entry: { id: entry.id, data: asRecord(entry.data) },
          type: entryType,
          currency: priceOptions.currency ?? null,
          userId: priceOptions.userId ?? null,
          locale: priceOptions.badgeLocale ?? entry.locale,
          baseUrl,
        })
      : null;

  seo.jsonLd = buildEntryJsonLd({
    typeKey: entryType?.key ?? "",
    id: entry.id,
    slug: entry.slug,
    title: entry.title,
    fields,
    seo,
    paths,
    homeLabel: () =>
      resolveMessage("content.breadcrumb_home", priceOptions.badgeLocale ?? entry.locale),
    publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    webUrl,
    siteName: seoDefaults.defaultTitle,
    ...(price ? { price: toPublicPrice(price) } : {}),
    ...(variants && variants.variants.length > 0
      ? { variants: variants.variants, variesBy: variants.options }
      : {}),
  });

  return {
    id: entry.id,
    type: entryType?.key ?? "",
    slug: entry.slug,
    urlEncode: entry.urlEncode,
    locale: entry.locale,
    title: entry.title,
    fields,
    blocks,
    terms,
    availableLocales,
    seo,
    publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    // The row's own last write, which a sitemap's `lastmod` and an article's
    // "updated on" read. A field it inherits from a parent is the parent's
    // write and does not move it, as it does not move the row.
    updatedAt: entry.updatedAt.toISOString(),
    price: price ? toPublicPrice(price) : null,
    ...(price ? headlineOf(toPublicPrice(price), variants?.variants ?? []) : {}),
    // ABSENT where it was not resolved — a listing, or anything with no price
    // — rather than present as null. Every payload that had no window before
    // this column existed therefore serves byte-identically, which is what the
    // composed-page contract and the one-of-one golden master are for. An
    // absent key and a resolved `{ open: false }` are different answers, and a
    // storefront that could not tell them apart would grey out a buy button on
    // every card it had not asked about.
    ...(saleWindow ? { saleWindow: toPublicSaleWindow(saleWindow) } : {}),
    // ABSENT for a product without variants, for the same reason.
    ...(variants && variants.variants.length > 0
      ? { options: variants.options, variants: variants.variants }
      : {}),
    // ABSENT unless a cap is set, so an uncapped product serves as it did.
    ...(variants?.maxPerOrder != null ? { maxPerOrder: variants.maxPerOrder } : {}),
    engagement,
  };
}

/**
 * The price a product is shown "from": the cheapest of its variants on sale, the
 * first of equal ones in display order, or its own where none is priced. The
 * card's rule (`priceFromOf` in the catalogue's read), over the same prices.
 */
function headlineOf(own: PublicEntryPrice, variants: readonly PublicVariant[]) {
  const priced = variants.flatMap(({ price }) => (price ? [price] : []));
  const cheapest = priced.reduce<PublicEntryPrice | null>(
    (least, price) => (least === null || price.amountMinor < least.amountMinor ? price : least),
    null,
  );
  return {
    priceFrom: cheapest ?? own,
    pricesVary: new Set(priced.map((price) => price.amountMinor)).size > 1,
  };
}

/**
 * The engagement block for an entry nothing has been resolved for.
 *
 * Zeroes rather than an omitted key: a storefront reading `engagement.views`
 * should get a number on every entry, and a surface that has not resolved the
 * figures (a preview, a singleton) says "none recorded" rather than making the
 * caller handle a missing branch.
 */
function zeroEngagement(): PublicEngagement {
  const none = { thisLocale: 0, translationGroup: 0 };
  return {
    views: none,
    // `null`, not the real date: this block says "no figures were resolved
    // here", and a filtering date attached to zeroes would qualify a
    // measurement that was never taken.
    botFilteringSince: null,
    reactions: { up: none, down: none, mine: null },
    favourites: { ...none, mine: null },
  };
}

/**
 * Resolve the engagement block for one entry.
 *
 * `viewerId` is the SAME argument the price resolution already takes, threaded
 * one field further rather than plumbed a second time: "who is asking" is one
 * fact about a request, and two answers to it would eventually disagree.
 */
async function engagementFor(
  entry: EntryWithComposition,
  viewerId: string | null,
): Promise<PublicEngagement> {
  const resolved = await resolveEngagement(
    [
      {
        id: entry.id,
        translationGroupId: entry.translationGroupId,
        organizationId: entry.organizationId,
        viewCount: entry.viewCount,
        likeCount: entry.likeCount,
        dislikeCount: entry.dislikeCount,
      },
    ],
    viewerId,
  );
  return resolved.get(entry.id) ?? zeroEngagement();
}

/**
 * The locales an entry's content is published in — the storefront language
 * switcher + the honest 404 payload (D2/D6). One indexed query on the group.
 */
async function resolveAvailableLocales(
  translationGroupId: string,
  /** Only what this reader may open: a gated sister's slug is not named (#336). */
  gate: EntryReaderGate,
): Promise<PublicLocaleRef[]> {
  const sisters = await findReadableSisters(translationGroupId, gate.sql("e"));
  return sisters.map((s) => ({
    locale: s.locale,
    slug: s.slug,
    urlEncode: s.urlEncode,
    direction: localeDirection(s.locale),
  }));
}

/**
 * A missing-locale read is NOT served in another language (D2): if the content
 * exists in other locales, throw a 404 carrying `availableLocales` so the front
 * can offer a switch; otherwise a plain 404. `groupId` is looked up from any
 * published sister sharing the requested address.
 */
/**
 * On a storefront, another shop's entry is not there (#1106).
 *
 * The same 404 as a slug that does not exist. A slug is unique across the
 * instance, so the entry found is the only one it could be, and "it exists,
 * but in another shop" is not something a shop's visitor is told.
 */
function assertInStorefront(entry: { organizationId: string }, storefront: string | null): void {
  if (storefront && entry.organizationId !== storefront) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
}

async function notFoundInLocale(groupId: string | null, userId: string | null): Promise<never> {
  const availableLocales = groupId
    ? await resolveAvailableLocales(groupId, await entryReaderGate(userId))
    : [];
  if (availableLocales.length > 0) {
    throw new AppError(
      404,
      ERROR_CODES.NOT_FOUND,
      "Not available in this locale.",
      { availableLocales },
      "content.locale_not_available",
    );
  }
  throw new NotFoundError({ messageKey: "content.not_found" });
}

/** Batch-resolve entry→terms (taxonomy key + name + slug) with no N+1. */
async function resolveEntryTerms(entryIds: string[]): Promise<Map<string, PublicEntryTermRef[]>> {
  const rows = await termsForEntries(entryIds);
  const byEntry = new Map<string, PublicEntryTermRef[]>();
  for (const row of rows) {
    const list = byEntry.get(row.entryId) ?? [];
    list.push({ taxonomy: row.term.taxonomy.key, name: row.term.name, slug: row.term.slug });
    byEntry.set(row.entryId, list);
  }
  return byEntry;
}

/**
 * A per-request memoized content-type loader (avoids re-fetching a block type).
 *
 * 🔴 It caches the PROMISE, not the resolved value (#1140). Caching the value
 * memoizes nothing for callers that arrive while the first read is in flight,
 * and a list maps its whole page concurrently: twenty rows of one type asked
 * for that one type twenty times, on every public list read there is. The
 * cache was written for a block type fetched twice in sequence, where the
 * difference does not show.
 */
function typeLoader(seed?: ContentTypeWithFields | null) {
  const cache = new Map<string, Promise<ContentTypeWithFields | null>>();
  // The caller usually resolved the type BY KEY before it got here — three
  // queries, since a type carries its fields and their definitions — and then
  // this loader asked for the same type again by id, and the inheritance
  // context a third time (#1141). Seeding it is what makes one read one load.
  if (seed) cache.set(seed.id, Promise.resolve(seed));
  return async (id: string): Promise<ContentTypeWithFields | null> => {
    let pending = cache.get(id);
    if (!pending) {
      pending = findContentTypeById(id);
      cache.set(id, pending);
    }
    return (await pending) ?? null;
  };
}

/**
 * The read gate on its own, without composing anything (M66 T66.1 AC 8).
 *
 * 🔴 The SAME three refusals `getPublishedEntry` makes, in the same order, so
 * there is one answer to "may this caller read this entry" rather than two that
 * drift. A caller that only needs the verdict — the depth beacon — must not
 * have to build the whole payload to get it, and must not be tempted to write
 * a cheaper check that is subtly more permissive.
 *
 * A refused reader gets `content.not_found` whether the entry is missing,
 * unpublished or gated: for a beacon there is no teaser to offer, and telling
 * the difference apart would be a way to learn that something exists.
 */
export async function assertReadableEntry(
  typeKey: string,
  slug: string,
  locale: string,
  userId: string | null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
): Promise<{ id: string; locale: string }> {
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  const entry = await findReadableEntry(type.id, slug, locale, { userId, storefront });
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });
  return { id: entry.id, locale: entry.locale };
}

export async function getPublishedEntry(
  typeKey: string,
  slug: string,
  requestedLocale?: string,
  baseUrl = "",
  webUrl = "",
  currency: string | null = null,
  userId: string | null = null,
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * Another shop's entry is the same 404 as a slug that does not exist.
   */
  storefront: string | null = null,
  /**
   * The reader's language for a campaign badge (#1118) — the entry's own
   * unless the caller looks the row up in one language and serves another
   * reader, as the product detail does.
   */
  requestedBadgeLocale?: string,
  /**
   * The answer is kept for other readers too (#336): leave out what is the
   * reader's alone, their own reaction and favourite (`mine: null`).
   */
  shared = false,
): Promise<PublicEntry> {
  // The language the caller named, else the instance's own (F-257).
  const locale = await localeOrDefault(requestedLocale);
  const badgeLocale = requestedBadgeLocale ?? locale;
  const type = await findContentTypeByKey(typeKey);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const entry = await findEntryBySlug(type.id, slug, locale, { publishedOnly: true });
  if (!entry) {
    // D2: never serve another locale — 404 with the availability list instead.
    return notFoundInLocale(await findPublishedGroupIdBySlug(type.id, slug, storefront), userId);
  }
  assertInStorefront(entry, storefront);
  // 🔒 M48 T48.2b/T48.2c. A refused reader gets a TEASER when the entry asks
  // for one, and otherwise the SAME 404 as a slug that does not exist (AC7,
  // AC2). `absent` is the default: a teaser is an opt-in disclosure, and
  // defaulting to it would turn every gate added later into one nobody chose.
  const gate = await entryReaderGate(userId);
  const entitlements = gate.heldFrom(entry.organizationId);
  if (!isVisible(entry, entitlements)) {
    if (gateMode(entry) !== "teaser") {
      throw new NotFoundError({ messageKey: "content.not_found" });
    }
    return buildTeaser(entry, typeLoader(type), baseUrl, await getSeoDefaults(), webUrl);
  }
  const terms = await resolveEntryTerms([entry.id]);
  return buildPublicEntry(
    entry,
    typeLoader(type),
    baseUrl,
    await getSeoDefaults(),
    webUrl,
    terms.get(entry.id) ?? [],
    await resolveAvailableLocales(entry.translationGroupId, gate),
    { withPrice: true, currency, userId, badgeLocale },
    await engagementFor(entry, shared ? null : userId),
    entitlements,
    undefined,
    undefined,
    gate,
  );
}

/**
 * Public read by the entry's url-key (D5) within a locale. Same D2 contract as
 * `getPublishedEntry`: a missing locale is a 404 + `availableLocales`, never a
 * cross-locale swap.
 */
export async function getPublishedEntryByUrl(
  typeKey: string,
  urlEncode: string,
  requestedLocale?: string,
  baseUrl = "",
  webUrl = "",
  currency: string | null = null,
  userId: string | null = null,
  /** As for {@link getPublishedEntry} (#1106). */
  storefront: string | null = null,
): Promise<PublicEntry> {
  const locale = await localeOrDefault(requestedLocale);
  const type = await findContentTypeByKey(typeKey);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const entry = await findEntryByUrlEncode(type.id, urlEncode, locale, { publishedOnly: true });
  if (!entry) {
    return notFoundInLocale(
      await findPublishedGroupIdByUrlEncode(type.id, urlEncode, storefront),
      userId,
    );
  }
  assertInStorefront(entry, storefront);
  // 🔒 The same gate as the slug read above — the two are one surface with two
  // addresses, and a gate on one of them is a gate with a way round it.
  const gate = await entryReaderGate(userId);
  const entitlements = gate.heldFrom(entry.organizationId);
  if (!isVisible(entry, entitlements)) {
    // The teaser, as the slug read gives it (F-397).
    if (gateMode(entry) !== "teaser") {
      throw new NotFoundError({ messageKey: "content.not_found" });
    }
    return buildTeaser(entry, typeLoader(type), baseUrl, await getSeoDefaults(), webUrl);
  }
  const terms = await resolveEntryTerms([entry.id]);
  return buildPublicEntry(
    entry,
    typeLoader(type),
    baseUrl,
    await getSeoDefaults(),
    webUrl,
    terms.get(entry.id) ?? [],
    await resolveAvailableLocales(entry.translationGroupId, gate),
    { withPrice: true, currency, userId },
    await engagementFor(entry, userId),
    entitlements,
    undefined,
    undefined,
    gate,
  );
}

/**
 * The public shape for an entry of ANY status (M16 preview) — same composition as
 * `getPublishedEntry` but not published-gated. Only for the token-guarded preview
 * endpoint; never on a public read path. Soft-deleted entries still 404.
 */
export async function getEntryForPreview(
  typeKey: string,
  slug: string,
  requestedLocale?: string,
  baseUrl = "",
  webUrl = "",
  currency: string | null = null,
  userId: string | null = null,
  /** The moment the page is shown as of: its blocks' schedules are judged then, not now (F-389). */
  at?: Date,
): Promise<PublicEntry> {
  const locale = await localeOrDefault(requestedLocale);
  const type = await findContentTypeByKey(typeKey);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const entry = await findEntryBySlug(type.id, slug, locale, { publishedOnly: false });
  if (!entry) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const terms = await resolveEntryTerms([entry.id]);
  // 🔒 DELIBERATELY NOT entitlement-gated (M48 T48.2b), and it is the one read
  // path here that is not.
  //
  // A preview exists to show an entry as it WILL be, to somebody holding a
  // preview token for it — an editor who is very often not a member of anything
  // and must still be able to check the members-only gallery they just added.
  // Gating it would make the feature unable to preview exactly the content it
  // most needs to.
  //
  // What makes that safe is the token: this path is unreachable without one,
  // the token is per-entry and revocable (M46 T46.3c), and it already shows
  // UNPUBLISHED content — so it is a wider grant than any entitlement, granted
  // deliberately, rather than a gate somebody forgot.
  //
  // So the page is read with every entitlement (F-389): a block behind a membership, or
  // waiting for its start, is part of what the editor is about to publish, and a preview
  // without it previews a different page. `at` shows the page as of a later moment.
  return buildPublicEntry(
    entry,
    typeLoader(type),
    baseUrl,
    await getSeoDefaults(),
    webUrl,
    terms.get(entry.id) ?? [],
    await resolveAvailableLocales(entry.translationGroupId, PREVIEW_GATE),
    { withPrice: true, currency, userId },
    await engagementFor(entry, userId),
    PREVIEW_ENTITLEMENTS,
    undefined,
    at,
    PREVIEW_GATE,
  );
}

export async function getPublishedSingleton(
  key: string,
  baseUrl = "",
  webUrl = "",
  currency: string | null = null,
  userId: string | null = null,
  /**
   * The storefront's organisation, or null for the whole instance (#1106). On a
   * storefront, the singleton is that shop's: its own "about" page, not the
   * first one anybody published.
   */
  storefront: string | null = null,
  /** The language asked for: a translated header or footer (F-395). Unset, the instance's own. */
  requestedLocale?: string,
): Promise<PublicEntry> {
  const locale = await localeOrDefault(requestedLocale);
  const type = await findContentTypeByKey(key);
  if (!type || type.kind !== "SINGLETON") {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const { items } = await listEntries({
    contentTypeId: type.id,
    status: "PUBLISHED",
    take: 1,
    viewer: PUBLIC_VIEWER,
    filter: { locale, ...(storefront ? { organizationId: storefront } : {}) },
  });
  const entry = items[0];
  if (!entry) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  // 🔒 A singleton is a read path like any other (M48 T48.2b AC1). It is one
  // entry rather than a list, which is exactly why it is easy to leave out of
  // "every read path" — so it is named here rather than inherited.
  const gate = await entryReaderGate(userId);
  const entitlements = gate.heldFrom(entry.organizationId);
  if (!isVisible(entry, entitlements)) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  const terms = await resolveEntryTerms([entry.id]);
  return buildPublicEntry(
    entry,
    typeLoader(type),
    baseUrl,
    await getSeoDefaults(),
    webUrl,
    terms.get(entry.id) ?? [],
    await resolveAvailableLocales(entry.translationGroupId, gate),
    { withPrice: true, currency, userId },
    await engagementFor(entry, userId),
    entitlements,
    undefined,
    undefined,
    gate,
  );
}

export interface PublicListResult {
  entries: PublicEntry[];
  total: number;
  page: number;
  pageSize: number;
  /** What the trending ranking rests on, when that is what was asked for (M55 T55.6). */
  trending?: TrendingMeta;
}

/** The window, the basis and the age of a trending ranking (T55.6 AC4, AC5). */
export interface TrendingMeta {
  windowDays: number;
  basis: "human" | "mixed";
  computedAt: string | null;
  maxStalenessMinutes: number;
}

/**
 * What the listing says about its own scores.
 *
 * `computedAt` is the OLDEST of the rows actually returned, not the newest and
 * not the sweep's own clock: the age of a ranking is the age of the stalest
 * thing in it. `basis` is `mixed` if ANY row on the page rests on a day
 * recorded before crawler classification existed — the same fail-closed
 * direction T55.2b's null takes, because a page that is part-measured is not a
 * measured page.
 */
function trendingMetaFor(items: readonly EntryWithComposition[], windowDays: number): TrendingMeta {
  let oldest: Date | null = null;
  let mixed = false;
  for (const item of items) {
    if (item.trendingBasis !== "human") mixed = true;
    const at = item.trendingComputedAt;
    if (at && (!oldest || at < oldest)) oldest = at;
  }
  return {
    windowDays,
    basis: mixed ? "mixed" : "human",
    computedAt: oldest ? oldest.toISOString() : null,
    maxStalenessMinutes: Math.round(CONTENT_ENGAGEMENT_INTERVAL_MS / 60_000),
  };
}

export async function listPublishedEntries(
  typeKey: string,
  opts: {
    page?: number;
    pageSize?: number;
    /**
     * The `fields` predicate tree — a JSON string off the wire, or the tree
     * itself from a stored saved search (#933).
     *
     * Typed `string` alone until now, so the controller running a saved search
     * forwarded it only `typeof … === "string"` and passed `undefined` for
     * every structured tree — the exact form the body schema documents. That
     * was the second half of the defect and the dangerous half: repairing only
     * the compile would have turned a 400 into a silently UNFILTERED list,
     * which is worse than the refusal it replaced. `parse` already accepted
     * both shapes; only this signature did not.
     */
    filter?: string | Record<string, unknown>;
    terms?: string;
    termMode?: "and" | "or";
    includeSubtree?: boolean;
    q?: string;
    locale?: string;
    /** A `publicEntryListContract` alias, `-` prefixed for descending (M55 T55.6). */
    sort?: string;
    ids?: string;
    notIds?: string;
    /** The signed-in caller, when there is one — decides whether `engagement.reactions.mine` is answered. */
    viewerId?: string | null;
    /** Whether the caller is the panel, which may use non-public filters (T44.6d). */
    admin?: boolean;
    /**
     * Only the rows written in this language (F-053). Not a wire parameter: an
     * internal reader that shows one language — the account's home page — narrows
     * here, in the query, so `total` agrees. The wire `locale` above does the same
     * when it is given (F-394).
     */
    onlyLocale?: string;
  } = {},
  baseUrl = "",
  webUrl = "",
  userId: string | null = null,
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * Applied in the query, never to the page afterwards, so `total`
   * counts the same shop's rows the page shows.
   */
  storefront: string | null = null,
): Promise<PublicListResult> {
  const type = await findContentTypeByKey(typeKey);
  if (!type) {
    throw new NotFoundError({ messageKey: "content.not_found" });
  }
  // The contract resolves the order and the id set, and refuses an unrecognised
  // `sort` naming the values it does accept (T55.6 AC9, AC11). One `where` for
  // the rows and the count, as everywhere else it is adopted.
  const {
    orderBy: contractOrder,
    where: contractWhere,
    page: { page, pageSize, skip },
  } = publicEntryListContract.resolve(opts);
  const trending = usesTrending(opts.sort);
  // Popular-first needs a second tiebreak the contract cannot express: two
  // entries read the same number of times are ordered by the newer one, and
  // only then by id. Without it a page boundary between equal scores is stable
  // but arbitrary, and a quiet catalogue has a great many equal scores.
  const orderBy = trending
    ? [contractOrder[0]!, { publishedAt: "desc" as const }, ...contractOrder.slice(1)]
    : contractOrder;
  // No score is ABSENT from the ranking, never a zero at the bottom (AC6). In
  // the `where`, so `total` counts the same rows the page shows.
  const ranked = trending ? { ...contractWhere, trendingScore: { not: null } } : contractWhere;
  // A `locale` the caller asked for scopes the whole list, rows and `total`, not only `q` (F-394).
  const wanted = opts.onlyLocale ?? opts.locale;
  const inLocale = wanted ? { ...ranked, locale: { in: [wanted] } } : ranked;
  const getType = typeLoader(type);

  // Through the registry (M44 T44.6b), which is what refuses a filter this
  // surface or this content type does not offer — and refuses an admin-only one
  // to a public caller, which is the data-exposure boundary T44.6d names. The
  // compiler behind the `fields` filter is unchanged: same operator whitelist,
  // same bounds, same bind parameters, still checked against the type's own
  // declared field keys.
  // 🔒 M48 T48.2b. Resolved ONCE for the whole page — this is what makes gating
  // a listing one resolution and N comparisons rather than N resolutions
  // (T48.2a AC4). Applied inside the query below, never after it, dates included
  // (#336), and each row by what the reader holds from ITS organisation: a
  // content type is instance-wide, its entries are not.
  const gate = await entryReaderGate(userId);

  // Compile the AND/OR filter (if any) against this type's declared field keys.
  //
  // 🔒 M58 T58.3 AC 8 — MINUS the fields this caller may not read. A filter on
  // an unreadable field turns "absent from the response" into "recoverable in
  // thirty requests": the caller cannot see the value, but they can ask whether
  // it is greater than X and binary-search it out. Excluding the key here means
  // the compiler refuses it as an unknown field, which is also the right answer
  // for a caller who should not learn that it exists.
  //
  // The public reader holds nothing, so any field naming a read permission is
  // unfilterable publicly. That is the fail-closed direction.
  // This path resolves no admin identity — `opts.admin` says the PANEL is
  // asking, not who — so it answers with the public reader's access, which
  // holds nothing. Any field naming a read permission is therefore outside the
  // filter vocabulary here, for everybody. That is a functional restriction on
  // an operator and a disclosure boundary for everyone else, and only one of
  // those is a defect. When a field-filtered list is built for the panel, it
  // threads the actor's real access into this same line and nothing else moves.
  const filterSql = compileFilters(
    { fields: opts.filter },
    {
      surface: "content_list",
      contentTypeKey: typeKey,
      // Named rather than inlined since #933, so the two saved-search callers
      // that compiled without any allow-list at all use the same derivation.
      fieldKeys: allowedFilterFieldKeys(type),
      admin: opts.admin ?? false,
    },
  );

  // Resolve the optional taxonomy filter (?terms=slugA,slugB). OR-mode collapses
  // to one union group (match ANY); AND-mode is one group per requested slug
  // (match ALL). A requested slug that resolves to nothing means: AND → no
  // matches at all; OR → it simply contributes nothing to the union.
  const empty = { entries: [], total: 0, page, pageSize };
  const requestedSlugs = (opts.terms ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const termMode = opts.termMode === "and" ? "and" : "or";
  let termGroups: string[][] | undefined;
  if (requestedSlugs.length > 0) {
    const resolved = await termIdsBySlugForType(
      typeKey,
      requestedSlugs,
      opts.includeSubtree ?? false,
    );
    if (termMode === "and") {
      const groups: string[][] = [];
      for (const slug of new Set(requestedSlugs)) {
        const ids = resolved.get(slug);
        if (!ids || ids.length === 0) return empty;
        groups.push(ids);
      }
      termGroups = groups;
    } else {
      const union = [...new Set([...resolved.values()].flat())];
      if (union.length === 0) return empty;
      termGroups = [union];
    }
  }

  // Full-text search (M17): a non-empty ?q becomes a locale-scoped, ranked FTS
  // predicate. A q with no searchable token (punctuation-only) yields a null
  // tsquery → treated as "no q" (browse), never a match-everything scan.
  const tsquery = buildSearchQuery(opts.q);
  // Relevance is not a column, so it is not an alias — the same refusal the
  // panel list makes, in the same words, rather than silently dropping one of
  // two orderings. It is why `locale` (which scopes `q` and nothing else) does
  // not compose with an explicit sort.
  if (opts.q && opts.sort) {
    throw new BadRequestError({ messageKey: "content.sort_with_search" });
  }
  const searchLocale = await localeOrDefault(opts.locale);
  const search = tsquery ? { tsquery, locale: searchLocale } : undefined;

  // One statement for every shape of this list, in raw SQL: the pins (a lapsed
  // one sorts as unpinned before the sweep clears it, T44.4b AC4) and the gate's
  // dates are both things Prisma's own `where` and `orderBy` cannot say. There
  // used to be a second, for a list with no filter, and it dropped the rows
  // outside their dates after the page was cut (#336).
  // …unless the caller named a sort, which wins. Decided once for both lists:
  // an editor's pin leads the DEFAULT order, and a caller who asked for
  // "popular now" asked for popular now.
  const pinnedFirst = !opts.sort && engagementConfigFor(type.config).pinning;
  const { ids, total } = await findFilteredPublishedEntryIds({
    contentTypeId: type.id,
    filterSql,
    termGroups,
    search,
    pinnedFirst,
    // Without the storefront, which the statement applies as its own clause:
    // the contract's clauses know only the `in`/`notIn`/`not` shapes, and a
    // bare organisation id among them would throw.
    contractWhere: inLocale,
    ...(opts.sort ? { orderBy } : {}),
    skip,
    take: pageSize,
    readable: gate.sql("entries"),
    storefront,
  });
  const items = await findEntriesByIds(ids);

  const seoDefaults = await getSeoDefaults();
  const termsByEntry = await resolveEntryTerms(items.map((e) => e.id));
  // One query for the whole page (M44 T44.1c) — the group totals of
  // twenty-four products must not be twenty-four aggregates.
  const engagementByEntry = await resolveEngagement(items, opts.viewerId ?? null);
  // Every reference and every media asset the page needs, in one query each
  // rather than one each per row (#1140).
  const page_ = await preparePage(items, getType, seoDefaults, baseUrl, gate);
  const entries = await Promise.all(
    items.map((e) =>
      buildPublicEntry(
        e,
        getType,
        baseUrl,
        seoDefaults,
        webUrl,
        termsByEntry.get(e.id) ?? [],
        [],
        {},
        engagementByEntry.get(e.id) ?? zeroEngagement(),
        gate.heldFrom(e.organizationId),
        page_,
      ),
    ),
  );
  return {
    entries,
    total,
    page,
    pageSize,
    // Only when the ranking is what was asked for: the block describes the
    // trending order and would be noise — and a claim about a number nobody
    // used — on a browse listing.
    ...(trending
      ? { trending: trendingMetaFor(items, (await getVisitConfig()).trendingWindowDays) }
      : {}),
  };
}

/**
 * The public shape of a gated entry, for a reader who may not have it
 * (M48 T48.2c AC1, AC3, AC5).
 *
 * Built from an ALLOW-LIST rather than by redacting the full payload. The
 * difference is the whole design: a redaction starts from everything and
 * removes what somebody remembered to mark, so the field added next year is
 * disclosed by default and silently. This starts from nothing, so the failure
 * mode is a teaser that is too thin — which somebody notices — rather than one
 * that is too generous, which nobody does.
 *
 * The full payload is never assembled at all. `buildPublicEntry` is not called
 * and then reduced; a separate, smaller composition is built, so the restricted
 * body does not exist in memory one `return` away from the response.
 */
async function buildTeaser(
  entry: EntryWithComposition,
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
  baseUrl: string,
  seoDefaults: SeoDefaults,
  webUrl: string,
): Promise<PublicEntry> {
  const entryType = await getType(entry.contentTypeId);
  const declaredFields = entryType ? resolveFields(entryType) : [];
  const safeKeys = teaserSafeKeys(declaredFields);

  // Resolved from the entry's OWN data rather than through inheritance: a
  // teaser must not pull a parent's fields in behind the gate.
  const full = entryType
    ? resolveData(declaredFields, asRecord(entry.data), new Map(), new Map(), {
        typeKey: entryType.key,
        slug: entry.slug,
        baseUrl,
      })
    : {};
  const fields = toTeaser(full, safeKeys);

  const base = await buildPublicEntry(
    { ...entry, data: {}, blocks: [], outgoingRefs: [] },
    getType,
    baseUrl,
    seoDefaults,
    webUrl,
  );
  return {
    ...base,
    fields,
    // No blocks: a block is body, and a teaser is not.
    blocks: [],
    /**
     * What would unlock it (AC3) — the KEY, never the content.
     *
     * The entitlement rather than a plan name, because several plans may confer
     * one and naming a single plan would be arbitrary. A storefront resolves it
     * to the plans it wants to offer through the public plan list.
     */
    gated: { requires: requiredEntitlement(entry) },
  } as PublicEntry;
}

/** Who is reading a public entry, and through which storefront (#1106). */
export interface EntryReader {
  /** The signed-in caller, or null for a guest. */
  userId: string | null;
  /** The storefront's organisation, or null for the whole instance. */
  storefront: string | null;
}

/** A reader with no account and no storefront: the narrowest public reader. */
export const ANONYMOUS_READER: EntryReader = { userId: null, storefront: null };

/**
 * The published entry a public reader may read, or null (F-054).
 *
 * THE answer to "may this caller read this entry", for every public route that
 * names an entry by type and slug: published, not restricted to a role
 * (`findEntryBySlug`'s public visibility), in the storefront's organisation, and
 * not gated by an entitlement the reader lacks (`isVisible`). The detail read
 * made all four checks; the album, the comments, the reactions, the spec sheet,
 * the comparison and the trail made the first two only, so a members-only
 * entry's slug opened all of them, on any storefront.
 *
 * Null for every refusal alike: the caller answers its own 404, and "it exists
 * but is not yours" is not something it may tell.
 */
export async function findReadableEntry(
  contentTypeId: string,
  slug: string,
  locale: string,
  reader: EntryReader,
) {
  const entry = await findEntryBySlug(contentTypeId, slug, locale, { publishedOnly: true });
  if (!entry) return null;
  return (await entryReaderCheck(reader)(entry)) ? entry : null;
}

/** What {@link entryReaderCheck} reads of a published row. */
export interface ReadableRow {
  organizationId: string;
  data: unknown;
  publishedAt?: Date | null;
}

/**
 * The second half of {@link findReadableEntry}, for rows a caller has already
 * loaded as published and unrestricted: in the storefront's organisation, and
 * not gated by an entitlement the reader lacks.
 *
 * One function for several rows of one request (F-653): a breadcrumb asks it
 * of every parent it is about to name. Entitlements are resolved once per
 * organisation, because they are narrowed by it and a trail almost always
 * stays in one.
 */
export function entryReaderCheck(reader: EntryReader): (row: ReadableRow) => Promise<boolean> {
  const byOrganization = new Map<
    string,
    Promise<Awaited<ReturnType<typeof resolveEntitlements>>>
  >();
  return async (row) => {
    if (reader.storefront && row.organizationId !== reader.storefront) return false;
    let entitlements = byOrganization.get(row.organizationId);
    if (!entitlements) {
      entitlements = resolveEntitlements(reader.userId, { organizationId: row.organizationId });
      byOrganization.set(row.organizationId, entitlements);
    }
    return isVisible(row, await entitlements);
  };
}

/**
 * What one reader may see of a set of entries (F-055, #336): the whole gate as
 * SQL over a list's own query, so that its total and its pages agree, and the
 * same answer for a row in hand.
 *
 * Every row is judged by what the reader holds from ITS organisation, because a
 * list crosses shops and a membership of one opens nothing of another's.
 */
export interface EntryReaderGate {
  /**
   * The entitlement and the date rules over `entries`, which the query names
   * `alias`. Not the status, the deletion or the role restriction: those are the
   * list's own clauses.
   */
  sql(alias: string): Prisma.Sql;
  /** What the reader holds from one organisation. */
  heldFrom(organizationId: string): ResolvedEntitlements;
  /** Whether this reader may see the entry: its entitlement and its dates. */
  allows(entry: ReadableRow): boolean;
  /** Everything the gate reads of the reader, for the key of a shared cache. */
  fingerprint: readonly string[];
}

function gateOf(held: HeldEntitlements, at: Date): EntryReaderGate {
  const heldFrom = (organizationId: string) => held.get(organizationId) ?? NO_ENTITLEMENTS;
  return {
    sql: (alias) => readableEntrySql(held, alias, at),
    heldFrom,
    allows: (entry) => isVisible(entry, heldFrom(entry.organizationId), at),
    fingerprint: entitlementFingerprint(held),
  };
}

export async function entryReaderGate(userId: string | null): Promise<EntryReaderGate> {
  const at = new Date();
  return gateOf(await resolveHeldEntitlements(userId, at), at);
}

/**
 * Everything a `shared` answer of {@link getPublishedEntry} depends on in its
 * reader, for the key of the cache that keeps it (#336).
 *
 * The gate's whole fingerprint, not the names of the keys held: a key bought
 * from another organisation opens nothing here, and a member in grace holds the
 * same keys as a paying one and may see less. Under the names alone the three
 * shared one body. And the customer group, whose prices the entry carries: a
 * guest was shown the wholesale price the last buyer had filled in.
 */
export async function sharedAudience(userId: string | null): Promise<string[]> {
  const [gate, priceGroup] = await Promise.all([entryReaderGate(userId), priceAudience(userId)]);
  return [...gate.fingerprint, ...(priceGroup ? [`group=${priceGroup}`] : [])];
}

/** A reader who holds nothing. Judged at the moment it is asked, not when this module loaded. */
export const GUEST_GATE: EntryReaderGate = {
  sql: (alias) => readableEntrySql(new Map(), alias),
  heldFrom: () => NO_ENTITLEMENTS,
  allows: (entry) => isVisible(entry, NO_ENTITLEMENTS),
  fingerprint: [],
};

/** The reader of a preview, whom no gate refuses (F-389). */
export const PREVIEW_GATE: EntryReaderGate = {
  sql: () => Prisma.sql`TRUE`,
  heldFrom: () => PREVIEW_ENTITLEMENTS,
  allows: () => true,
  fingerprint: [],
};

/** Whether a published entry's early-access window opened after `since` and by `now` (#336). */
export function earlyAccessOpenedBetween(since: Date, now: Date): Promise<boolean> {
  return publishedEntryExists(windowOpenedBetweenSql("e", since, now));
}
