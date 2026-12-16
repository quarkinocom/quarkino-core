import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { clearReaction, setReaction } from "../../src/repositories/ugc/ugc-reaction.repository.js";

/**
 * BUG-UGC-01 — a post's cached like/dislike counts under concurrency.
 *
 * The regression test for a defect found while M44 T44.2a generalised this
 * table to entries. `setReaction` recounted with a `groupBy` followed by an
 * `update`; under READ COMMITTED each concurrent transaction grouped over the
 * snapshot its own statement began with, so it could not see reactions still
 * in flight elsewhere, and the last writer committed a number that was never
 * true.
 *
 * It is written here rather than folded into the M44 file on purpose: it
 * guards M24's surface, and a future reader deleting the M44 suite should not
 * take this with it.
 */

async function seedPost() {
  const type = await prisma.contentType.create({
    data: { key: "article", name: "Article", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "piece",
      slug: "piece",
      urlEncode: "piece-en",
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
  return prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId: entry.id,
      bodySource: "hi",
      bodyHtml: "<p>hi</p>",
      status: "APPROVED",
    },
  });
}

function makeUsers(count: number) {
  return Promise.all(
    Array.from({ length: count }, (_, i) =>
      prisma.user.create({ data: { email: `reactor-${i}@example.com` } }),
    ),
  );
}

beforeEach(async () => {
  await resetDatabase();
});

describe("BUG-UGC-01 — the cached counters agree with their source under concurrency", () => {
  it("twelve simultaneous likes are all counted", async () => {
    const post = await seedPost();
    const users = await makeUsers(12);

    await Promise.all(users.map((u) => setReaction(post.id, u.id, 1)));

    const reread = await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } });
    const rows = await prisma.ugcReaction.count({ where: { postId: post.id } });
    expect(rows).toBe(12);
    // The assertion that failed before the row lock: the cached number and the
    // rows it summarises must be the same number.
    expect(reread.likeCount).toBe(12);
  });

  it("six simultaneous withdrawals leave the counter at four, not somewhere above it", async () => {
    const post = await seedPost();
    const users = await makeUsers(10);
    for (const u of users) await setReaction(post.id, u.id, 1);

    await Promise.all(users.slice(0, 6).map((u) => clearReaction(post.id, u.id)));

    const reread = await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } });
    expect(await prisma.ugcReaction.count({ where: { postId: post.id } })).toBe(4);
    expect(reread.likeCount).toBe(4);
  });

  it("a mixture of likes and dislikes lands on the right two numbers", async () => {
    const post = await seedPost();
    const users = await makeUsers(10);

    await Promise.all(users.map((u, i) => setReaction(post.id, u.id, i % 2 === 0 ? 1 : -1)));

    const reread = await prisma.ugcPost.findUniqueOrThrow({ where: { id: post.id } });
    expect({ like: reread.likeCount, dislike: reread.dislikeCount }).toEqual({
      like: 5,
      dislike: 5,
    });
  });
});
