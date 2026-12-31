import type { PublicProfile } from "../../generated/prisma/client.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import type { findUgcPostById } from "../../repositories/ugc/ugc-post.repository.js";
import {
  createUgcPost,
  findUgcPostInOrganization,
  listForModeration,
  listThreadByRootAllStatuses,
  setUgcPostPrivate,
  autoHoldUgcPost,
  setUgcPostStatus,
  countPendingUgc,
  countReportedUgc,
  type ModerationFilter,
} from "../../repositories/ugc/ugc-post.repository.js";
import {
  listReportsForPost,
  resolveReportsForPost,
} from "../../repositories/ugc/ugc-report.repository.js";
import {
  findProfileByUserId,
  listProfilesForModeration,
  setProfileStatus,
} from "../../repositories/ugc/public-profile.repository.js";
import { findEntriesByIds } from "../../repositories/content/entry.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { resolveAdminActors, type ActorRef } from "../actor/actor.js";
import { notify } from "../notifications/notify.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { bustContentPagesForEntry } from "../content/content-page.service.js";
import { acceptsReplyAt, depthOf, maxDepthForEntry } from "./thread-depth.js";
import { renderBody } from "./ugc-render.js";
import type { UgcStatus } from "../../generated/prisma/enums.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";

/**
 * The moderator-facing UGC CRM (M24 T24.6), all behind `ugc:manage`. The
 * `moderate` transition is shared by the single and bulk routes so the rules
 * can never diverge; approving makes a post public (and, for a review, lifts the
 * aggregate automatically), rejecting/spamming hides it. The author is notified
 * on a decision; spam detection stays silent elsewhere (no oracle) — a manual
 * moderator decision here is a deliberate, audited action.
 */

export interface UgcAdminActor {
  id: string;
  /**
   * The acting organisation's reach (#957, #1062).
   *
   * On the actor rather than as a separate parameter because all four by-id
   * operations take one, and an actor without a reach is not an actor this
   * surface should accept: the moderation queue narrowed and every by-id
   * operation beside it did not.
   */
  reach: OrgReach;
}

type PostRow = NonNullable<Awaited<ReturnType<typeof findUgcPostById>>>;

/**
 * A post as the moderation surfaces return it.
 *
 * 🔴 `userId` used to travel alone (#545). A moderator looking at a MEMBER's
 * post saw a cuid and two nulls, because `authorName`/`authorEmail` are the
 * guest-supplied identity and a member supplies neither — so the one surface
 * whose whole job is deciding about a person named nobody. The rule that
 * forbids a bare actor id reads response schemas, and these routes had open
 * roots, so there was no schema for it to read until #922.
 *
 * `actors` is the page's batch, resolved once by the caller: one query for a
 * queue, not one per row.
 */
function toAdminSummary(p: PostRow, actors?: ReadonlyMap<string, ActorRef>) {
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    entryId: p.entryId,
    userId: p.userId,
    author: p.userId ? (actors?.get(p.userId) ?? null) : null,
    parentId: p.parentId,
    rating: p.rating,
    title: p.title,
    bodySource: p.bodySource,
    bodyHtml: p.bodyHtml,
    isPrivate: p.isPrivate,
    authorPrivate: p.authorPrivate,
    isOfficial: p.isOfficial,
    authorName: p.authorName,
    authorEmail: p.authorEmail,
    attachmentAssetId: p.attachmentAssetId,
    likeCount: p.likeCount,
    dislikeCount: p.dislikeCount,
    reportCount: p.reportCount,
    createdAt: p.createdAt.toISOString(),
    editedAt: p.editedAt?.toISOString() ?? null,
  };
}

async function entryTitleOf(entryId: string): Promise<string | null> {
  const [entry] = await findEntriesByIds([entryId]);
  return entry?.title ?? null;
}

async function authorEmailOf(post: PostRow): Promise<string | null> {
  if (post.authorEmail) return post.authorEmail;
  if (post.userId) return (await findUserById(post.userId))?.email ?? null;
  return null;
}

/** The moderation queue, enriched with each post's entry title. */
export async function listUgcForAdmin(filter: ModerationFilter) {
  const { items, total } = await listForModeration(filter);
  const entryIds = [...new Set(items.map((p) => p.entryId))];
  const [entries, actors] = await Promise.all([
    entryIds.length ? findEntriesByIds(entryIds) : Promise.resolve([]),
    resolveAdminActors(items.map((p) => p.userId)),
  ]);
  const titleMap = new Map(entries.map((e) => [e.id, e.title]));
  return {
    total,
    items: items.map((p) => ({
      ...toAdminSummary(p, actors),
      entryTitle: titleMap.get(p.entryId) ?? null,
    })),
  };
}

