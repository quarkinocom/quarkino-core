import { findReadableEntry, type EntryReader } from "../../modules/content/public/readers.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import {
  countApprovedReviews,
  countApprovedRootComments,
  listApprovedDescendants,
  listApprovedReviews,
  listApprovedRootComments,
  ratingBreakdown,
  ratingSummary,
  type CommentSort,
  type ReviewSort,
} from "../../repositories/ugc/ugc-post.repository.js";
import { myReactionsFor } from "../../repositories/ugc/ugc-reaction.repository.js";
import { ifDisplayed } from "./display-gate.js";
import { acceptsReplyAt, ROOT_DEPTH } from "./thread-depth.js";
import { assertUgcEnabled } from "./ugc-config.service.js";
import { NotFoundError } from "../../utils/app-error.js";
import { localeOrDefault } from "../i18n/locale-settings.js";
import { findPaidBuyers } from "../organization/order-references.js";
import { getReviewSettings } from "../settings/ugc-settings.js";

/**
 * The public UGC read side (M24 T24.5): approved, non-private comments (threaded)
 * and reviews (with an aggregate), for the storefront. Only display fields leave
 * this layer — a post's email/mobile/tel/ip and the author's user id never do,
 * and a private or non-approved post is invisible. A logged-in viewer additionally
 * gets their own reaction on each item.
 */

interface RawPost {
  id: string;
  kind: string;
  parentId: string | null;
  rootId: string | null;
  rating: number | null;
  title: string | null;
  bodyHtml: string;
  bodyFormat: string;
  authorName: string | null;
  authorCompany: string | null;
  authorCountry: string | null;
  authorWebsite: string | null;
  isOfficial: boolean;
  likeCount: number;
  dislikeCount: number;
  createdAt: Date;
  editedAt: Date | null;
}

export interface PublicUgcItem {
  id: string;
  kind: string;
  rating: number | null;
  title: string | null;
  bodyHtml: string;
  bodyFormat: string;
  authorName: string | null;
  authorCompany: string | null;
  authorCountry: string | null;
  authorWebsite: string | null;
  isOfficial: boolean;
  likeCount: number;
  dislikeCount: number;
  myReaction: number;
  createdAt: string;
  editedAt: string | null;
  replies?: PublicUgcItem[];
}

function toPublicItem(post: RawPost, myReactions: Record<string, number>): PublicUgcItem {
  return {
    id: post.id,
    kind: post.kind,
    rating: post.rating,
    title: post.title,
    bodyHtml: post.bodyHtml,
    bodyFormat: post.bodyFormat,
    authorName: post.authorName,
    authorCompany: post.authorCompany,
    authorCountry: post.authorCountry,
    authorWebsite: post.authorWebsite,
    isOfficial: post.isOfficial,
    likeCount: post.likeCount,
    dislikeCount: post.dislikeCount,
    myReaction: myReactions[post.id] ?? 0,
    createdAt: post.createdAt.toISOString(),
    editedAt: post.editedAt?.toISOString() ?? null,
  };
}

/** Resolve a UGC-enabled, publicly-displayed entry, or 404. Returns null-ish when display is off. */
async function resolveEntry(typeKey: string, slug: string, locale: string, reader: EntryReader) {
  const type = await findContentTypeByKey(typeKey);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = assertUgcEnabled(type.config);
  // 🔒 The reader's own gate (F-054): a members-only entry, or another shop's,
  // is the same 404 as one that does not exist.
  const entry = await findReadableEntry(type.id, slug, locale, reader);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });
  return { entry, config };
}

function readerOf(opts: ReadOptions): EntryReader {
  return { userId: opts.viewerId ?? null, storefront: opts.storefront ?? null };
}

const PAGE_MAX = 100;
function paginate(page = 1, pageSize = 20) {
  const take = Math.min(Math.max(pageSize, 1), PAGE_MAX);
  return { take, skip: (Math.max(page, 1) - 1) * take, page: Math.max(page, 1), pageSize: take };
}

export interface ReadOptions {
  page?: number;
  pageSize?: number;
  viewerId?: string | null;
  locale?: string;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront?: string | null;
}

export interface PublicUgcPage {
  items: PublicUgcItem[];
  total: number;
  page: number;
  pageSize: number;
}

export async function getPublicComments(
  typeKey: string,
  slug: string,
  opts: ReadOptions & { sort?: CommentSort } = {},
): Promise<PublicUgcPage> {
  const { entry, config } = await resolveEntry(
    typeKey,
    slug,
    await localeOrDefault(opts.locale),
    readerOf(opts),
  );
  const { take, skip, page, pageSize } = paginate(opts.page, opts.pageSize);

  return ifDisplayed(config, { items: [], total: 0, page, pageSize }, async () => {
    const [roots, total] = await Promise.all([
      listApprovedRootComments(entry.id, { skip, take, sort: opts.sort }),
      countApprovedRootComments(entry.id),
    ]);
    const rootIds = roots.map((r) => r.id);
    const descendants = await listApprovedDescendants(rootIds);

    const allIds = [...rootIds, ...descendants.map((d) => d.id)];
    const myReactions = opts.viewerId ? await myReactionsFor(allIds, opts.viewerId) : {};

    const items = roots.map((root) =>
      nestThread(root, descendants as RawPost[], config.maxDepth, myReactions),
    );
    return { items, total, page, pageSize };
  });
}

