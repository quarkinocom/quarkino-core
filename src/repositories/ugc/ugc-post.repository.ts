import { prisma } from "../../database/prisma.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { UgcKind, UgcStatus } from "../../generated/prisma/enums.js";
import { emit } from "../../services/events/emit.js";
import { REVIEW_MODERATED } from "../../modules/engagement/public/events.js";

/**
 * Persistence for the generic UGC engine (M24) — reviews and comments share one
 * table (`ugc_posts`). Field validation, body sanitization, threading rules, and
 * the moderation lifecycle live in the service layer; this stays schema-agnostic.
 */

export interface CreateUgcPostInput {
  /** The organisation of the entry this post hangs off — never the request's. */
  organizationId: string;
  kind: UgcKind;
  entryId: string;
  userId?: string | null;
  parentId?: string | null;
  rootId?: string | null;
  rating?: number | null;
  title?: string | null;
  bodySource: string;
  bodyHtml: string;
  bodyFormat?: string;
  authorName?: string | null;
  authorEmail?: string | null;
  authorMobile?: string | null;
  authorTel?: string | null;
  authorWebsite?: string | null;
  authorCompany?: string | null;
  authorCountry?: string | null;
  attachmentAssetId?: string | null;
  isPrivate?: boolean;
  /** The author's own choice (F-074); set with `isPrivate` when the author makes it. */
  authorPrivate?: boolean;
  isOfficial?: boolean;
  status?: UgcStatus;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Write a post into the organisation of the ENTRY it hangs off (#707).
 *
 * A visitor posting a review carries no acting organisation, so the site used
 * to pin root — while `listUgcPage` and every moderation counter narrowed by
 * the acting one, which made those reads exact and empty for any organisation
 * but root. The organisation of a post is not a fact about the visitor; it is a
 * fact about the entry they posted on, and the caller has already loaded it in
 * order to check the entry is published at all.
 *
 * Required in {@link CreateUgcPostInput} on purpose: the column defaults to
 * `org_root` in the schema, so an omission is indistinguishable at runtime from
 * the constant that was here before. The type is what keeps it out.
 */
export function createUgcPost(input: CreateUgcPostInput) {
  return prisma.ugcPost.create({
    data: {
      organizationId: input.organizationId,
      kind: input.kind,
      entryId: input.entryId,
      userId: input.userId ?? null,
      parentId: input.parentId ?? null,
      rootId: input.rootId ?? null,
      rating: input.rating ?? null,
      title: input.title ?? null,
      bodySource: input.bodySource,
      bodyHtml: input.bodyHtml,
      ...(input.bodyFormat ? { bodyFormat: input.bodyFormat } : {}),
      authorName: input.authorName ?? null,
      authorEmail: input.authorEmail ?? null,
      authorMobile: input.authorMobile ?? null,
      authorTel: input.authorTel ?? null,
      authorWebsite: input.authorWebsite ?? null,
      authorCompany: input.authorCompany ?? null,
      authorCountry: input.authorCountry ?? null,
      attachmentAssetId: input.attachmentAssetId ?? null,
      ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
      ...(input.authorPrivate !== undefined ? { authorPrivate: input.authorPrivate } : {}),
      ...(input.isOfficial !== undefined ? { isOfficial: input.isOfficial } : {}),
      ...(input.status ? { status: input.status } : {}),
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
}

export function findUgcPostById(id: string) {
  return prisma.ugcPost.findUnique({ where: { id } });
}

/**
 * One post, narrowed by the acting organisation (#957, #1062).
 *
 * The moderation QUEUE narrowed and every by-id operation beside it did not —
 * read, moderate, privatise and reply. The ids are not secret either: the
 * public UGC read hands out `id` for every approved comment on any storefront,
 * so the correctly-scoped queue was no defence at all. The operator never
 * needed the list.
 */
export function findUgcPostInOrganization(id: string, access: OrgReach) {
  return prisma.ugcPost.findFirst({
    where: { id, ...whereForOrg(access.orgScope, access.organizationId) },
  });
}

/** A post scoped to its author — the "manage my own" read/edit path. */
export function findUgcPostForUser(id: string, userId: string) {
  return prisma.ugcPost.findFirst({ where: { id, userId, deletedAt: null } });
}

/**
 * 🔴 #251 (F-067): a post is public only while its author's account is. A
 * deactivated or erased account's comments and reviews leave every public
 * thread, list, count and average, as its profile does; reactivating brings
 * them back. A guest post (no account) is unaffected: an erased account's own
 * posts are deleted with it, so a null `userId` is never a former author here.
 */
const PUBLIC_AUTHOR = {
  OR: [{ userId: null }, { user: { status: "ACTIVE", deletedAt: null } }],
} as const satisfies Prisma.UgcPostWhereInput;

/**
 * Approved, public, not deleted, and by an author whose account is live. Every
 * public read and aggregate goes through this one constant (#251); moderation,
 * export and the author's own list do not.
 */
const APPROVED_PUBLIC = {
  status: "APPROVED",
  isPrivate: false,
  deletedAt: null,
  AND: [PUBLIC_AUTHOR],
} as const satisfies Prisma.UgcPostWhereInput;

/**
 * The whole approved thread for a root post, one indexed query (no N+1). By
 * convention the root itself carries a null `rootId` (only descendants point back
 * to it), so the thread = the root (by id) plus everything whose `rootId` is it.
 */
export function listApprovedThreadByRoot(rootId: string) {
  return prisma.ugcPost.findMany({
    where: { ...APPROVED_PUBLIC, OR: [{ id: rootId }, { rootId }] },
    orderBy: { createdAt: "asc" },
  });
}

/** Top-level approved posts for an entry (the service assembles nested replies). */
export function listApprovedTopLevel(entryId: string, kind: UgcKind, skip = 0, take = 20) {
  return prisma.ugcPost.findMany({
    where: {
      entryId,
      kind,
      parentId: null,
      ...APPROVED_PUBLIC,
    },
    orderBy: { createdAt: "desc" },
    skip,
    take,
  });
}

export type CommentSort = "newest" | "oldest";
export type ReviewSort = "recent" | "top" | "helpful";

/** Approved root comments for an entry (paginated), the public thread heads. */
export function listApprovedRootComments(
  entryId: string,
  opts: { skip?: number; take?: number; sort?: CommentSort } = {},
) {
  return prisma.ugcPost.findMany({
    where: { entryId, kind: "COMMENT", parentId: null, ...APPROVED_PUBLIC },
    orderBy: { createdAt: opts.sort === "oldest" ? "asc" : "desc" },
    skip: opts.skip ?? 0,
    take: opts.take ?? 20,
  });
}

export function countApprovedRootComments(entryId: string): Promise<number> {
  return prisma.ugcPost.count({
    where: { entryId, kind: "COMMENT", parentId: null, ...APPROVED_PUBLIC },
  });
}

/**
 * All approved, non-private descendants of the given root comments, in one
 * indexed query (no N+1) — the service nests them under their roots to maxDepth.
 */
export function listApprovedDescendants(rootIds: string[]) {
  if (rootIds.length === 0) return Promise.resolve([]);
  return prisma.ugcPost.findMany({
    where: { rootId: { in: rootIds }, ...APPROVED_PUBLIC },
    orderBy: { createdAt: "asc" },
  });
}

const REVIEW_ORDER: Record<ReviewSort, Prisma.UgcPostOrderByWithRelationInput[]> = {
  recent: [{ createdAt: "desc" }],
  top: [{ rating: "desc" }, { createdAt: "desc" }],
  helpful: [{ likeCount: "desc" }, { createdAt: "desc" }],
};

/** Approved reviews for an entry (paginated + sortable). */
export function listApprovedReviews(
  entryId: string,
  opts: { skip?: number; take?: number; sort?: ReviewSort } = {},
) {
  return prisma.ugcPost.findMany({
    where: { entryId, kind: "REVIEW", ...APPROVED_PUBLIC },
    orderBy: REVIEW_ORDER[opts.sort ?? "recent"],
    skip: opts.skip ?? 0,
    take: opts.take ?? 20,
  });
}

export function countApprovedReviews(entryId: string): Promise<number> {
  return prisma.ugcPost.count({ where: { entryId, kind: "REVIEW", ...APPROVED_PUBLIC } });
}

/**
 * Approved, non-private comments on an entry that the thread SHOWS — the page
 * aggregate (F-442).
 *
 * A comment counts when it is public and every ancestor above it is too, to the
 * depth the type renders: answers under a withdrawn root or a withdrawn reply
 * vanish from the thread, and they must leave the count with them. A plain count
 * of approved rows kept them.
 */
export async function countApprovedComments(entryId: string, maxDepth: number): Promise<number> {
  // Level by level, one query per level of the thread (the type renders at most a
  // few), following only the ids that are themselves shown.
  let level = await prisma.ugcPost.findMany({
    where: { entryId, kind: "COMMENT", parentId: null, ...APPROVED_PUBLIC },
    select: { id: true },
  });
  let total = 0;
  for (let depth = 1; level.length > 0; depth += 1) {
    total += level.length;
    if (depth + 1 > maxDepth) break;
    level = await prisma.ugcPost.findMany({
      where: {
        entryId,
        kind: "COMMENT",
        parentId: { in: level.map((p) => p.id) },
        ...APPROVED_PUBLIC,
      },
      select: { id: true },
    });
  }
  return total;
}

/** Per-star counts (1..5-ish) over APPROVED, non-private reviews — the aggregate breakdown. */
export async function ratingBreakdown(entryId: string): Promise<Record<number, number>> {
  const grouped = await prisma.ugcPost.groupBy({
    by: ["rating"],
    where: { entryId, kind: "REVIEW", rating: { not: null }, ...APPROVED_PUBLIC },
    _count: { _all: true },
  });
  const out: Record<number, number> = {};
  for (const row of grouped) {
    if (row.rating != null) out[row.rating] = row._count._all;
  }
  return out;
}

/** A user's own posts across every status (their "my comments" list). */
/**
 * A page of a user's own posts **and the total that describes it** (#900).
 *
 * One `where`, used twice, returned together — rather than a `findMany` here
 * and a `count` the caller fetches separately. The separate count was the
 * defect: `listOwnPosts` passed the list contract's resolved filter to the page
 * and called an unfiltered `countUgcPostsForUser`, so a narrowed request got
 * three rows and a total of thirty, and a client paging on that total walks off
 * the end of the set.
 *
 * Returning both is what makes it unrepeatable. A shared `where` constant still
 * lets the next caller pass it to one of the two; there is nothing here to pass
 * it to. The shape is `listUserNotificationsPage`'s, which had already reached
 * the same answer from #531.
 */
/**
 * The config of the type each own post was written under — one join, not a read
 * per row. The author's list masks a SPAM post as what a clean post on THAT
 * surface would have been (#1104), and the list spans many entries, each typed
 * with its own moderation.
 */
const OWN_POST_INCLUDE = {
  entry: { select: { contentType: { select: { config: true } } } },
} satisfies Prisma.UgcPostInclude;

export type OwnUgcPostRow = Prisma.UgcPostGetPayload<{ include: typeof OWN_POST_INCLUDE }>;

export async function listUgcPostsForUser(
  userId: string,
  skip = 0,
  take = 20,
  list: {
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.UgcPostWhereInput;
    orderBy?: Prisma.UgcPostOrderByWithRelationInput[];
  } = {},
): Promise<{ rows: OwnUgcPostRow[]; total: number }> {
  const where: Prisma.UgcPostWhereInput = { ...(list.filter ?? {}), userId, deletedAt: null };
  const [rows, total] = await prisma.$transaction([
    prisma.ugcPost.findMany({
      where,
      orderBy: list.orderBy ?? { createdAt: "desc" },
      skip,
      take,
      include: OWN_POST_INCLUDE,
    }),
    prisma.ugcPost.count({ where }),
  ]);
  return { rows, total };
}

/** A user's APPROVED, non-private posts — the public feed on their profile page. */
/** How many of this user's posts the public profile page can show. */
export function countApprovedByUser(userId: string): Promise<number> {
  return prisma.ugcPost.count({
    where: { userId, status: "APPROVED", isPrivate: false, deletedAt: null },
  });
}

export function listApprovedByUser(userId: string, skip = 0, take = 20) {
  return prisma.ugcPost.findMany({
    where: { userId, status: "APPROVED", isPrivate: false, deletedAt: null },
    orderBy: { createdAt: "desc" },
    skip,
    take,
    select: {
      id: true,
      kind: true,
      rating: true,
      title: true,
      bodyHtml: true,
      createdAt: true,
      entry: { select: { title: true } },
    },
  });
}

/** Whether a user already has a (non-deleted) REVIEW on an entry — one-per-user guard. */
export async function userHasReviewOnEntry(entryId: string, userId: string): Promise<boolean> {
  const existing = await prisma.ugcPost.findFirst({
    where: { entryId, userId, kind: "REVIEW", deletedAt: null },
    select: { id: true },
  });
  return existing !== null;
}

/**
 * Whether the same author (by user or, for a guest, by IP) posted an identical
 * body on this entry within the recent window — the spam duplicate heuristic.
 */
export async function hasRecentDuplicate(params: {
  entryId: string;
  bodySource: string;
  userId?: string | null;
  ip?: string | null;
  since: Date;
}): Promise<boolean> {
  const author =
    params.userId != null
      ? { userId: params.userId }
      : params.ip
        ? { userId: null, ip: params.ip }
        : null;
  if (!author) return false; // an anonymous, IP-less caller can't be de-duped
  const existing = await prisma.ugcPost.findFirst({
    where: {
      entryId: params.entryId,
      bodySource: params.bodySource,
      createdAt: { gte: params.since },
      ...author,
    },
    select: { id: true },
  });
  return existing !== null;
}

/**
 * The entries that carry an account's approved, public posts, whatever the
 * account's status (#251): the pages to refresh when the account is
 * deactivated, reactivated or erased. Read by the account, on its
 * `userId` index, across
 * every organisation it posted in.
 */
export async function listEntryIdsWithPublicPostsBy(userId: string): Promise<string[]> {
  const rows = await prisma.ugcPost.findMany({
    where: { userId, status: "APPROVED", isPrivate: false, deletedAt: null },
    distinct: ["entryId"],
    select: { entryId: true },
  });
  return rows.map((row) => row.entryId);
}

/**
 * Average rating + count over APPROVED, non-private, non-deleted REVIEWs for an
 * entry. Comments and pending/rejected rows never count toward the aggregate.
 */
export async function ratingSummary(
  entryId: string,
): Promise<{ average: number | null; count: number }> {
  const agg = await prisma.ugcPost.aggregate({
    where: {
      entryId,
      kind: "REVIEW",
      rating: { not: null },
      ...APPROVED_PUBLIC,
    },
    _avg: { rating: true },
    _count: { rating: true },
  });
  return { average: agg._avg.rating, count: agg._count.rating };
}

export interface ModerationFilter {
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
  status?: UgcStatus;
  kind?: UgcKind;
  entryId?: string;
  userId?: string;
  reportedOnly?: boolean;
  /** Only these posts (a label filter's ids, F-230). */
  ids?: readonly string[];
  skip?: number;
  take?: number;
}

function moderationWhere(filter: ModerationFilter): Prisma.UgcPostWhereInput {
  return {
    deletedAt: null,
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.entryId ? { entryId: filter.entryId } : {}),
    ...(filter.userId ? { userId: filter.userId } : {}),
    ...(filter.reportedOnly ? { reportCount: { gt: 0 } } : {}),
    ...(filter.ids ? { id: { in: [...filter.ids] } } : {}),
  };
}

/** The moderation queue — every status visible, newest first, with a total. */
export async function listForModeration(filter: ModerationFilter) {
  const where = { ...moderationWhere(filter), ...whereForOrg("own_org", filter.organizationId) };
  const [items, total] = await prisma.$transaction([
    prisma.ugcPost.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: filter.skip ?? 0,
      take: filter.take ?? 20,
    }),
    prisma.ugcPost.count({ where }),
  ]);
  return { items, total };
}

/** Count posts awaiting moderation (PENDING) — the nav/dashboard "pending" badge. */
export function countPendingUgc(organizationId: string): Promise<number> {
  return prisma.ugcPost.count({
    where: { status: "PENDING", deletedAt: null, ...whereForOrg("own_org", organizationId) },
  });
}

/** Count approved posts carrying open community reports — the "reported" badge. */
export function countReportedUgc(organizationId: string): Promise<number> {
  return prisma.ugcPost.count({
    where: {
      status: "APPROVED",
      reportCount: { gt: 0 },
      deletedAt: null,
      ...whereForOrg("own_org", organizationId),
    },
  });
}

/** The most recently created posts (admin "recent UGC" widget). */
export function listRecentUgc(limit: number, organizationId: string) {
  return prisma.ugcPost.findMany({
    where: { deletedAt: null, ...whereForOrg("own_org", organizationId) },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      kind: true,
      status: true,
      rating: true,
      bodySource: true,
      reportCount: true,
      createdAt: true,
      entry: { select: { title: true } },
    },
  });
}

/** The most-reported approved posts (admin "top reported" widget). */
export function listTopReportedUgc(limit: number, organizationId: string) {
  return prisma.ugcPost.findMany({
    where: {
      status: "APPROVED",
      reportCount: { gt: 0 },
      deletedAt: null,
      ...whereForOrg("own_org", organizationId),
    },
    orderBy: { reportCount: "desc" },
    take: limit,
    select: {
      id: true,
      kind: true,
      bodySource: true,
      reportCount: true,
      createdAt: true,
      entry: { select: { title: true } },
    },
  });
}

/** The whole thread for a root, EVERY status (admin detail view — not public-scoped). */
export function listThreadByRootAllStatuses(rootId: string, organizationId: string) {
  return prisma.ugcPost.findMany({
    where: {
      deletedAt: null,
      OR: [{ id: rootId }, { rootId }],
      ...whereForOrg("own_org", organizationId),
    },
    orderBy: { createdAt: "asc" },
  });
}

/** Apply a moderation decision (approve/reject/spam) with an audit stamp. */
export function setUgcPostStatus(
  id: string,
  status: UgcStatus,
  moderatedById: string,
  moderationNote?: string | null,
) {
  return writeStatusStated(id, {
    status,
    moderatedById,
    moderatedAt: new Date(),
    moderationNote: moderationNote ?? null,
  });
}

/**
 * A post's status write, and, for a review whose status it moved, the fact
 * (`engagement.review.moderated`) in the same transaction. The status before
 * is the transaction's own read, so a decision repeated states nothing.
 */
function writeStatusStated(
  id: string,
  data: Prisma.UgcPostUncheckedUpdateInput & { status: UgcStatus },
) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.ugcPost.findUnique({ where: { id }, select: { status: true } });
    const after = await tx.ugcPost.update({ where: { id }, data });
    if (after.kind === "REVIEW" && before?.status !== after.status) {
      await emit(tx, REVIEW_MODERATED, {
        postId: after.id,
        entryId: after.entryId,
        organizationId: after.organizationId,
        status: after.status,
        ...(await livePageOf(tx, after)),
      });
    }
    return after;
  });
}

