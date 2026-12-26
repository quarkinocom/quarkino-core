import { findUgcPostById } from "../../repositories/ugc/ugc-post.repository.js";
import {
  clearReaction,
  findReaction,
  setReaction,
} from "../../repositories/ugc/ugc-reaction.repository.js";
import { addReport, countSettledReports } from "../../repositories/ugc/ugc-report.repository.js";
import { getUgcAntiAbuseConfig } from "../settings/ugc-settings.js";
import { organizationById } from "../settings/setting-resolution.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import { holdReportedPost } from "./ugc-admin.service.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";

/**
 * Engagement actions on an existing UGC post (M24 T24.4): a signed-in user's
 * like/dislike, and community reporting. Reactions only touch a publicly visible
 * post; a report by a *different* user is one-per-reporter and, once a post
 * crosses the Settings-driven threshold, auto-holds it for re-moderation.
 */

/** Load a post that a user may react to/report — public + visible, else 404. */
async function visiblePost(postId: string) {
  const post = await findUgcPostById(postId);
  if (!post || post.deletedAt || post.status !== "APPROVED" || post.isPrivate) {
    throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  }
  return post;
}

export interface ReactionResult {
  likeCount: number;
  dislikeCount: number;
  myReaction: number; // +1 / -1 / 0
}

/** Set (or clear, with value 0) the caller's like/dislike; returns the fresh counts. */
export async function reactToPost(
  userId: string,
  postId: string,
  value: 1 | -1 | 0,
): Promise<ReactionResult> {
  await visiblePost(postId);
  const updated =
    value === 0 ? await clearReaction(postId, userId) : await setReaction(postId, userId, value);
  const mine = value === 0 ? null : await findReaction(postId, userId);
  return {
    likeCount: updated.likeCount,
    dislikeCount: updated.dislikeCount,
    myReaction: mine?.value ?? 0,
  };
}

/**
 * File a community report against a post. A user can't report their own post
 * (400) or report the same post twice (409). Crossing `ugc_report_threshold`
 * auto-holds a still-approved post → PENDING and alerts ops once.
 */
export async function reportPost(
  reporterId: string,
  postId: string,
  reason: string,
): Promise<{ reported: true }> {
  const post = await findUgcPostById(postId);
  if (!post || post.deletedAt) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  if (post.userId && post.userId === reporterId) {
    throw new BadRequestError({ messageKey: "ugc.you_can_t_report_your_own" });
  }

  const cleanReason = reason.trim() || "unspecified";
  const { post: updated, created } = await addReport(postId, reporterId, cleanReason);
  if (!created) throw new ConflictError({ messageKey: "ugc.you_have_already_reported_this_post" });

  await recordAudit({
    actorId: reporterId,
    action: AuditAction.UgcReported,
    targetType: "ugc_post",
    targetId: postId,
    metadata: { reason: cleanReason },
  });

  // The limit of the organisation the post belongs to (F-221), not the instance's.
  const { reportThreshold } = await getUgcAntiAbuseConfig(organizationById(post.organizationId));
  if (updated.status === "APPROVED" && updated.reportCount >= reportThreshold) {
    await holdReportedPost(
      post.entryId,
      postId,
      `Auto-held after ${updated.reportCount} community reports.`,
    );
    await notify(
      "ugc.reported.ops",
      { kind: post.kind.toLowerCase(), postId, reportCount: String(updated.reportCount) },
      // One mail for each hold (#341): two reports that cross the threshold at once share it, and a
      // post approved and reported again has a new one, since the approval settled its reports.
      { dedupeKey: `ugc-reported-ops-${postId}-${await countSettledReports(postId)}` },
    );
  }
  return { reported: true };
}
