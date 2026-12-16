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
  const reportCount = await prisma.ugcReport.count({ where: { postId } });
  const post = await prisma.ugcPost.update({ where: { id: postId }, data: { reportCount } });
  return { post, created };
}

export function countReports(postId: string) {
  return prisma.ugcReport.count({ where: { postId } });
}

/** The reports filed against a post (admin detail view). */
export function listReportsForPost(postId: string) {
  return prisma.ugcReport.findMany({
    where: { postId },
    orderBy: { createdAt: "desc" },
    select: { id: true, reporterId: true, reason: true, createdAt: true },
  });
}
