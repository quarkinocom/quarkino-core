import { claimed } from "../../database/record-version.js";
import { emit } from "../../services/events/emit.js";
import {
  ENTRY_DELETED,
  ENTRY_PUBLISHED,
  ENTRY_UNPUBLISHED,
  ENTRY_UPDATED,
  type EntryAddress,
} from "../../modules/content/public/events.js";
import { whereForOrg, type OrgScope, type ScopedQuery } from "../../services/authz/scope.js";
import { captureChange } from "../../services/history/capture.js";
import { PUBLIC_VIEWER, sqlFor, whereFor, type Viewer } from "../../services/authz/visibility.js";
import { prisma } from "../../database/prisma.js";
import { BadRequestError, ValidationError } from "../../utils/app-error.js";
import { ENTRY_BEFORE_PUBLISH } from "../../modules/content/public/filter-points.js";
import { applyValueFilters, hasValueFilters } from "../../services/value-filters/registry.js";
import { mirrorEntryPathChange } from "../../services/seo/entry-redirect.service.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { mintShortLinkForEntry } from "../../services/seo/short-link.service.js";
import { requestSitemapRegeneration } from "../../services/seo/sitemap/shards.js";
import {
  ENTRY_AFTER_SAVE,
  type AfterEntrySave,
} from "../../modules/content/public/entry-points.js";
import { decorated } from "../../services/decoration/registry.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { EntryStatus } from "../../generated/prisma/enums.js";
import { buildSearchQuery, tsQuerySql } from "./search-sql.js";

/**
 * What the public may see (M33 T33.3b): unrestricted rows only. Derived from
 * the shared rule rather than written out here, so there is one definition of
 * "unrestricted" and `publishedOnly` cannot drift away from it.
 */
const PUBLIC_VISIBILITY = whereFor(PUBLIC_VIEWER);

/**
 * Entry — a content instance. Reads exclude soft-deleted rows by default. A
 * detail read pulls the ordered blocks and outgoing reference edges in a single
 * query (no N+1).
 */

const entryDetailInclude = {
  blocks: {
    orderBy: { sortOrder: "asc" },
    // The block's place in the composition, one join rather than a second
    // query (M63 T63.3 AC 8). A block inside a hidden container must be hidden
    // too, and the only thing that says a block IS inside one is the row its
    // column belongs to. Nesting is capped at one level (T46.1b), so this is
    // the whole of the parentage — there is no chain to walk.
    include: { column: { select: { row: { select: { parentBlockId: true } } } } },
  },
  outgoingRefs: { orderBy: [{ fieldKey: "asc" }, { sortOrder: "asc" }] },
} satisfies Prisma.EntryInclude;

export type EntryWithComposition = Prisma.EntryGetPayload<{ include: typeof entryDetailInclude }>;

export interface EntryScalarData {
  title?: string;
  slug?: string;
  urlEncode?: string;
  locale?: string;
  status?: EntryStatus;
  data?: Prisma.InputJsonValue;
  seo?: Prisma.InputJsonValue | null;
  sortOrder?: number;
  publishedAt?: Date | null;
  scheduledPublishAt?: Date | null;
  scheduledUnpublishAt?: Date | null;
  authorId?: string | null;
  /** Per-entry visibility (T33.3b). An empty array clears the restriction. */
  visibleToRoleIds?: string[];
  /** A starting point to duplicate from, never content (M52 T52.8). */
  isTemplate?: boolean;
}

function toScalarWrite(data: EntryScalarData) {
  return {
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.slug !== undefined ? { slug: data.slug } : {}),
    ...(data.urlEncode !== undefined ? { urlEncode: data.urlEncode } : {}),
    ...(data.locale !== undefined ? { locale: data.locale } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.data !== undefined ? { data: data.data } : {}),
    ...(data.seo !== undefined ? { seo: data.seo === null ? Prisma.DbNull : data.seo } : {}),
    ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    ...(data.visibleToRoleIds !== undefined ? { visibleToRoleIds: data.visibleToRoleIds } : {}),
    ...(data.isTemplate !== undefined ? { isTemplate: data.isTemplate } : {}),
    ...(data.publishedAt !== undefined ? { publishedAt: data.publishedAt } : {}),
    ...(data.scheduledPublishAt !== undefined
      ? { scheduledPublishAt: data.scheduledPublishAt }
      : {}),
    ...(data.scheduledUnpublishAt !== undefined
      ? { scheduledUnpublishAt: data.scheduledUnpublishAt }
      : {}),
    ...(data.authorId !== undefined ? { authorId: data.authorId } : {}),
  };
}

/**
 * What a service checks inside the write's own transaction, before the write: a
 * check whose answer another request may change, held until this one commits.
 */
export type BeforeEntryWrite = (tx: Prisma.TransactionClient) => Promise<void>;

export function createEntry(
  data: EntryScalarData & {
    contentTypeId: string;
    title: string;
    slug: string;
    urlEncode: string;
    data: Prisma.InputJsonValue;
    /** Join an existing sisterhood group (T28.4); omit for a new singleton (D4). */
    translationGroupId?: string;
    /**
     * The acting organisation (M33 T33.5b). Required, with no default (#1025).
     *
     * 🔴 It was `organizationId?` falling back to `ROOT_ORGANIZATION_ID`, and
     * BOTH call sites omitted it — so every entry written through the admin API
     * landed in the root organisation, whoever created it. `createEntryForAdmin`
     * is handed the acting organisation and uses it three lines later for the
     * shared-field claims; the entry row itself did not get it. The narrowing
     * this milestone spent its effort on was filtering a column that only ever
     * held one value.
     */
    organizationId: string;
  },
  before?: BeforeEntryWrite,
): Promise<EntryWithComposition> {
  const write = (client: Pick<Prisma.TransactionClient, "entry">) =>
    client.entry.create({
      data: {
        // The acting organisation, threaded from the request (T33.4b) — this is
        // the model where content tenancy is the point, so it takes the real value
        // rather than the instance default.
        organizationId: data.organizationId,
        contentTypeId: data.contentTypeId,
        title: data.title,
        slug: data.slug,
        urlEncode: data.urlEncode,
        locale: data.locale ?? "en",
        status: data.status ?? "DRAFT",
        data: data.data,
        seo: data.seo == null ? Prisma.DbNull : data.seo,
        sortOrder: data.sortOrder ?? 0,
        visibleToRoleIds: data.visibleToRoleIds ?? [],
        // #860. This literal is hand-built key by key, and this key was
        // missing while the request schema declared it, the service defaulted
        // it and this function's own input type carried it — so a 201 said
        // `isTemplate: false` to a caller who had asked for `true`. The UPDATE
        // path spreads `toScalarWrite` and was never wrong, which is why the
        // two are checked against each other in
        // `test/endpoint/_meta/entry-scalar-writes.test.ts` rather than by one
        // more assertion about one key.
        isTemplate: data.isTemplate ?? false,
        publishedAt: data.publishedAt ?? null,
        authorId: data.authorId ?? null,
        // Omit → the schema's `@default(cuid())` makes the entry its own group.
        ...(data.translationGroupId !== undefined
          ? { translationGroupId: data.translationGroupId }
          : {}),
      },
      include: entryDetailInclude,
    });
  const written = before
    ? prisma.$transaction(async (tx) => {
        await before(tx);
        return write(tx);
      })
    : write(prisma);
  return written.then((entry) => {
    // M47 T47.2a AC5 — a content type may opt into a short link per entry.
    // Fire-and-forget and never awaited: a convenience must not be able to
    // make CREATING AN ENTRY fail, and the minting itself swallows its own
    // errors for the same reason.
    void mintShortLinkForEntry(entry);
    requestSitemapRegeneration();
    return entry;
  });
}