/** Full detail: the post + its whole thread (any status) + reports + entry title. */
export async function getUgcForAdmin(id: string, reach: OrgReach) {
  // 🔴 The post is read inside the caller's reach (#1062).
  const post = await findUgcPostInOrganization(id, reach);
  if (!post || post.deletedAt) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  const rootId = post.rootId ?? post.id;
  const [thread, reports, entryTitle] = await Promise.all([
    // The thread of the POST's organisation (F-438): narrowed to the acting one,
    // an operator who reaches every organisation and opens another's post was
    // handed an empty thread. The reach already decided they may read the post.
    listThreadByRootAllStatuses(rootId, post.organizationId),
    listReportsForPost(id),
    entryTitleOf(post.entryId),
  ]);
  // The post AND its whole thread in one batch — a thread is the case where a
  // per-row lookup would be worst.
  const actors = await resolveAdminActors([post.userId, ...thread.map((t) => t.userId)]);
  return {
    ...toAdminSummary(post, actors),
    entryTitle,
    thread: thread.map((t) => toAdminSummary(t, actors)),
    reports: reports.map((r) => ({
      id: r.id,
      reporterId: r.reporterId,
      reason: r.reason,
      at: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    })),
  };
}

/**
 * Hold a post the community reported past the threshold, and refresh the entry's
 * composed pages (F-439): a post taken down for abuse must not keep its place in
 * the counted page until the cache expires, as the moderators' own decisions do not.
 */
export async function holdReportedPost(
  entryId: string,
  postId: string,
  note: string,
): Promise<void> {
  await autoHoldUgcPost(postId, note);
  await bustContentPagesForEntry(entryId);
}

const DECISIONS = new Set<UgcStatus>(["APPROVED", "REJECTED", "SPAM"]);

/**
 * Apply a moderation decision. Shared by the single route and the bulk runner
 * (`notifyAuthor:false` suppresses the per-author email for a batch — one ops
 * summary instead of N). Approving lifts a review into the public aggregate;
 * rejecting/spamming hides it.
 */
/** Every refusal of a moderation decision, without the write (F-296). */
export async function checkModerateUgc(actor: UgcAdminActor, id: string, status: UgcStatus) {
  if (!DECISIONS.has(status)) {
    throw new BadRequestError({ messageKey: "ugc.a_moderation_decision_must_be_approved" });
  }
  const post = await findUgcPostInOrganization(id, actor.reach);
  if (!post || post.deletedAt) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  return post;
}

export async function moderateUgc(
  actor: UgcAdminActor,
  id: string,
  input: { status: UgcStatus; note?: string },
  opts: { notifyAuthor?: boolean } = {},
) {
  const post = await checkModerateUgc(actor, id, input.status);

  const updated = await setUgcPostStatus(id, input.status, actor.id, input.note ?? null);
  // An approval is the moderator's answer to the reports (F-437): they are settled,
  // so the badge can reach zero without taking the post down.
  if (input.status === "APPROVED") await resolveReportsForPost(id);
  // A decision changes what the public page's aggregate shows — bust its cache.
  await bustContentPagesForEntry(post.entryId);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.UgcModerated,
    targetType: "ugc_post",
    targetId: id,
    metadata: { from: post.status, to: input.status },
  });

  // The author is told the final decision (F-436), once per decision: a repeat of
  // the status the post already has is not a second notice, and a decision that
  // CHANGES it is a notice of its own, whatever came before. The key carries the
  // moment the decision was recorded, so approve, reject, approve is three
  // different notices rather than the third being swallowed as a repeat of the
  // first.
  //
  // A spam verdict is told to nobody (#349): the author's own list shows it as
  // waiting, so that a spammer does not learn they were caught, and a mail with
  // the moderator's note told them.
  const told = input.status !== "SPAM" && post.status !== input.status;
  if (opts.notifyAuthor !== false && told) {
    const email = await authorEmailOf(post);
    if (email) {
      const ctx = {
        kind: post.kind.toLowerCase(),
        entryTitle: (await entryTitleOf(post.entryId)) ?? "",
      };
      const decidedAt = updated.moderatedAt?.getTime() ?? Date.now();
      if (input.status === "APPROVED") {
        await notify("ugc.approved", ctx, {
          user: email,
          dedupeKey: `ugc-approved-${id}-${decidedAt}`,
        });
      } else {
        await notify(
          "ugc.rejected",
          { ...ctx, note: input.note ?? "" },
          { user: email, dedupeKey: `ugc-rejected-${id}-${input.status}-${decidedAt}` },
        );
      }
    }
  }
  return toAdminSummary(updated, await resolveAdminActors([updated.userId]));
}

