import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Community-report persistence for UGC posts (M24). Unique per (post, reporter)
 * so a single user can't inflate the count; a repeat report is a no-op. The
 * post's cached `reportCount` is refreshed from the source rows so the threshold
 * check (T24.4) reads a trustworthy number.
 */

/**
 * Record a report and refresh the post's `reportCount`. Returns the updated post
 * (so the caller can act on a threshold) plus whether this was a fresh report.
 */
export async function addReport(
  postId: string,
  reporterId: string,
  reason: string,
): Promise<{ post: Awaited<ReturnType<typeof prisma.ugcPost.update>>; created: boolean }> {
  let created = true;
  try {
    await prisma.ugcReport.create({ data: { postId, reporterId, reason } });
  } catch (err) {
    // Already reported by this user — idempotent, not an error.
    if (isUniqueViolation(err)) created = false;
    else throw err;
  }
  // Only the OPEN reports (F-437): the ones a moderator's approval settled are history.
  const reportCount = await prisma.ugcReport.count({ where: { postId, resolvedAt: null } });
  const post = await prisma.ugcPost.update({ where: { id: postId }, data: { reportCount } });
  return { post, created };
}

export function countReports(postId: string) {
  return prisma.ugcReport.count({ where: { postId, resolvedAt: null } });
}

/** How many reports an approval has settled: it grows with every hold a moderator lifted. */
export function countSettledReports(postId: string) {
  return prisma.ugcReport.count({ where: { postId, resolvedAt: { not: null } } });
}

/**
 * A moderator's approval settles the open reports against a post (F-437): they
 * stay as history, the post's cached count goes back to zero, and the "reported"
 * badge and the re-hold threshold start again from the next report.
 */
export async function resolveReportsForPost(postId: string): Promise<void> {
  await prisma.$transaction([
    prisma.ugcReport.updateMany({
      where: { postId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    }),
    prisma.ugcPost.update({ where: { id: postId }, data: { reportCount: 0 } }),
  ]);
}

/** The reports filed against a post (admin detail view). */
export function listReportsForPost(postId: string) {
  return prisma.ugcReport.findMany({
    where: { postId },
    orderBy: { createdAt: "desc" },
    select: { id: true, reporterId: true, reason: true, createdAt: true, resolvedAt: true },
  });
}
