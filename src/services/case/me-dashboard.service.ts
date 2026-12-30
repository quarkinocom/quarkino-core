import { prisma } from "../../database/prisma.js";
import { listCasesForUser } from "../../repositories/case/case.repository.js";
import {
  countUnreadNotifications,
  listUserNotificationsPage,
  markNotificationsRead,
} from "../../repositories/notifications/user-notification.repository.js";
import {
  countSavedArticles,
  countSavedArticlesByType,
  listSavedArticles,
  removeSavedArticle,
  saveArticle,
} from "../../repositories/case/saved-article.repository.js";
import { BadRequestError } from "../../utils/app-error.js";
import { PUBLIC_VIEWER, whereFor } from "../authz/visibility.js";
import {
  entryReaderGate,
  listedEntriesOf,
  listPublishedEntries,
} from "../../modules/content/public/readers.js";
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from "../../models/common.schemas.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { publishNotificationsRead } from "../notifications/inbox-kind.js";
import { computeProfileCompletion } from "../user/profile-fields/completion.js";

/** Content-type keys the dashboard composite reads (if they exist in this instance). */
const ANNOUNCEMENT_TYPE = "dashboard_announcement";
const FAQ_TYPE = "faq";

/** The size asked for, up to what the routes' schema documents and takes. */
const pageSizeOf = (asked: number | undefined): number =>
  Math.min(asked && asked > 0 ? Math.floor(asked) : PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX);

// --- Notification feed (M22 T22.5) -----------------------------------------