/** Post an official (admin) reply to a post — approved immediately, shown distinguished. */
export async function replyToUgc(
  actor: UgcAdminActor,
  id: string,
  input: { bodySource: string; bodyFormat?: string },
) {
  // The reply is filed under the PARENT's organisation, deliberately (#707) —
  // which is what made this the worst of the four: without the narrowing, an
  // operator of one tenant published arbitrary text on another tenant's product
  // page, as a post that reads as that tenant's own staff reply
  // (`isOfficial: true`, `authorName: null`).
  const parent = await findUgcPostInOrganization(id, actor.reach);
  if (!parent || parent.deletedAt) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  const bodySource = (input.bodySource ?? "").trim();
  if (!bodySource) throw new BadRequestError({ messageKey: "ugc.a_reply_body_is_required" });

  /*
   * 🔴 #960, §6.15 answer A. This path had NO depth check while the public one
   * did, so an official reply past the type's `maxDepth` was accepted, answered
   * 201, stored APPROVED and `isOfficial`, and then never rendered — and the
   * parent's author was emailed about a reply nobody can see.
   *
   * Refused at the write rather than rendered anyway (B) or stored quietly (C):
   * B changes what the configuration means for every existing thread, and C is
   * today's behaviour minus the email, which leaves the operator's reply
   * invisible and unexplained. A is the only answer where the moderator learns
   * at once that the thread is at its limit.
   *
   * It is the SAME predicate the public write and the renderer use, which is
   * the half of this that stops the defect coming back somewhere else.
   *
   * AC3 needs no separate guard: the refusal is above the create, so the
   * notification below is never reached for a reply that will not be rendered.
   */
  const maxDepth = await maxDepthForEntry(parent.entryId);
  if (!acceptsReplyAt(await depthOf(parent.id), maxDepth)) {
    throw new BadRequestError({ messageKey: "ugc.reply_too_deep", params: { maxDepth } });
  }

  const { bodyHtml, bodyFormat } = renderBody(bodySource, input.bodyFormat);

  const reply = await createUgcPost({
    kind: "COMMENT",
    entryId: parent.entryId,
    // The reply belongs where the thread does — the parent's organisation, not
    // the administrator's acting one, which may differ when a root operator
    // moderates another organisation's posts (#707).
    organizationId: parent.organizationId,
    userId: actor.id,
    parentId: parent.id,
    rootId: parent.rootId ?? parent.id,
    bodySource,
    bodyHtml,
    bodyFormat,
    status: "APPROVED",
    isOfficial: true,
  });
  // The page's aggregate carries `comments.count`, and this reply is APPROVED
  // the moment it is written, so the cached page is one comment behind until
  // its TTL runs out (found by W8.4's census — the root #935 and #958 share).
  await bustContentPagesForEntry(parent.entryId);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.UgcAdminReplied,
    targetType: "ugc_post",
    targetId: reply.id,
    metadata: { parentId: id },
  });
  // Notify the parent's author that an official reply landed.
  const parentEmail = await authorEmailOf(parent);
  if (parentEmail) {
    await notify(
      "ugc.replied",
      // The reply is a comment, and the thread is the parent's: a reply to a
      // review belongs to reviews, and waits while they are off.
      { kind: parent.kind.toLowerCase(), entryTitle: (await entryTitleOf(parent.entryId)) ?? "" },
      { user: parentEmail, dedupeKey: `ugc-replied-${reply.id}` },
    );
  }
  return toAdminSummary(reply, await resolveAdminActors([reply.userId]));
}

/** Toggle a post's admin-only visibility. */
export async function setUgcPrivate(actor: UgcAdminActor, id: string, isPrivate: boolean) {
  const post = await findUgcPostInOrganization(id, actor.reach);
  if (!post || post.deletedAt) throw new NotFoundError({ messageKey: "ugc.post_not_found" });
  // 🔒 A moderator hides a post and shows it again; they never publish one its
  // AUTHOR kept private (F-074). One flag served both, so lifting a hide could
  // put on the storefront what somebody wrote for staff alone.
  if (!isPrivate && post.authorPrivate) {
    throw new ConflictError({ messageKey: "ugc.author_kept_private" });
  }
  const updated = await setUgcPostPrivate(id, isPrivate);
  // The same sentence `moderateUgc` has forty lines above: a decision changes
  // what the public page's aggregate shows, so bust its cache (#958).
  //
  // 🔴 It was missing here, and that is the whole shape of the issue: the
  // privacy toggle and the moderation decision are two functions changing one
  // thing, and only one of them remembered. A review hidden from the storefront
  // kept its star in the cached average for up to an hour — a number nobody
  // could explain from the rows, which is the cost of an invalidation that is
  // remembered rather than derived.
  await bustContentPagesForEntry(post.entryId);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.UgcPrivacyChanged,
    targetType: "ugc_post",
    targetId: id,
    metadata: { isPrivate },
  });
  return toAdminSummary(updated, await resolveAdminActors([updated.userId]));
}