// --- sisterhood + url-key (M28 T28.3) ---------------------------------------

/** One sister row's public-facing shape (for the availability resource, D6). */
export interface SisterRow {
  id: string;
  locale: string;
  slug: string;
  urlEncode: string;
  status: EntryStatus;
  title: string;
  updatedAt: Date;
  /** Who may see it: a group can hold a sister its reader may not (F-046). */
  organizationId: string;
  visibleToRoleIds: string[];
}

/**
 * The sisters in a translation group — the same content across locales. Excludes
 * soft-deleted rows; `publishedOnly` restricts to PUBLISHED (public availability
 * resource). Ordered by locale for a deterministic list.
 */
/**
 * Every live translation group of the instance, and how many have no live row
 * in `locale` (D-012 D): what a change of the default language leaves with no
 * sister to fall back to. Across every organisation, because the default is
 * the instance's; one grouped scan, no rows returned.
 */
export async function countGroupsWithoutLocale(
  locale: string,
): Promise<{ groups: number; without: number }> {
  const [row] = await prisma.$queryRaw<{ groups: bigint; without: bigint }[]>`
    SELECT count(*)::bigint AS groups,
           count(*) FILTER (WHERE NOT has_locale)::bigint AS without
    FROM (
      SELECT bool_or(locale = ${locale}) AS has_locale
      FROM entries
      WHERE deleted_at IS NULL
      GROUP BY translation_group_id
    ) AS g`;
  return { groups: Number(row?.groups ?? 0), without: Number(row?.without ?? 0) };
}

export function findSisters(translationGroupId: string): Promise<SisterRow[]> {
  return prisma.entry.findMany({
    where: {
      translationGroupId,
      deletedAt: null,
    },
    select: {
      id: true,
      locale: true,
      slug: true,
      urlEncode: true,
      status: true,
      title: true,
      updatedAt: true,
      organizationId: true,
      visibleToRoleIds: true,
    },
    orderBy: { locale: "asc" },
  });
}

/**
 * The published sisters a reader may open, by language: what a language switcher
 * names. `readable` is the reader's gate over `e`, as in
 * {@link findPublishedEntrySummaries}: a sister behind a membership, or waiting for
 * its window, is not offered (#336).
 */
export function findReadableSisters(
  translationGroupId: string,
  readable: Prisma.Sql,
): Promise<{ locale: string; slug: string; urlEncode: string }[]> {
  return prisma.$queryRaw(Prisma.sql`
    SELECT e.locale, e.slug, e.url_encode AS "urlEncode"
    FROM entries e
    WHERE e.translation_group_id = ${translationGroupId}
      AND e.deleted_at IS NULL AND e.status = 'PUBLISHED' AND e.is_template = false
      AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
      AND ${readable}
    ORDER BY e.locale ASC, e.id ASC
  `);
}

/** Whether any published entry matches `predicate`, over `e`: a yes or a no, and never a row. */
export async function publishedEntryExists(predicate: Prisma.Sql): Promise<boolean> {
  const rows = await prisma.$queryRaw<unknown[]>(Prisma.sql`
    SELECT 1 FROM entries e
    WHERE e.status = 'PUBLISHED' AND e.deleted_at IS NULL
      AND ${predicate}
    LIMIT 1
  `);
  return rows.length > 0;
}

