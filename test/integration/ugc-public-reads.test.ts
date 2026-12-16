import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("public UGC reads (T24.5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function ugcEntry() {
    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: { ugc: { enabled: true, maxDepth: 3, displayActive: true } },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: `s-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    return { type, entry };
  }

  async function seedPost(
    entryId: string,
    over: Partial<{
      kind: "COMMENT" | "REVIEW";
      status: string;
      isPrivate: boolean;
      rating: number;
      parentId: string;
      rootId: string;
      bodySource: string;
      authorName: string;
      authorEmail: string;
      userId: string;
      likeCount: number;
    }>,
  ) {
    return prisma.ugcPost.create({
      data: {
        kind: over.kind ?? "COMMENT",
        entryId,
        userId: over.userId ?? null,
        status: (over.status ?? "APPROVED") as never,
        isPrivate: over.isPrivate ?? false,
        rating: over.rating ?? null,
        parentId: over.parentId ?? null,
        rootId: over.rootId ?? null,
        bodySource: over.bodySource ?? "hi",
        bodyHtml: `<p>${over.bodySource ?? "hi"}</p>`,
        authorName: over.authorName ?? "Jane",
        authorEmail: over.authorEmail ?? "jane@x.com",
        likeCount: over.likeCount ?? 0,
      },
    });
  }

  it("comments: only approved+public appear, threaded to maxDepth, no email leak", async () => {
    const { type, entry } = await ugcEntry();
    const root = await seedPost(entry.id, { bodySource: "root", authorEmail: "secret@x.com" });
    await seedPost(entry.id, { bodySource: "reply", parentId: root.id, rootId: root.id });
    await seedPost(entry.id, { bodySource: "pending", status: "PENDING" });
    await seedPost(entry.id, { bodySource: "private", isPrivate: true });

    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(1); // one approved root
    expect(body.items[0].bodyHtml).toContain("root");
    expect(body.items[0].replies).toHaveLength(1);
    expect(body.items[0].replies[0].bodyHtml).toContain("reply");
    // no email / internal fields leak
    const json = JSON.stringify(body);
    expect(json).not.toContain("secret@x.com");
    expect(json).not.toContain("authorEmail");
    expect(json).not.toContain("userId");
  });

  it("reviews: aggregate {average,count,breakdown}; a star-only review counts (Q8)", async () => {
    const { type, entry } = await ugcEntry();
    await seedPost(entry.id, { kind: "REVIEW", rating: 5, bodySource: "great" });
    await seedPost(entry.id, { kind: "REVIEW", rating: 3, bodySource: "" }); // star-only
    await seedPost(entry.id, { kind: "REVIEW", rating: 1, status: "PENDING" }); // ignored

    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews`,
    });
    expect(res.statusCode).toBe(200);
    const { summary, items, total } = res.json();
    expect(total).toBe(2);
    expect(summary.count).toBe(2);
    expect(summary.average).toBe(4); // (5 + 3) / 2
    expect(summary.breakdown).toMatchObject({ "5": 1, "3": 1 });
    expect(items).toHaveLength(2);
  });

  it("reviews sort by top-rated + most-helpful; a member sees their own reaction", async () => {
    const { type, entry } = await ugcEntry();
    const member = await prisma.user.create({
      data: { email: `m-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    const low = await seedPost(entry.id, {
      kind: "REVIEW",
      rating: 2,
      likeCount: 9,
      bodySource: "meh",
    });
    const high = await seedPost(entry.id, {
      kind: "REVIEW",
      rating: 5,
      likeCount: 0,
      bodySource: "top",
    });
    await prisma.ugcReaction.create({ data: { postId: low.id, userId: member.id, value: 1 } });

    const top = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews?sort=top`,
    });
    expect(top.json().items[0].id).toBe(high.id);

    const helpful = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews?sort=helpful`,
    });
    expect(helpful.json().items[0].id).toBe(low.id);

    const cookie = `access_token=${app.jwt.sign({ userId: member.id })}`;
    const mine = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews?sort=helpful`,
      headers: { cookie },
    });
    expect(mine.json().items[0].myReaction).toBe(1); // their like on the low review
  });

  it("serves an ETag and answers 304", async () => {
    const { type, entry } = await ugcEntry();
    await seedPost(entry.id, { bodySource: "x" });
    const first = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const second = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
      headers: { "if-none-match": etag },
    });
    expect(second.statusCode).toBe(304);
  });
});
