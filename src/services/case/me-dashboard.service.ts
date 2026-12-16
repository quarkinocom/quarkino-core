import { prisma } from "../../database/prisma.js";
import { listCasesForUser } from "../../repositories/case/case.repository.js";
import {
  countUnreadNotifications,
  listUserNotificationsPage,
  markNotificationsRead,
} from "../../repositories/notifications/user-notification.repository.js";
import {
  countSavedArticles,
  listSavedArticles,
  removeSavedArticle,
  saveArticle,
} from "../../repositories/case/saved-article.repository.js";
import { BadRequestError } from "../../utils/app-error.js";
import { publishNotificationsRead } from "../notifications/inbox-kind.js";
import { computeProfileCompletion } from "../user/profile-fields/completion.js";

/** Content-type keys the dashboard composite reads (if they exist in this instance). */
const ANNOUNCEMENT_TYPE = "dashboard_announcement";
const FAQ_TYPE = "faq";

// --- Notification feed (M22 T22.5) -----------------------------------------

export async function getNotificationFeed(
  userId: string,
  opts: { page?: number; pageSize?: number } = {},
) {
  const page = opts.page && opts.page > 0 ? Math.floor(opts.page) : 1;
  const pageSize = Math.min(
    opts.pageSize && opts.pageSize > 0 ? Math.floor(opts.pageSize) : 20,
    50,
  );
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
  await publishNotificationsRead(userId, ids);
  return { unreadCount: await countUnreadNotifications(userId) };
}

// --- Saved articles ---------------------------------------------------------

export async function listSavedArticlesForUser(
  userId: string,
  opts: { page?: number; pageSize?: number } = {},
) {
  const page = opts.page && opts.page > 0 ? Math.floor(opts.page) : 1;
  const pageSize = Math.min(
    opts.pageSize && opts.pageSize > 0 ? Math.floor(opts.pageSize) : 20,
    50,
  );
  const [rows, total] = await Promise.all([
    listSavedArticles(userId, { skip: (page - 1) * pageSize, take: pageSize }),
    countSavedArticles(userId),
  ]);
  const articles = rows.map((r) => ({
    entryId: r.entryId,
    title: r.entry.title,
    slug: r.entry.slug,
    type: r.entry.contentType.key,
    savedAt: r.createdAt.toISOString(),
  }));
  return { articles, total, page, pageSize };
}

export async function saveArticleForUser(userId: string, entryId: string): Promise<void> {
  const entry = await prisma.entry.findFirst({
    where: { id: entryId, deletedAt: null, status: "PUBLISHED" },
    select: { id: true },
  });
  if (!entry) throw new BadRequestError({ messageKey: "case.only_a_published_article_can_be" });
  await saveArticle(userId, entryId);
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

async function publishedEntriesOfType(typeKey: string, take: number) {
  const type = await prisma.contentType.findUnique({
    where: { key: typeKey },
    select: { id: true },
  });
  if (!type) return [];
  const rows = await prisma.entry.findMany({
    where: { contentTypeId: type.id, status: "PUBLISHED", deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { publishedAt: "desc" }],
    take,
    select: { title: true, slug: true, data: true },
  });
  return rows.map((r) => ({ title: r.title, slug: r.slug, data: r.data }));
}

/** One-call dashboard bootstrap (M22 T22.5) — everything the `/dashboard` page needs. */
export async function getMeDashboard(userId: string) {
  const [cases, feed, savedCount, completion, announcements, faq] = await Promise.all([
    listCasesForUser(userId),
    getNotificationFeed(userId, { pageSize: 5 }),
    countSavedArticles(userId),
    getProfileCompletion(userId),
    publishedEntriesOfType(ANNOUNCEMENT_TYPE, 5),
    publishedEntriesOfType(FAQ_TYPE, 6),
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
    savedCount,
    profileCompletion: completion.percent,
    announcements,
    faq,
  };
}