/** The sister in a specific locale within a group (or null). */
export function findSisterInLocale(
  translationGroupId: string,
  locale: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<EntryWithComposition | null> {
  return prisma.entry.findFirst({
    where: {
      translationGroupId,
      locale,
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    include: entryDetailInclude,
  });
}

/**
 * Whether a `reference` (the unique piece code) is already used by a live entry.
 * A pre-check for the product-code generator (M29 T29.16); the DB's partial
 * unique index `entries_product_reference_unique` remains the real guarantee.
 */
export async function referenceExists(reference: string): Promise<boolean> {
  const row = await prisma.entry.findFirst({
    where: { deletedAt: null, data: { path: ["reference"], equals: reference } },
    select: { id: true },
  });
  return row !== null;
}

/** Resolve an entry by its public url-key within a (type, locale) — D5 fetch. */
export function findEntryByUrlEncode(
  contentTypeId: string,
  urlEncode: string,
  locale: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<EntryWithComposition | null> {
  return prisma.entry.findFirst({
    where: {
      contentTypeId,
      urlEncode,
      locale,
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    include: entryDetailInclude,
  });
}

/** Every url-key already taken in a (type, locale) — for collision-free generation. */
export async function listUrlEncodesForType(
  contentTypeId: string,
  locale: string,
): Promise<string[]> {
  const rows = await prisma.entry.findMany({
    where: { contentTypeId, locale },
    select: { urlEncode: true },
  });
  return rows.map((r) => r.urlEncode);
}

/**
 * The translation group of ANY published entry addressed by `slug` in a (type),
 * regardless of locale — used to build the availability list when a requested
 * locale is missing (D2). Null if no published sister uses that slug.
 */
export async function findPublishedGroupIdBySlug(
  contentTypeId: string,
  slug: string,
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * Required: the "available in these locales" answer is about an entry, and
   * on a storefront it must not name another shop's.
   */
  storefront: string | null,
): Promise<string | null> {
  const row = await prisma.entry.findFirst({
    where: {
      contentTypeId,
      slug,
      deletedAt: null,
      status: "PUBLISHED",
      ...PUBLIC_VISIBILITY,
      ...(storefront ? { organizationId: storefront } : {}),
    },
    select: { translationGroupId: true },
  });
  return row?.translationGroupId ?? null;
}

/** As {@link findPublishedGroupIdBySlug} but addressed by the public url-key (D5). */
export async function findPublishedGroupIdByUrlEncode(
  contentTypeId: string,
  urlEncode: string,
  /** As for {@link findPublishedGroupIdBySlug} (#1106). */
  storefront: string | null,
): Promise<string | null> {
  const row = await prisma.entry.findFirst({
    where: {
      contentTypeId,
      urlEncode,
      deletedAt: null,
      status: "PUBLISHED",
      ...PUBLIC_VISIBILITY,
      ...(storefront ? { organizationId: storefront } : {}),
    },
    select: { translationGroupId: true },
  });
  return row?.translationGroupId ?? null;
}

/**
 * An editorial save, with its change record (M37 T37.1b).
 *
 * `EntryVersion` already snapshots the whole entry for rollback; this answers
 * the different question of WHICH field changed and by whom, which a snapshot
 * cannot be filtered for. The two are complementary and neither replaces the
 * other — see the registry's note on why `data` is deliberately not captured.
 */
export async function updateEntry(
  id: string,
  data: EntryScalarData,
  /** The version the edit is based on; an entry that has moved since is not written (#95). */
  expected?: Date,
  opts: {
    /**
     * Take the entry off the site in the same write, if it is on it: the save of
     * words no person has published (#258). In one transaction, so the new text
     * is never on a live row, and a save that is refused leaves the page up.
     */
    offline?: boolean;
    before?: BeforeEntryWrite;
  } = {},
): Promise<EntryWithComposition> {
  let pathMoved = false;
  const after = await prisma.$transaction(async (tx) => {
    await opts.before?.(tx);
    if (expected) {
      await claimed(
        tx.entry.updateMany({
          where: { id, updatedAt: expected },
          data: { updatedAt: new Date() },
        }),
      );
    }
    // Held, so that a publish at the same moment is either seen here or waits.
    if (opts.offline) await tx.$queryRaw`SELECT id FROM entries WHERE id = ${id} FOR UPDATE`;
    const before = await tx.entry.findUnique({ where: { id } });
    const leaves = opts.offline === true && before?.status === "PUBLISHED";
    const after = await tx.entry.update({
      where: { id },
      data: {
        ...toScalarWrite(data),
        ...(leaves ? UNPUBLISHED : {}),
      },
      include: entryDetailInclude,
    });
    if (leaves) await emit(tx, ENTRY_UNPUBLISHED, await entryAddress(tx, after));
    await captureChange(tx, "entry", { before, after });
    // What a module keeps beside the entry follows the edit here, inside the
    // write's own transaction (`content.entry.afterSave`): commerce's units
    // take an availability edited by hand (M38 T38.1b), so a manual edit is
    // not the one change the stock never hears about.
    await decorated(ENTRY_AFTER_SAVE, nothingFollows)({ tx, entryId: id, before, after });
    // The fact a receiver rebuilds a page on: a save of an entry that is live,
    // or was until this save. A draft's saves have no page, and are not told.
    if (!leaves && (before?.status === "PUBLISHED" || after.status === "PUBLISHED")) {
      const address = await entryAddress(tx, after);
      await emit(tx, ENTRY_UPDATED, {
        ...address,
        ...(before && before.slug !== after.slug ? { previousSlug: before.slug } : {}),
      });
    }
    // M47 T47.1c — a slug change keeps its old URL working. Here, inside the
    // write's own transaction, because this is the single place an entry's
    // `slug` is written: an assertion that every path creates a redirect rots
    // the moment somebody adds a seventh path, unless the redirect is created
    // where the column is. Atomic for the same reason — a move that committed
    // while its redirect failed is the exact broken state this prevents.
    pathMoved = (await mirrorEntryPathChange(tx, before, after)) > 0;
    return after;
  });

  // AFTER the commit, never inside it: busting while the transaction is still
  // open leaves a window in which a request re-caches the value that is about
  // to change.
  if (pathMoved) await bustRedirects();
  // M47 T47.4c — ask for a rebuild, debounced. A busy editing session is a
  // hundred saves in a minute and must produce ONE regeneration, not a
  // hundred; the request is not awaited because a save must never wait for
  // a sitemap.
  requestSitemapRegeneration();
  return after;
}

/** Content's own part of `content.entry.afterSave`: nothing of its own follows a save here. */
const nothingFollows: AfterEntrySave = async () => {};

export function findEntryById(
  id: string,
  /**
   * `viewer` is REQUIRED, like the organisation axis on the sibling below
   * (#867).
   *
   * It was optional and the bag was defaulted, so a call could omit the record
   * axis entirely and read like a complete one — which is what 37 of the 38
   * call sites on the two resolvers did. A caller with no operator behind it
   * now says so: `PUBLIC_VIEWER` on the public surface, or the viewer from
   * `systemAccessFor()` for a worker acting as the instance.
   *
   * This resolver still has NO organisation axis, deliberately (#1025). It is
   * the internal one; an admin surface reaches `findEntryInOrganization`.
   */
  opts: { includeDeleted?: boolean; viewer: Viewer },
): Promise<EntryWithComposition | null> {
  return prisma.entry.findFirst({
    // A viewer who may not see the row gets null, which the service turns into a
    // 404 rather than a 403: a caller must not learn that it exists (T33.3b).
    where: {
      id,
      ...(opts.includeDeleted ? {} : { deletedAt: null }),
      ...whereFor(opts.viewer),
    },
    include: entryDetailInclude,
  });
}

/**
 * One entry, narrowed by BOTH access axes (M33 T33.5b, M45 T45.1a).
 *
 * A row outside the caller's organisation, or restricted to roles they do not
 * hold, comes back null — which the service turns into a 404 rather than a 403,
 * on the same convention `findEntryById` uses: a caller must not learn that it
 * exists.
 */
export function findEntryInOrganization(
  id: string,
  access: {
    /**
     * Required, with no default (#1025).
     *
     * This used to be `organizationId?` falling back to `ROOT_ORGANIZATION_ID`
     * and `orgScope?` falling back to `"own_org"`. That was never a leak — the
     * fallback narrows — it was a FALSE NEGATIVE: a caller in another
     * organisation asking about their own entry got null, which the service
     * turns into a 404. And it was harmless only because two coincidences
     * stacked: every call site happened to pass an access object, and
     * `Entry.organizationId` defaults to `org_root`, so on a single-tenant
     * instance the fallback was also correct. Nothing pinned either coincidence.
     *
     * A default on a narrowing parameter is a decision made by whoever wrote the
     * signature on behalf of every caller who does not think about it.
     */
    organizationId: string;
    orgScope: OrgScope;
    /**
     * REQUIRED, like the organisation axis above and for the same reason
     * (#867).
     *
     * It was optional, so omitting it was the default — and 37 of the 38 call
     * sites on the two entry resolvers omitted it. `Entry.visibleToRoleIds`
     * restricts a row to holders of those roles *everywhere*, and the module's
     * own header says why: "the forgotten channel is the vulnerability". An
     * optional narrowing is a channel that will be forgotten.
     *
     * A caller with no operator behind it says so: `PUBLIC_VIEWER` for the
     * public surface, `SYSTEM_VIEWER` for a worker acting for the instance.
     * Both are named, so a call site reads as a decision rather than an
     * omission.
     */
    viewer: Viewer;
    /**
     * Soft-deleted rows included (#983). The preview surface mints and revokes
     * against deleted entries deliberately — a link handed out before a delete
     * must still be revocable — and it is the reason this option exists here at
     * all: without it the only resolver that could see a deleted row was the
     * UNSCOPED one, so the soft-delete flag was quietly an argument for
     * skipping tenancy.
     */
    includeDeleted?: boolean;
  },
): Promise<EntryWithComposition | null> {
  return prisma.entry.findFirst({
    where: {
      id,
      ...(access.includeDeleted ? {} : { deletedAt: null }),
      ...whereForOrg(access.orgScope, access.organizationId),
      // BOTH axes, and the record one matters as much here: an entry restricted
      // to roles this operator does not hold must not be duplicable into one
      // that is unrestricted by nothing more than being new.
      ...whereFor(access.viewer),
    },
    include: entryDetailInclude,
  });
}

/**
 * Looks an entry up by its public address (type + locale + slug). `publishedOnly`
 * restricts to PUBLISHED for the public API; admin reads pass it false.
 */
export function findEntryBySlug(
  contentTypeId: string,
  slug: string,
  locale: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<EntryWithComposition | null> {
  return prisma.entry.findFirst({
    where: {
      contentTypeId,
      slug,
      locale,
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    include: entryDetailInclude,
  });
}

export interface ListEntriesParams {
  contentTypeId?: string;
  status?: EntryStatus;
  q?: string;
  /**
   * The trash (#1103): `only` the soft-deleted rows, or `include` them beside
   * the live ones. Absent, deleted rows are excluded — the default every other
   * caller relies on. Applied in BOTH branches, for the reason `filter` is.
   */
  deleted?: "only" | "include";
  /**
   * The list contract's date-range predicate (#544 T544.3). Applied in BOTH
   * branches — the Prisma one and the raw-SQL `?q` one — because a filter that
   * silently widens when the caller adds a search term is the same defect as a
   * scope fragment that did (see `scope` below, which had exactly that bug).
   */
  filter?: Prisma.EntryWhereInput;
  /** The contract's resolved sort. Absent means the list's historical order. */
  orderBy?: Prisma.EntryOrderByWithRelationInput[];
  /**
   * Put live pins first (M44 T44.4b), where the content type offers pinning.
   *
   * Ignored when `orderBy` is supplied: a caller who asked for a specific sort
   * gets it. That interaction is the ambiguous one the task names, and it is
   * decided ONCE here and documented in `docs/content-engagement.md` rather
   * than re-derived per endpoint.
   */
  pinnedFirst?: boolean;
  /** Locale to scope the FTS `?q` to (default "en"); ignored when `q` is absent. */
  locale?: string;
  skip?: number;
  take?: number;
  /**
   * Record-level scope (M33 T33.3a) — BOTH forms of one narrowing, from
   * `scopedQuery()`. It goes in the QUERY, so `total`, `skip`/`take` and any
   * aggregate all operate on exactly the set the caller may see (#531).
   *
   * The pair is deliberate. This used to be the Prisma fragment alone, and the
   * `?q=` branch below is raw SQL, so it dropped the fragment silently and a
   * scoped caller who searched saw everybody's rows. Taking both halves at once
   * means a caller cannot supply one and forget the other (M33 T33.3b).
   */
  scope?: Pick<ScopedQuery, "where" | "sql">;
  /**
   * Who is asking (M33 T33.3b). Per-entry visibility is derived from it here,
   * in both forms, for the same reason the scope pair exists.
   */
  viewer?: Viewer;
}

export interface ListEntriesResult {
  items: EntryWithComposition[];
  total: number;
}

/**
 * Lists entries with a stable order (`sortOrder`, then `createdAt`, then `id`
 * as a deterministic tiebreaker) and a total count for pagination. Excludes
 * soft-deleted rows. A `?q` runs full-text search (M17): the same weighted,
 * ranked `search_vector` the public list uses, so back-office search matches
 * body/field text (not just a title/slug substring) and orders by relevance.
 */
/** The soft-delete clause for a list, in the Prisma form (#1103). */
function deletedWhere(deleted: ListEntriesParams["deleted"]): Prisma.EntryWhereInput {
  if (deleted === "include") return {};
  if (deleted === "only") return { deletedAt: { not: null } };
  return { deletedAt: null };
}

/** …and the same clause in the raw form the search branch applies. */
function deletedSql(deleted: ListEntriesParams["deleted"]): Prisma.Sql {
  if (deleted === "include") return Prisma.sql`TRUE`;
  if (deleted === "only") return Prisma.sql`deleted_at IS NOT NULL`;
  return Prisma.sql`deleted_at IS NULL`;
}

export async function listEntries(params: ListEntriesParams = {}): Promise<ListEntriesResult> {
  const tsquery = buildSearchQuery(params.q);
  if (tsquery) return searchEntries(params, tsquery);

  const where: Prisma.EntryWhereInput = {
    ...deletedWhere(params.deleted),
    ...(params.filter ?? {}),
    ...(params.contentTypeId ? { contentTypeId: params.contentTypeId } : {}),
    ...(params.status ? { status: params.status } : {}),
    ...(params.scope?.where ?? {}),
    ...(params.viewer ? whereFor(params.viewer) : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.entry.findMany({
      where,
      include: entryDetailInclude,
      // From the list contract (#544 T544.3). Its default reproduces the order
      // this list has always had: sortOrder, createdAt, id.
      // Pinned first where the caller asked for it (M44 T44.4b), then the
      // order this list has always had. `nulls: "last"` is what makes an
      // unpinned row sort after every pinned one; the READ-side expiry rule
      // lives in `pinnedOrderSql`, which the panel list applies by narrowing
      // `pinnedUntil` in the `where` instead — see `listEntriesForAdmin`.
      orderBy:
        params.orderBy ??
        (params.pinnedFirst
          ? [
              { pinnedOrder: { sort: "asc" as const, nulls: "last" as const } },
              { sortOrder: "asc" as const },
              { createdAt: "asc" as const },
              { id: "asc" as const },
            ]
          : [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }]),
      skip: params.skip ?? 0,
      take: params.take ?? 20,
    }),
    prisma.entry.count({ where }),
  ]);
  return { items, total };
}

/**
 * The columns the FTS branch can apply a contract predicate to, and the SQL
 * name of each.
 *
 * Written out rather than derived by a camel-to-snake conversion, because this
 * list is what makes an untranslatable key LOUD: a contract that grows a
 * dimension this branch cannot serve stops the search request with a message
 * naming the column, instead of returning a wider set than the caller asked
 * for. The predecessor did the opposite — it mapped every column that was not
 * `publishedAt` to `created_at`, so `?q=…&updatedFrom=…` silently bounded the
 * WRONG column, and an id set would have been dropped entirely.
 */
const SEARCHABLE_COLUMNS: Readonly<Record<string, string>> = {
  id: "id",
  createdAt: "created_at",
  updatedAt: "updated_at",
  publishedAt: "published_at",
  // #222: `schedule`, a date still to come (`{ not: null }`).
  scheduledPublishAt: "scheduled_publish_at",
  scheduledUnpublishAt: "scheduled_unpublish_at",
  // #560's authorship filter. It arrived here because the contract grew a
  // dimension and this branch refused to guess — which is the whole point of
  // the map: the predecessor would have applied it to `created_at`.
  authorId: "author_id",
  // A template filter on a `?q` search (F-382): a boolean column, equality.
  isTemplate: "is_template",
};

const isPresence = (predicate: unknown): boolean =>
  typeof predicate === "object" &&
  predicate !== null &&
  "not" in predicate &&
  predicate.not === null;

/**
 * A contract's `where` as SQL clauses, for the raw branch.
 *
 * Handles the shapes {@link defineListContract} produces — a `{ gte, lt }`
 * date range, an `{ in, notIn }` id set and a `{ not: null }` — and refuses anything else rather
 * than ignoring it. Every id and bound is a bound parameter; only the column
 * name is interpolated, and it comes from the table above rather than from the
 * caller.
 */
function contractClauses(filter: Record<string, unknown>): Prisma.Sql[] {
  const out: Prisma.Sql[] = [];
  for (const [column, predicate] of Object.entries(filter)) {
    // The contract emits its ownership predicate as an ANDed clause rather than
    // a top-level key, so that it cannot be clobbered by the scope fragment
    // that narrows by the same column. Everything this function produces is
    // ANDed anyway, so flattening is the whole translation.
    if (column === "AND") {
      for (const clause of predicate as Record<string, unknown>[]) {
        out.push(...contractClauses(clause));
      }
      continue;
    }
    const sqlName = SEARCHABLE_COLUMNS[column];
    if (!sqlName) {
      throw new Error(
        `The entry search branch cannot apply a filter on "${column}". Add it to ` +
          `SEARCHABLE_COLUMNS, or the list would answer a wider set than was asked for.`,
      );
    }
    const sqlColumn = Prisma.raw(`"${sqlName}"`);
    // A scalar is plain equality — the shape the ownership filter produces
    // (#560). Handled first and explicitly, because destructuring `gte`/`in`
    // off a string yields all-undefined and would push NO clause at all: the
    // filter would be dropped in silence, which is the failure this function
    // exists to make impossible. Caught by the branch-parity test rather than
    // by review.
    // Presence, on its own for the same reason: `not` is none of the keys below.
    if (isPresence(predicate)) {
      out.push(Prisma.sql`${sqlColumn} IS NOT NULL`);
      continue;
    }
    if (typeof predicate === "string" || typeof predicate === "boolean") {
      out.push(Prisma.sql`${sqlColumn} = ${predicate}`);
      continue;
    }
    if (typeof predicate !== "object" || predicate === null || Array.isArray(predicate)) {
      throw new Error(
        `The entry search branch cannot apply a "${typeof predicate}" predicate on "${column}".`,
      );
    }
    const {
      gte,
      lt,
      in: included,
      notIn: excluded,
    } = predicate as {
      gte?: Date;
      lt?: Date;
      in?: string[];
      notIn?: string[];
    };
    // Every operator the predicate carries must be one this branch knows.
    // Silence on an unknown one is the whole defect, so an unknown one throws.
    const unknown = Object.keys(predicate).filter(
      (key) => !["gte", "lt", "in", "notIn"].includes(key),
    );
    if (unknown.length > 0) {
      throw new Error(
        `The entry search branch cannot apply "${unknown.join(", ")}" on "${column}". ` +
          `Teach contractClauses the operator, or the list would answer a wider set than ` +
          `was asked for.`,
      );
    }
    if (gte) out.push(Prisma.sql`${sqlColumn} >= ${gte}`);
    if (lt) out.push(Prisma.sql`${sqlColumn} < ${lt}`);
    if (included) out.push(Prisma.sql`${sqlColumn} = ANY(${included})`);
    if (excluded) out.push(Prisma.sql`${sqlColumn} <> ALL(${excluded})`);
  }
  return out;
}

/**
 * The FTS branch of `listEntries`: resolve matching ids (ranked) via raw SQL —
 * locale-scoped so the tsquery config is constant and the GIN index is used —
 * then hydrate full entries preserving rank order. Admin scope: all statuses
 * (optionally narrowed), soft-deleted excluded unless the trash asked for them.
 */
async function searchEntries(
  params: ListEntriesParams,
  tsquery: string,
): Promise<ListEntriesResult> {
  // Named by the caller since F-257: a fixed default found nothing on an
  // instance without English, and the repository has no instance to ask.
  const locale = params.locale;
  if (!locale) throw new Error("a full-text search names the language it searches in");
  const query = tsQuerySql(locale, tsquery);
  const clauses: Prisma.Sql[] = [
    deletedSql(params.deleted),
    Prisma.sql`locale = ${locale} AND search_vector @@ ${query}`,
  ];
  if (params.contentTypeId) clauses.push(Prisma.sql`content_type_id = ${params.contentTypeId}`);
  if (params.status) clauses.push(Prisma.sql`status::text = ${params.status}`);
  // The contract's predicate, in the form this branch can apply. Kept in
  // lock-step with the Prisma branch above so `?q` does not quietly widen a
  // window the caller asked for.
  clauses.push(...contractClauses(params.filter ?? {}));
  // The two access rules, in the form this branch can actually apply. Both are
  // TRUE for an unrestricted caller, so they are ANDed in unconditionally —
  // deciding whether to include them is how the fragment came to be dropped.
  if (params.scope) clauses.push(params.scope.sql);
  if (params.viewer) clauses.push(sqlFor(params.viewer));
  const where = Prisma.join(clauses, " AND ");

  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM entries
    WHERE ${where}
    ORDER BY ts_rank(search_vector, ${query}) DESC, sort_order ASC, created_at ASC, id ASC
    LIMIT ${params.take ?? 20} OFFSET ${params.skip ?? 0}
  `);
  const totals = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count FROM entries WHERE ${where}
  `);
  return { items: await findEntriesByIds(rows.map((r) => r.id)), total: totals[0]?.count ?? 0 };
}

/**
 * Loads full entries (with composition) for a set of ids, preserving the input
 * order — used by the filtered content list, which resolves matching ids via
 * raw SQL and hydrates them here.
 */
export async function findEntriesByIds(ids: string[]): Promise<EntryWithComposition[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids } },
    include: entryDetailInclude,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids
    .map((id) => byId.get(id))
    .filter((entry): entry is EntryWithComposition => entry !== undefined);
}

/**
 * Soft-delete: idempotent (a second call leaves the same tombstone).
 *
 * The idempotence is in the WHERE clause — `deletedAt: null` — so a second call
 * matches no row and changes nothing. That is also what makes the capture below
 * correct without a guard of its own: only the call that actually deleted the
 * entry has a row to record, so a repeated delete does not accumulate history
 * saying the same thing.
 */
export async function softDeleteEntry(id: string) {
  const result = await prisma.$transaction(async (tx) => {
    // Read inside the transaction, and BEFORE the write. `deletedAt` is tracked
    // with its values (#756), and deleting a content entry left no change
    // record at all — so "who took this page down, and when" had no answer.
    const before = await tx.entry.findFirst({ where: { id, deletedAt: null } });
    const result = await tx.entry.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (result.count > 0 && before) {
      const after = await tx.entry.findUnique({ where: { id } });
      // `captureChange` infers DELETE from a null `after`; here the row survives
      // as a tombstone, so this is the UPDATE it really is — the entry still
      // exists and can be restored.
      await captureChange(tx, "entry", { before, after });
      // Its page is gone, when it had one (`content.entry.deleted`).
      if (before.status === "PUBLISHED") {
        await emit(tx, ENTRY_DELETED, await entryAddress(tx, before));
      }
    }
    return result;
  });
  // A trashed page leaves the sitemap (F-417).
  if (result.count > 0) requestSitemapRegeneration();
  return result;
}

/**
 * Invalidate every outstanding preview link for this entry (M46 T46.3c).
 *
 * An atomic increment rather than a read-then-write: two operators revoking at
 * the same moment must both end up with a generation ahead of every token they
 * were trying to kill, and a read-modify-write can let the second overwrite the
 * first with the same number.
 */
export function bumpPreviewTokenVersion(id: string) {
  return prisma.entry.update({
    where: { id },
    data: { previewTokenVersion: { increment: 1 } },
    select: { id: true, previewTokenVersion: true },
  });
}

/**
 * The ONE place `status: "PUBLISHED"` is written (M52 T52.8 AC 3).
 *
 * The template refusal lives here rather than in `publishEntryForAdmin`,
 * because the admin service is not the only caller: `content-schedule.service`
 * publishes from a worker on a timer, and a guard on the endpoint would let a
 * template go live at 09:00 on a schedule somebody set before marking it. A
 * caller that has to remember is a caller that can forget, and there are
 * already two.
 *
 * `entries_template_never_published` is the floor beneath this — the database
 * refuses the row whatever the code does. This exists so an editor gets a
 * sentence instead of a constraint violation.
 *
 * The modules' refusals (`content.entry.beforePublish`, M76 T76.4) are here for
 * the same reason: both doors meet them.
 */
export async function publishEntry(id: string): Promise<EntryWithComposition> {
  const row = await prisma.entry.findUnique({
    where: { id },
    select: { isTemplate: true, publishedAt: true },
  });
  if (row?.isTemplate) {
    throw new BadRequestError({ messageKey: "entry.template_cannot_publish" });
  }
  if (hasValueFilters(ENTRY_BEFORE_PUBLISH)) {
    // What the modules' handlers are handed, read only when one is composed.
    const facts = await prisma.entry.findUnique({
      where: { id },
      select: {
        locale: true,
        slug: true,
        title: true,
        data: true,
        organizationId: true,
        contentType: { select: { key: true } },
      },
    });
    if (facts) refuseIfAModuleRefuses(id, facts, row?.publishedAt != null);
  }
  // Publishing satisfies any pending scheduled publish, so clear it.
  return writeEntryTracked(
    id,
    {
      status: "PUBLISHED",
      // 🔴 `publishedAt` records FIRST publication and does not move (#861, §6.9
      // C). It used to be set unconditionally, so correcting a typo on a live page
      // re-dated it — and the date is public, on the page and in the sitemap. The
      // edit is already recorded, by `updatedAt`, which is what the sitemap's
      // `lastmod` reads.
      //
      // The unpublish→republish case IS a new publication and does move, and it
      // needs no extra column to tell apart: `unpublishEntry` sets the date to
      // NULL, so "has no date" is exactly "is not currently published". The state
      // machine had already written the distinction down.
      //
      // A row whose date is null for some other reason — published before the
      // column existed — gets today's on its next publish. That is the only
      // honest answer available: the real date is not recorded anywhere.
      ...(row?.publishedAt ? {} : { publishedAt: new Date() }),
      scheduledPublishAt: null,
    },
    // The fact, with the status (M76 T76.3): both doors that publish state it.
    // Whether it was live already is the transaction's own read, not the one
    // above, which a concurrent unpublish may have made stale.
    async (tx, entry, before) =>
      emit(tx, ENTRY_PUBLISHED, {
        ...(await entryAddress(tx, entry)),
        republished: before?.publishedAt != null,
      }),
  );
}

/**
 * Where an entry's page is, as the entry events carry it: read in the
 * transaction that states the fact, so it is the address the fact is about.
 */
async function entryAddress(
  tx: Prisma.TransactionClient,
  entry: {
    id: string;
    organizationId: string;
    contentTypeId: string;
    slug: string;
    locale: string;
  },
): Promise<EntryAddress> {
  const type = await tx.contentType.findUniqueOrThrow({
    where: { id: entry.contentTypeId },
    select: { key: true },
  });
  return {
    entryId: entry.id,
    organizationId: entry.organizationId,
    typeKey: type.key,
    slug: entry.slug,
    entryLocale: entry.locale,
  };
}

/** Raised when a module's handler refuses a publication: a draft stays a draft. */
export class PublishRefusedError extends ValidationError {}

/** The first refusal a module's handler gives, thrown in its own words. */
function refuseIfAModuleRefuses(
  id: string,
  entry: {
    locale: string;
    slug: string;
    title: string;
    data: unknown;
    organizationId: string;
    contentType: { key: string };
  },
  alreadyPublished: boolean,
): void {
  const [refusal] = applyValueFilters(ENTRY_BEFORE_PUBLISH, [], {
    entryId: id,
    contentTypeKey: entry.contentType.key,
    locale: entry.locale,
    slug: entry.slug,
    title: entry.title,
    data: (entry.data ?? {}) as Record<string, unknown>,
    alreadyPublished,
    organizationId: entry.organizationId,
  });
  if (refusal) {
    throw new PublishRefusedError(
      { entry: refusal.messageKey },
      {
        messageKey: refusal.messageKey,
        ...(refusal.params ? { params: { ...refusal.params } } : {}),
      },
    );
  }
}

/** What taking an entry off the site writes. */
const UNPUBLISHED = { status: "DRAFT", publishedAt: null, scheduledUnpublishAt: null } as const;

export function unpublishEntry(id: string): Promise<EntryWithComposition> {
  // "Who unpublished this, and when" is the question this milestone exists to
  // answer for content, and it is the one an editor asks first.
  return writeEntryTracked(
    id,
    UNPUBLISHED,
    // The fact, with the status: both doors that unpublish (the editor and the
    // schedule) come here. Only a move off a live page is one: unpublishing a
    // draft changes nothing a reader saw.
    async (tx, entry, before) => {
      if (before?.status === "PUBLISHED") {
        await emit(tx, ENTRY_UNPUBLISHED, await entryAddress(tx, entry));
      }
    },
  );
}

/** A publish-state write that records what it changed (M37 T37.1b). */
function writeEntryTracked(
  id: string,
  data: Prisma.EntryUpdateInput,
  alsoInTransaction?: (
    tx: Prisma.TransactionClient,
    after: EntryWithComposition,
    before: { publishedAt: Date | null; status: EntryStatus } | null,
  ) => Promise<void>,
): Promise<EntryWithComposition> {
  return prisma
    .$transaction(async (tx) => {
      const before = await tx.entry.findUnique({ where: { id } });
      const after = await tx.entry.update({ where: { id }, data, include: entryDetailInclude });
      await captureChange(tx, "entry", { before, after });
      if (alsoInTransaction) await alsoInTransaction(tx, after, before);
      return after;
    })
    .then((after) => {
      // Publishing and unpublishing change what the sitemap lists (F-417).
      // After the commit, debounced, never awaited: a status change must not
      // wait for a sitemap.
      requestSitemapRegeneration();
      return after;
    });
}

// --- scheduling (M16) -------------------------------------------------------

/** Set/clear an entry's publish/unpublish schedule. `undefined` leaves a field as-is. */
export function setEntrySchedule(
  id: string,
  schedule: { scheduledPublishAt?: Date | null; scheduledUnpublishAt?: Date | null },
): Promise<EntryWithComposition> {
  return prisma.entry.update({
    where: { id },
    data: {
      ...(schedule.scheduledPublishAt !== undefined
        ? { scheduledPublishAt: schedule.scheduledPublishAt }
        : {}),
      ...(schedule.scheduledUnpublishAt !== undefined
        ? { scheduledUnpublishAt: schedule.scheduledUnpublishAt }
        : {}),
    },
    include: entryDetailInclude,
  });
}

/** Entries due to be published (`scheduledPublishAt <= now`, still not published). */
export function findDuePublish(now: Date, limit = 100, exceptIds: readonly string[] = []) {
  return prisma.entry.findMany({
    where: {
      ...(exceptIds.length > 0 ? { id: { notIn: [...exceptIds] } } : {}),
      deletedAt: null,
      status: { not: "PUBLISHED" },
      scheduledPublishAt: { not: null, lte: now },
    },
    orderBy: { scheduledPublishAt: "asc" },
    take: limit,
  });
}

/** Entries due to be unpublished (`scheduledUnpublishAt <= now`, currently published). */
export function findDueUnpublish(now: Date, limit = 100, exceptIds: readonly string[] = []) {
  return prisma.entry.findMany({
    where: {
      ...(exceptIds.length > 0 ? { id: { notIn: [...exceptIds] } } : {}),
      deletedAt: null,
      status: "PUBLISHED",
      scheduledUnpublishAt: { not: null, lte: now },
    },
    orderBy: { scheduledUnpublishAt: "asc" },
    take: limit,
  });
}

/** The minimal shape the inheritance resolver needs from an entry. */
export interface InheritEntry {
  id: string;
  contentTypeId: string;
  status: string;
  data: unknown;
}

/**
 * A lean entry load for inheritance resolution (id + type + status + data only).
 * `publishedOnly` restricts to live entries — used by public reads so a draft
 * parent never leaks; the admin "effective" view passes `false` so authors can
 * preview inheritance from an unpublished parent.
 */
export async function findEntryForInherit(
  id: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<InheritEntry | null> {
  return prisma.entry.findFirst({
    where: {
      id,
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    select: { id: true, contentTypeId: true, status: true, data: true },
  });
}

/** A breadcrumb trail node's source data: identity + its parent-pointer data. */
export interface BreadcrumbNodeRow {
  id: string;
  contentTypeId: string;
  typeKey: string;
  title: string;
  slug: string;
  data: unknown;
  /** The reader's gate needs both (F-653): the storefront's organisation, and the grace rule's date. */
  organizationId: string;
  publishedAt: Date | null;
}

/** Load one entry as a breadcrumb node (id + type key + title/slug + data). */
export async function findBreadcrumbNode(
  id: string,
  opts: { publishedOnly?: boolean } = {},
): Promise<BreadcrumbNodeRow | null> {
  const row = await prisma.entry.findFirst({
    where: {
      id,
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    select: {
      id: true,
      contentTypeId: true,
      title: true,
      slug: true,
      data: true,
      organizationId: true,
      publishedAt: true,
      contentType: { select: { key: true } },
    },
  });
  return row
    ? {
        id: row.id,
        contentTypeId: row.contentTypeId,
        typeKey: row.contentType.key,
        title: row.title,
        slug: row.slug,
        data: row.data,
        organizationId: row.organizationId,
        publishedAt: row.publishedAt,
      }
    : null;
}

/**
 * The same rows for a whole ancestor chain, in ONE query (M44 T44.5b).
 *
 * The batched form of {@link findBreadcrumbNode}, and it exists because the
 * materialised path hands us every ancestor id at once — so a trail that used
 * to cost one query per level costs one query, whatever the depth.
 */
export async function findBreadcrumbNodes(
  ids: string[],
  opts: { publishedOnly?: boolean } = {},
): Promise<BreadcrumbNodeRow[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.entry.findMany({
    where: {
      id: { in: ids },
      deletedAt: null,
      ...(opts.publishedOnly ? { status: "PUBLISHED", ...PUBLIC_VISIBILITY } : {}),
    },
    select: {
      id: true,
      contentTypeId: true,
      title: true,
      slug: true,
      data: true,
      organizationId: true,
      publishedAt: true,
      contentType: { select: { key: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    contentTypeId: row.contentTypeId,
    typeKey: row.contentType.key,
    title: row.title,
    slug: row.slug,
    data: row.data,
    organizationId: row.organizationId,
    publishedAt: row.publishedAt,
  }));
}

/** `{ typeKey, slug }` for a set of entries (any status) — for cache-key busting. */
export async function findEntryPageKeys(
  ids: string[],
): Promise<{ typeKey: string; slug: string; locale: string }[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids } },
    select: { slug: true, locale: true, contentType: { select: { key: true } } },
  });
  return rows.map((r) => ({ typeKey: r.contentType.key, slug: r.slug, locale: r.locale }));
}

/**
 * Maps a set of entry ids to their content type's `key` (soft-deleted rows
 * excluded). Used by the write-time validator to check REFERENCE fields.
 */
export async function findEntryTypeKeys(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true, contentType: { select: { key: true } } },
  });
  return new Map(rows.map((r) => [r.id, r.contentType.key]));
}