export async function getNotificationFeed(
  userId: string,
  opts: { page?: number; pageSize?: number } = {},
) {
  const page = opts.page && opts.page > 0 ? Math.floor(opts.page) : 1;
  const pageSize = pageSizeOf(opts.pageSize);
  // 🔴 `total` was missing (#531 AC9). The feed took `page` and `pageSize` and
  // answered with neither, so a client that received twenty notifications had
  // no way to learn there were two hundred — the silent-truncation shape #531
  // was raised on. Invisible until #922 closed this root, because the rule that
  // finds it reads response schemas and there was no schema to read.
  const [{ rows, total }, unreadCount] = await Promise.all([
    listUserNotificationsPage(userId, { skip: (page - 1) * pageSize, take: pageSize }),
    countUnreadNotifications(userId),
  ]);
  return {
    unreadCount,
    total,
    page,
    pageSize,
    notifications: rows.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      data: n.data,
      read: n.readAt !== null,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

/** Mark some (or, with no ids, all) of the user's notifications read; returns the new unread count. */
export async function markFeedRead(
  userId: string,
  ids?: string[],
): Promise<{ unreadCount: number }> {
  await markNotificationsRead(userId, ids);
  // M81 T81.5: the person's other devices drop their badge. After the write.
  // Nothing was chosen, nothing changed: there is nothing to tell them (F-553).
  if (ids === undefined || ids.length > 0) await publishNotificationsRead(userId, ids);
  return { unreadCount: await countUnreadNotifications(userId) };
}

// --- Saved articles ---------------------------------------------------------

export async function listSavedArticlesForUser(
  userId: string,
  opts: { page?: number; pageSize?: number; type?: string } = {},
  /** The origin the pictures' addresses are made absolute against. */
  baseUrl = "",
) {
  const page = opts.page && opts.page > 0 ? Math.floor(opts.page) : 1;
  const pageSize = pageSizeOf(opts.pageSize);
  const gate = await entryReaderGate(userId);
  const [rows, total] = await Promise.all([
    listSavedArticles(userId, gate.sql("e"), {
      skip: (page - 1) * pageSize,
      take: pageSize,
      typeKey: opts.type,
    }),
    countSavedArticles(userId, gate.sql("e"), opts.type),
  ]);
  const listed = await listedEntriesOf(
    rows.map((row) => row.entry),
    baseUrl,
  );
  // Nothing is dropped here: the gate's SQL holds its date rules too (#265), so
  // a page is full while there are rows for it and `total` counts the same ones.
  const articles = rows.map((r) => ({
    entryId: r.entryId,
    title: r.entry.title,
    slug: r.entry.slug,
    // `type` is the older name of `typeKey`, kept for the clients that read it.
    type: r.entry.contentType.key,
    ...listed.get(r.entryId)!,
    savedAt: r.createdAt.toISOString(),
  }));
  return { articles, total, page, pageSize };
}

export async function saveArticleForUser(userId: string, entryId: string): Promise<void> {
  // 🔒 Only an article the person may read (F-055): published, not restricted
  // to a role, not a template, and not behind an entitlement they lack. One
  // refusal for all of them, so a save cannot test whether a gated id exists.
  const entry = await prisma.entry.findFirst({
    where: { id: entryId, deletedAt: null, status: "PUBLISHED", ...whereFor(PUBLIC_VIEWER) },
    select: { id: true, organizationId: true, data: true, publishedAt: true },
  });
  const readable = entry && (await entryReaderGate(userId)).allows(entry);
  if (!readable) throw new BadRequestError({ messageKey: "case.only_a_published_article_can_be" });
  await saveArticle(userId, entryId);
}

/** The saved list's own counts, by content type: only what the person may still read (F-055). */
async function countReadableSavedByType(userId: string) {
  return countSavedArticlesByType(userId, (await entryReaderGate(userId)).sql("e"));
}

export async function removeSavedArticleForUser(userId: string, entryId: string): Promise<void> {
  await removeSavedArticle(userId, entryId);
}

// --- Profile completion -----------------------------------------------------

/**
 * A 0–100 completeness signal, from the REGISTRY (M58 T58.6, #174).
 *
 * It was four hardcoded booleans, one of which was "has a case" — so a person
 * who had answered every question they were asked was shown 75%, and a
 * white-label instance defining its own profile fields was not measured at all.
 * Both are `computeProfileCompletion`'s problem now; the shape of the answer is
 * unchanged, so no consumer moves.
 */
export async function getProfileCompletion(userId: string): Promise<{ percent: number }> {
  return computeProfileCompletion(userId);
}

// --- Dashboard composite ----------------------------------------------------

/** Where the home page's announcements are read for, and in which language. */
export interface DashboardReadContext {
  /** The reader's language (`resolveRequestLocale`): only entries written in it are shown. */
  locale: string;
  /** For the media urls the public view builds. */
  baseUrl?: string;
  webUrl?: string;
}

/**
 * The announcements or questions of the home page, through THE public list read
 * (F-053).
 *
 * It read the rows directly, filtering type and status only, so an entry
 * restricted to a role or a membership, another organisation's entry and every
 * language at once reached the page, each with its whole `data`. The public
 * read is the one answer to "may this reader see this entry, and which of its
 * fields": the role restriction, the entitlement, and the public field view.
 *
 * The organisation is the instance's own (root). `/me` consults no storefront
 * (the account is a person's across every shop), so an organisation's own
 * announcement — written for its storefront — is not the account's to read here.
 */
async function publishedEntriesOfType(
  userId: string,
  typeKey: string,
  take: number,
  ctx: DashboardReadContext,
) {
  // A type this instance does not have is an empty section, as before.
  const type = await prisma.contentType.findUnique({
    where: { key: typeKey },
    select: { id: true },
  });
  if (!type) return [];
  const { entries } = await listPublishedEntries(
    typeKey,
    { pageSize: take, onlyLocale: ctx.locale, viewerId: userId },
    ctx.baseUrl ?? "",
    ctx.webUrl ?? "",
    userId,
    ROOT_ORGANIZATION_ID,
  );
  // `data` keeps its name on the wire; it is now the PUBLIC view of the fields.
  return entries.map((e) => ({ title: e.title, slug: e.slug, data: e.fields }));
}

/** One-call dashboard bootstrap (M22 T22.5) — everything the `/dashboard` page needs. */
export async function getMeDashboard(userId: string, ctx: DashboardReadContext) {
  const [cases, feed, saved, completion, announcements, faq] = await Promise.all([
    listCasesForUser(userId),
    getNotificationFeed(userId, { pageSize: 5 }),
    countReadableSavedByType(userId),
    getProfileCompletion(userId),
    publishedEntriesOfType(userId, ANNOUNCEMENT_TYPE, 5, ctx),
    publishedEntriesOfType(userId, FAQ_TYPE, 6, ctx),
  ]);
  const latest = cases[0];
  return {
    latestCase: latest
      ? {
          id: latest.id,
          status: latest.status,
          trackingCode: latest.trackingCode,
          submittedAt: latest.submittedAt?.toISOString() ?? null,
        }
      : null,
    caseCount: cases.length,
    unreadNotifications: feed.unreadCount,
    recentNotifications: feed.notifications,
    // The sum of the parts, so the two cannot disagree.
    savedCount: saved.reduce((sum, { count }) => sum + count, 0),
    savedCountByType: Object.fromEntries(saved.map(({ typeKey, count }) => [typeKey, count])),
    profileCompletion: completion.percent,
    announcements,
    faq,
  };
}