/** The address of a live entry's page, as the entry's own events carry it; of a draft or a trashed one, none. */
async function livePageOf(
  tx: Prisma.TransactionClient,
  post: { entryId: string; organizationId: string },
) {
  const entry = await tx.entry.findFirst({
    where: { id: post.entryId, ...whereForOrg("own_org", post.organizationId) },
    select: {
      status: true,
      deletedAt: true,
      slug: true,
      locale: true,
      contentType: { select: { key: true } },
    },
  });
  if (entry?.status !== "PUBLISHED" || entry.deletedAt) return {};
  return { typeKey: entry.contentType.key, slug: entry.slug, entryLocale: entry.locale };
}

/**
 * Edit an author's own post body (marks `editedAt`) — only if the post is STILL
 * in the state the edit was decided on (F-441).
 *
 * The service reads the post, checks it is editable and then writes; without the
 * condition repeated in the write, an edit lands on a post a moderator approved
 * in between. `null` is a lost race. The condition is the status read, an
 * undeleted row, and the edit window.
 */
export async function updateUgcPostBody(
  id: string,
  data: {
    bodySource: string;
    bodyHtml: string;
    bodyFormat?: string;
    title?: string | null;
    /** Set when the edit is itself caught as spam (F-440). */
    status?: "SPAM";
  },
  guard: { status: UgcStatus; windowStart: Date; organizationId: string },
) {
  const claimed = await prisma.ugcPost.updateMany({
    where: {
      id,
      status: guard.status,
      deletedAt: null,
      createdAt: { gte: guard.windowStart },
      ...whereForOrg("own_org", guard.organizationId),
    },
    data: {
      bodySource: data.bodySource,
      bodyHtml: data.bodyHtml,
      ...(data.bodyFormat ? { bodyFormat: data.bodyFormat } : {}),
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.status ? { status: data.status } : {}),
      editedAt: new Date(),
    },
  });
  if (claimed.count !== 1) return null;
  return prisma.ugcPost.findUnique({ where: { id } });
}

/** Soft-delete a post (keeps the row for thread integrity + audit). */
export function softDeleteUgcPost(id: string) {
  return prisma.ugcPost.update({ where: { id }, data: { deletedAt: new Date() } });
}

/** Toggle a post's admin-only visibility (Quark can_send_private). */
export function setUgcPostPrivate(id: string, isPrivate: boolean) {
  return prisma.ugcPost.update({ where: { id }, data: { isPrivate } });
}

/** Auto-hold a post for re-moderation (crossed the community-report threshold). */
export function autoHoldUgcPost(id: string, note: string) {
  return writeStatusStated(id, { status: "PENDING", moderationNote: note });
}