export interface PublicEntrySummary {
  id: string;
  type: string;
  slug: string;
  title: string;
}

/**
 * Compact summaries for the PUBLISHED, non-deleted targets a reader may open
 * (reference resolution).
 *
 * `readable` is the reader's gate over `entries`, which this query names `e`
 * (`EntryReaderGate.sql("e")`). Required: a summary is the target's title and
 * slug, and without it a public entry named the members-only one it points at
 * to anybody (#336).
 */
export async function findPublishedEntrySummaries(
  ids: string[],
  readable: Prisma.Sql,
): Promise<PublicEntrySummary[]> {
  if (ids.length === 0) {
    return [];
  }
  return prisma.$queryRaw<PublicEntrySummary[]>(Prisma.sql`
    SELECT e.id, ct.key AS type, e.slug, e.title
    FROM entries e JOIN content_types ct ON ct.id = e.content_type_id
    WHERE e.id = ANY(${ids}::text[])
      AND e.deleted_at IS NULL AND e.status = 'PUBLISHED' AND e.is_template = false
      AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
      AND ${readable}
  `);
}

/**
 * The parent of each of these entries, by its id, where a reader may open the
 * parent: `readable` is their gate over it, named `e`. A draft parent is left out,
 * as a reference to a draft is.
 */
export async function findReadableParents(
  ids: readonly string[],
  readable: Prisma.Sql,
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ childId: string; parentId: string }[]>(Prisma.sql`
    SELECT child.id AS "childId", e.id AS "parentId"
    FROM entries child JOIN entries e ON e.id = child.parent_id
    WHERE child.id = ANY(${[...ids]}::text[])
      AND e.deleted_at IS NULL AND e.status = 'PUBLISHED' AND e.is_template = false
      AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
      AND ${readable}
  `);
  return new Map(rows.map((row) => [row.childId, row.parentId]));
}

