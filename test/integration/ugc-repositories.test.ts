import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  createUgcPost,
  findUgcPostForUser,
  listApprovedThreadByRoot,
  listApprovedTopLevel,
  listForModeration,
  listUgcPostsForUser,
  ratingSummary,
  setUgcPostStatus,
  softDeleteUgcPost,
} from "../../src/repositories/ugc/ugc-post.repository.js";
import {
  clearReaction,
  findReaction,
  setReaction,
} from "../../src/repositories/ugc/ugc-reaction.repository.js";
import { addReport, countReports } from "../../src/repositories/ugc/ugc-report.repository.js";
import { upsertProfile } from "../../src/repositories/ugc/public-profile.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// A review's status change states content.review.changed, and the event catalogue is the
// modules': this file calls the repositories with no app, so it composes them (M76 D76.4).
await composeFirstParty();

// T24.1 — the UGC repositories, the GDPR posture, and the aggregates.

beforeEach(resetDatabase);

/** Another customer: one account holds one live review of an entry (F-376). */
function anotherAuthor() {
  return prisma.user.create({ data: { email: `r-${Math.random()}@x.com`, role: "CUSTOMER" } });
}

async function fixtures() {
  const user = await prisma.user.create({
    data: { email: `u-${Math.random()}@x.com`, role: "CUSTOMER" },
  });
  const type = await prisma.contentType.create({
    data: {
      key: `product-${Math.random().toString(36).slice(2)}`,
      name: "Product",
      kind: "COLLECTION",
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `s-${Math.random().toString(36).slice(2)}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { user, type, entry };
}

function reviewInput(entryId: string, userId: string | null, rating: number, status = "APPROVED") {
  return {
    // The fixture entry is created with the schema default, so the post that
    // hangs off it belongs to the same organisation (#707).
    organizationId: ROOT_ORGANIZATION_ID,
    kind: "REVIEW" as const,
    entryId,
    userId,
    rating,
    bodySource: "great",
    bodyHtml: "<p>great</p>",
    status: status as "APPROVED" | "PENDING",
  };
}

describe("ugc repositories (T24.1)", () => {
  it("deleting a user nulls their posts' userId but keeps the content (GDPR, Q11)", async () => {
    const { user, entry } = await fixtures();
    const post = await createUgcPost({
      ...reviewInput(entry.id, user.id, 5),
      authorName: "Jane",
      authorEmail: "jane@x.com",
    });

    await prisma.user.delete({ where: { id: user.id } });

    const after = await prisma.ugcPost.findUnique({ where: { id: post.id } });
    expect(after).not.toBeNull(); // content survives
    expect(after?.userId).toBeNull(); // author unlinked
    // The PII columns still hold their values here — the actual scrub is the
    // delete handler's job (T24.6); the FK only guarantees the post isn't lost.
  });

  it("deleting an entry cascades its UGC; reactions/reports cascade with the post", async () => {
    const { user, entry } = await fixtures();
    const other = await prisma.user.create({
      data: { email: `o-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    const post = await createUgcPost(reviewInput(entry.id, user.id, 4));
    await setReaction(post.id, other.id, 1);
    await addReport(post.id, other.id, "spam");

    await prisma.entry.delete({ where: { id: entry.id } });

    expect(await prisma.ugcPost.count({ where: { id: post.id } })).toBe(0);
    expect(await prisma.ugcReaction.count({ where: { postId: post.id } })).toBe(0);
    expect(await prisma.ugcReport.count({ where: { postId: post.id } })).toBe(0);
  });

  it("ratingSummary averages only APPROVED, non-private reviews", async () => {
    const { user, entry } = await fixtures();
    // Four authors, since one account holds one live review of an entry (F-376).
    await createUgcPost(reviewInput(entry.id, user.id, 4)); // approved → counts
    await createUgcPost(reviewInput(entry.id, (await anotherAuthor()).id, 2)); // approved → counts
    await createUgcPost(reviewInput(entry.id, (await anotherAuthor()).id, 5, "PENDING")); // pending → ignored
    await createUgcPost({
      ...reviewInput(entry.id, (await anotherAuthor()).id, 1),
      isPrivate: true,
    }); // private → ignored
    // A comment carrying a rating must NOT count toward the review aggregate.
    await createUgcPost({
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "COMMENT",
      entryId: entry.id,
      userId: user.id,
      rating: 1,
      bodySource: "c",
      bodyHtml: "<p>c</p>",
      status: "APPROVED",
    });

    const summary = await ratingSummary(entry.id);
    expect(summary.count).toBe(2);
    expect(summary.average).toBe(3); // (4 + 2) / 2
  });

  it("listApprovedThreadByRoot fetches a whole thread in one query", async () => {
    const { user, entry } = await fixtures();
    const root = await createUgcPost({
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "COMMENT",
      entryId: entry.id,
      userId: user.id,
      bodySource: "root",
      bodyHtml: "<p>root</p>",
      status: "APPROVED",
    });
    await createUgcPost({
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "COMMENT",
      entryId: entry.id,
      userId: user.id,
      parentId: root.id,
      rootId: root.id,
      bodySource: "reply",
      bodyHtml: "<p>reply</p>",
      status: "APPROVED",
    });
    await createUgcPost({
      organizationId: ROOT_ORGANIZATION_ID,
      kind: "COMMENT",
      entryId: entry.id,
      userId: user.id,
      parentId: root.id,
      rootId: root.id,
      bodySource: "pending reply",
      bodyHtml: "<p>p</p>",
      status: "PENDING", // not approved → excluded
    });

    const thread = await listApprovedThreadByRoot(root.id);
    expect(thread.map((p) => p.bodySource)).toEqual(["root", "reply"]);
  });

  it("a reaction is unique per (post, user); flipping updates in place + keeps counts", async () => {
    const { user, entry } = await fixtures();
    const voter = await prisma.user.create({
      data: { email: `v-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    const post = await createUgcPost(reviewInput(entry.id, user.id, 5));

    let updated = await setReaction(post.id, voter.id, 1);
    expect(updated.likeCount).toBe(1);
    expect(updated.dislikeCount).toBe(0);

    updated = await setReaction(post.id, voter.id, -1); // flip
    expect(updated.likeCount).toBe(0);
    expect(updated.dislikeCount).toBe(1);
    expect(await prisma.ugcReaction.count({ where: { postId: post.id } })).toBe(1); // still one row

    updated = await clearReaction(post.id, voter.id);
    expect(updated.dislikeCount).toBe(0);
    expect(await findReaction(post.id, voter.id)).toBeNull();
  });

  it("a report is unique per (post, reporter); a repeat is idempotent", async () => {
    const { user, entry } = await fixtures();
    const reporter = await prisma.user.create({
      data: { email: `r-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    const post = await createUgcPost(reviewInput(entry.id, user.id, 5));

    const first = await addReport(post.id, reporter.id, "spam");
    expect(first.created).toBe(true);
    expect(first.post.reportCount).toBe(1);

    const second = await addReport(post.id, reporter.id, "spam again");
    expect(second.created).toBe(false); // no duplicate
    expect(second.post.reportCount).toBe(1);
    expect(await countReports(post.id)).toBe(1);
  });

  it("moderation queue lists every status; own-list is author-scoped; status stamps a moderator", async () => {
    const { user, entry } = await fixtures();
    const admin = await prisma.user.create({
      data: { email: `a-${Math.random()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const pending = await createUgcPost(reviewInput(entry.id, user.id, 3, "PENDING"));
    // The author's second post is a comment: one account holds one live review (F-376).
    await createUgcPost({ ...reviewInput(entry.id, user.id, 4), kind: "COMMENT", rating: null }); // approved

    const queue = await listForModeration({
      status: "PENDING",
      organizationId: ROOT_ORGANIZATION_ID,
    });
    expect(queue.total).toBe(1);
    expect(queue.items[0]?.id).toBe(pending.id);

    const { rows: mine } = await listUgcPostsForUser(user.id);
    expect(mine).toHaveLength(2); // both statuses, author-scoped

    const decided = await setUgcPostStatus(pending.id, "APPROVED", admin.id, "looks good");
    expect(decided.status).toBe("APPROVED");
    expect(decided.moderatedById).toBe(admin.id);
    expect(decided.moderatedAt).not.toBeNull();

    const top = await listApprovedTopLevel(entry.id, "REVIEW");
    expect(top).toHaveLength(1); // the just-approved review now shows (the other post is a comment)

    await softDeleteUgcPost(decided.id);
    expect(await findUgcPostForUser(decided.id, user.id)).toBeNull(); // soft-deleted → gone from own view
  });

  it("a duplicate profile handle is a caught constraint error, never a silent 500", async () => {
    const { user } = await fixtures();
    const other = await prisma.user.create({
      data: { email: `o2-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    await upsertProfile({ userId: user.id, handle: "jane", isPublic: true });

    await expect(upsertProfile({ userId: other.id, handle: "jane" })).rejects.toSatisfy(
      (err) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002",
    );
  });
});