/** Build a root's reply tree from the flat descendant list, capped at maxDepth. */
function nestThread(
  root: RawPost,
  descendants: RawPost[],
  maxDepth: number,
  myReactions: Record<string, number>,
): PublicUgcItem {
  const byParent = new Map<string, RawPost[]>();
  for (const d of descendants) {
    if (!d.parentId) continue;
    const list = byParent.get(d.parentId) ?? [];
    list.push(d);
    byParent.set(d.parentId, list);
  }
  const build = (post: RawPost, depth: number): PublicUgcItem => {
    const item = toPublicItem(post, myReactions);
    // The same predicate the writer uses (#960): what may be written is what
    // is rendered, by construction rather than by two comparisons agreeing.
    if (acceptsReplyAt(depth, maxDepth)) {
      const children = byParent.get(post.id) ?? [];
      if (children.length > 0) item.replies = children.map((c) => build(c, depth + 1));
    }
    return item;
  };
  return build(root, ROOT_DEPTH);
}

export interface ReviewSummary {
  average: number | null;
  count: number;
  breakdown: Record<number, number>;
}

/** A review as the public reads it: a post, and whether its author bought the item. */
export interface PublicReviewItem extends PublicUgcItem {
  /**
   * True only where the shop marks reviews and the author has a paid order
   * holding the product, in any of its languages. False for a guest's review.
   */
  verifiedPurchase: boolean;
}

export interface PublicReviewsPage extends PublicUgcPage {
  items: PublicReviewItem[];
  summary: ReviewSummary;
}

/**
 * The summary a withdrawn surface answers with.
 *
 * Deliberately the same thing an entry with no reviews produces — `{}` is what
 * `ratingBreakdown` returns for an empty group-by — so a client renders "no
 * reviews" rather than a special case, and the switch discloses nothing about
 * what is behind it.
 */
const NO_SUMMARY: ReviewSummary = { average: null, count: 0, breakdown: {} };

export async function getPublicReviews(
  typeKey: string,
  slug: string,
  opts: ReadOptions & { sort?: ReviewSort } = {},
): Promise<PublicReviewsPage> {
  const { entry, config } = await resolveEntry(
    typeKey,
    slug,
    await localeOrDefault(opts.locale),
    readerOf(opts),
  );
  const { take, skip, page, pageSize } = paginate(opts.page, opts.pageSize);

  // 🔴 #899. The aggregate used to be computed HERE, above the switch, and
  // returned whether or not the surface was displayed — so an operator who
  // turned reviews off withdrew the list and kept publishing the stars. It is
  // inside the callback now, which is the whole point of `ifDisplayed`.
  return ifDisplayed(
    config,
    { items: [], summary: NO_SUMMARY, total: 0, page, pageSize },
    async () => {
      const [summaryAgg, breakdown, reviews, total] = await Promise.all([
        ratingSummary(entry.id),
        ratingBreakdown(entry.id),
        listApprovedReviews(entry.id, { skip, take, sort: opts.sort }),
        countApprovedReviews(entry.id),
      ]);
      // The operator's official answer to a review is a comment filed under it
      // (F-220). It was accepted, mailed to the reviewer and then never read
      // back; the same nesting as the comments' thread shows it, to the same
      // depth.
      const descendants = await listApprovedDescendants(reviews.map((r) => r.id));
      const myReactions = opts.viewerId
        ? await myReactionsFor(
            [...reviews.map((r) => r.id), ...descendants.map((d) => d.id)],
            opts.viewerId,
          )
        : {};
      // "Bought this item", when the shop has turned it on: asked of the order
      // keeper for this page's authors only, and said as a yes or no. The
      // author's id is the question and never leaves this layer.
      const { verifiedPurchase: badge } = await getReviewSettings();
      const authors = [...new Set(reviews.flatMap((r) => (r.userId ? [r.userId] : [])))];
      const buyers = badge ? await findPaidBuyers(entry.id, authors) : new Set<string>();
      const items = reviews.map((r) => ({
        ...nestThread(r, descendants as RawPost[], config.maxDepth, myReactions),
        verifiedPurchase: r.userId !== null && buyers.has(r.userId),
      }));
      return { items, summary: { ...summaryAgg, breakdown }, total, page, pageSize };
    },
  );
}
