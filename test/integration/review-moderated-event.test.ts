import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setUgcPostStatus, autoHoldUgcPost } =
  await import("../../src/repositories/ugc/ugc-post.repository.js");

await composeFirstParty();

/**
 * `engagement.review.moderated`: a review's status moved, by a moderator or by
 * the community's reports, stated with the write; never for a comment, and
 * never for a decision that leaves the status where it was.
 */

const stated = () =>
  prisma.domainEventOutbox
    .findMany({
      where: { eventKey: "engagement.review.moderated" },
      orderBy: { occurredAt: "asc" },
    })
    .then((rows) => rows.map((row) => row.payload));

async function aPost(
  kind: "REVIEW" | "COMMENT",
  state: { status?: "PUBLISHED" | "DRAFT"; deletedAt?: Date } = { status: "PUBLISHED" },
) {
  const type = await prisma.contentType.create({
    data: { key: `product-${kind.toLowerCase()}`, name: "Product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A thing",
      slug: "a-thing",
      locale: "de",
      data: {},
      ...state,
    },
  });
  const moderator = await prisma.user.create({ data: { email: `mod-${kind}@example.test` } });
  const post = await prisma.ugcPost.create({
    data: {
      kind,
      entryId: entry.id,
      bodySource: "words",
      bodyHtml: "<p>words</p>",
      ...(kind === "REVIEW" ? { rating: 4 } : {}),
    },
  });
  return { post, moderator };
}

beforeEach(async () => {
  await resetDatabase();
});

describe("engagement.review.moderated", () => {
  it("is stated for each move of a review's status, with its entry's address and nothing else", async () => {
    const { post, moderator } = await aPost("REVIEW");
    await setUgcPostStatus(post.id, "APPROVED", moderator.id);
    await setUgcPostStatus(post.id, "APPROVED", moderator.id, "said again");
    await autoHoldUgcPost(post.id, "reported");
    const base = {
      postId: post.id,
      entryId: post.entryId,
      organizationId: post.organizationId,
      typeKey: "product-review",
      slug: "a-thing",
      entryLocale: "de",
    };
    expect(await stated()).toEqual([
      { ...base, status: "APPROVED" },
      { ...base, status: "PENDING" },
    ]);
  });

  it.each([
    ["a draft", { status: "DRAFT" as const }],
    ["a trashed entry", { status: "PUBLISHED" as const, deletedAt: new Date() }],
  ])("🔒 keeps the address of %s to itself, and is stated all the same", async (_what, state) => {
    const { post, moderator } = await aPost("REVIEW", state);
    await setUgcPostStatus(post.id, "REJECTED", moderator.id);
    expect(await stated()).toEqual([
      {
        postId: post.id,
        entryId: post.entryId,
        organizationId: post.organizationId,
        status: "REJECTED",
      },
    ]);
  });

  it("is not stated for a comment", async () => {
    const { post, moderator } = await aPost("COMMENT");
    await setUgcPostStatus(post.id, "APPROVED", moderator.id);
    expect(await stated()).toEqual([]);
  });
});