export const countPendingForBadge = countPendingUgc;
export const countReportedForBadge = countReportedUgc;

// --- Public-profile moderation (T24.7) ------------------------------------

function toProfileSummary(p: PublicProfile) {
  return {
    userId: p.userId,
    handle: p.handle,
    displayName: p.displayName,
    bio: p.bio,
    avatarAssetId: p.avatarAssetId,
    isPublic: p.isPublic,
    profileStatus: p.profileStatus,
    createdAt: p.createdAt.toISOString(),
  };
}

/**
 * Public profiles are moderated by the INSTANCE, not by a tenant (#957).
 *
 * A `PublicProfile` hangs off a person, not an organisation — "one public
 * identity per person, whichever organisation they posted under"
 * (`scoped-tables.ts`) — so its handle, bio and avatar show on every
 * organisation's storefront at once. Any tenant's moderator used to be able to
 * list every member's profile and approve or reject it, which let one tenant
 * take a person's identity off another tenant's pages.
 *
 * The decision: a profile is judged by whoever speaks for the whole instance —
 * an operator acting in the root organisation (the instance's own team), or one
 * holding the permission with `:all_orgs`. A tenant moderator keeps what is
 * theirs, the POSTS on their organisation's content, which narrow by reach.
 * This is how platforms with one identity across many communities divide it:
 * the community moderates what is said in it, the platform moderates who the
 * person is.
 *
 * A 403 naming the rule rather than a 404: nothing here is a record whose
 * existence is the secret — profiles are public by handle — and the answer is
 * about the caller's standing.
 */
function assertInstanceModerator(reach: OrgReach): void {
  if (speaksForTheInstance(reach)) return;
  throw new ForbiddenError({ messageKey: "ugc.profiles_are_moderated_by_the_instance" });
}

/** List public profiles for moderation (optionally by status). */
export async function listProfilesForAdmin(
  reach: OrgReach,
  filter: {
    status?: UgcStatus;
    page?: number;
    pageSize?: number;
  },
) {
  assertInstanceModerator(reach);
  const page = Math.max(filter.page ?? 1, 1);
  const take = Math.min(Math.max(filter.pageSize ?? 20, 1), 100);
  const { items, total } = await listProfilesForModeration({
    status: filter.status,
    take,
    skip: (page - 1) * take,
  });
  return { total, page, pageSize: take, items: items.map(toProfileSummary) };
}

/** Approve / reject a public profile (its handle/name/bio/avatar). */
export async function moderateProfile(
  actor: UgcAdminActor,
  userId: string,
  input: { status: UgcStatus; note?: string },
) {
  assertInstanceModerator(actor.reach);
  if (!DECISIONS.has(input.status)) {
    throw new BadRequestError({ messageKey: "ugc.a_moderation_decision_must_be_approved" });
  }
  const existing = await findProfileByUserId(userId);
  if (!existing) throw new NotFoundError({ messageKey: "ugc.profile_not_found" });
  const updated = await setProfileStatus(userId, input.status, actor.id, input.note ?? null);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.UgcProfileModerated,
    targetType: "public_profile",
    targetId: userId,
    metadata: { to: input.status },
  });
  // Notify the profile's owner of the decision (F-436): once per decision. The
  // second approval of a profile is the normal case, since every edit returns it
  // to the queue, so the key carries the moment of the decision; a repeat of the
  // status it already has is not a notice.
  const owner = existing.profileStatus === input.status ? null : await findUserById(userId);
  if (owner) {
    const decidedAt = updated.moderatedAt?.getTime() ?? Date.now();
    if (input.status === "APPROVED") {
      await notify(
        "profile.approved",
        { handle: updated.handle },
        { user: contactAddressOf(owner), dedupeKey: `profile-approved-${userId}-${decidedAt}` },
      );
    } else {
      await notify(
        "profile.rejected",
        { note: input.note ?? "" },
        {
          user: contactAddressOf(owner),
          dedupeKey: `profile-rejected-${userId}-${input.status}-${decidedAt}`,
        },
      );
    }
  }
  return toProfileSummary(updated);
}