/** A summary, and what its target's address on the site is made of. */
export interface AddressedEntrySummary extends PublicEntrySummary {
  path: string;
  seo: Prisma.JsonValue | null;
  contentTypeId: string;
  config: Prisma.JsonValue | null;
}

/** {@link findPublishedEntrySummaries}, for an answer that states where the targets live. */
export async function findAddressedEntrySummaries(
  ids: string[],
  readable: Prisma.Sql,
): Promise<AddressedEntrySummary[]> {
  if (ids.length === 0) {
    return [];
  }
  return prisma.$queryRaw<AddressedEntrySummary[]>(Prisma.sql`
    SELECT e.id, ct.key AS type, e.slug, e.title, e.path, e.seo,
           e.content_type_id AS "contentTypeId", ct.config
    FROM entries e JOIN content_types ct ON ct.id = e.content_type_id
    WHERE e.id = ANY(${ids}::text[])
      AND e.deleted_at IS NULL AND e.status = 'PUBLISHED' AND e.is_template = false
      AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
      AND ${readable}
  `);
}

export interface IndexableEntryRow {
  slug: string;
  updatedAt: Date;
  publishedAt: Date | null;
  seo: unknown;
  contentType: { key: string };
}

/**
 * Lean listing for the sitemap: every PUBLISHED, non-deleted entry whose content
 * type is routable (`isRoutable`), newest-first. Selects only the columns the
 * sitemap needs (slug/timestamps/seo/type key) so a large catalog stays cheap;
 * `noindex` is filtered in the service (it lives in the seo JSON).
 */
export function listIndexableEntries(): Promise<IndexableEntryRow[]> {
  return prisma.entry.findMany({
    // AC2: a restricted entry is absent from the sitemap, which is a public
    // document — being listed there is itself the disclosure.
    where: {
      status: "PUBLISHED",
      deletedAt: null,
      contentType: { isRoutable: true },
      ...PUBLIC_VISIBILITY,
    },
    select: {
      slug: true,
      updatedAt: true,
      publishedAt: true,
      seo: true,
      contentType: { select: { key: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
}

/**
 * The titles of the entries a refused publish has to name (#96), of the same
 * organisation as the entry that points at them. One outside it is left out:
 * the refusal names it by its id, which the caller's own entry already holds.
 */
export async function findReferencedTitles(
  fromEntryId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const from = await prisma.entry.findUnique({
    where: { id: fromEntryId },
    select: { organizationId: true },
  });
  if (!from) return new Map();
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids }, organizationId: from.organizationId },
    select: { id: true, title: true },
  });
  return new Map(rows.map((row) => [row.id, row.title]));
}

/** The subset of `ids` that are PUBLISHED and not soft-deleted (publish guard). */
export async function findPublishedEntryIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) {
    return new Set();
  }
  const rows = await prisma.entry.findMany({
    where: { id: { in: ids }, deletedAt: null, status: "PUBLISHED" },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}
