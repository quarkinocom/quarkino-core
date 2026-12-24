import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");

/**
 * 🔴 #251 (F-067): the comments and reviews of a deactivated or erased account
 * leave the public thread, the review list and every count and average, as the
 * account's public profile already does. A guest's post is not an account's,
 * and stays. Reactivating brings the posts back.
 *
 * The composed page is cached, so it is read BEFORE the account changes as
 * well as after: a page that only ever answered fresh could not show that the
 * change reaches the cache.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);

const UGC = {
  enabled: true,
  moderation: "auto",
  allowGuests: true,
  requireLogin: false,
  rating: { enabled: true, scale: 5, required: false },
  fields: { name: "required", email: "required", text: "required", company: "optional" },
};

async function ugcEntry() {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: { ugc: UGC } as Prisma.InputJsonObject,
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      status: "PUBLISHED",
      locale: "en",
      data: {},
    },
  });
  return { typeKey: type.key, slug: entry.slug, entryId: entry.id };
}

function seed(
  entryId: string,
  kind: "REVIEW" | "COMMENT",
  over: Partial<Prisma.UgcPostUncheckedCreateInput>,
) {
  return prisma.ugcPost.create({
    data: {
      kind,
      entryId,
      status: "APPROVED",
      bodySource: "seeded",
      bodyHtml: "<p>seeded</p>",
      bodyFormat: "plain",
      authorName: "Seed",
      ...over,
    },
  });
}

/** One author who will be deactivated, and a guest whose posts must stay. */
async function scene() {
  const target = await ugcEntry();
  const author = await asUser(app, { firstName: "Ann" });
  await seed(target.entryId, "REVIEW", { userId: author.id, rating: 1 });
  await seed(target.entryId, "COMMENT", { userId: author.id });
  await seed(target.entryId, "REVIEW", { rating: 5, authorEmail: "gus@example.com" });
  await seed(target.entryId, "COMMENT", { authorEmail: "gus@example.com" });
  return { ...target, author };
}

const get = (url: string) => app.inject({ method: "GET", url });

async function publicView(typeKey: string, slug: string) {
  const [reviews, comments, page] = await Promise.all([
    get(`/content/${typeKey}/${slug}/reviews`),
    get(`/content/${typeKey}/${slug}/comments`),
    get(`/content/${typeKey}/${slug}/page`),
  ]);
  for (const res of [reviews, comments, page]) expect(res.statusCode).toBe(200);
  const r = reviews.json();
  const c = comments.json();
  const p = page.json();
  return {
    reviewItems: r.items.length,
    reviewTotal: r.total,
    summary: r.summary,
    commentItems: c.items.length,
    commentTotal: c.total,
    pageReviews: p.ugc.reviews,
    pageComments: p.ugc.comments.count,
  };
}

const BOTH = {
  reviewItems: 2,
  reviewTotal: 2,
  summary: { average: 3, count: 2, breakdown: { 1: 1, 5: 1 } },
  commentItems: 2,
  commentTotal: 2,
  pageReviews: { average: 3, count: 2, breakdown: { 1: 1, 5: 1 } },
  pageComments: 2,
};

const GUEST_ONLY = {
  reviewItems: 1,
  reviewTotal: 1,
  summary: { average: 5, count: 1, breakdown: { 5: 1 } },
  commentItems: 1,
  commentTotal: 1,
  pageReviews: { average: 5, count: 1, breakdown: { 5: 1 } },
  pageComments: 1,
};

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /content/{typeKey}/{slug}/reviews — an inactive author's posts are not public, nor in /comments or /page (#251)", () => {
  it("🔴 a deactivated author's review and comment leave the lists, the counts and the average, and come back on reactivation", async () => {
    const { typeKey, slug, author } = await scene();
    const operator = await asAdmin(app);
    expect(await publicView(typeKey, slug)).toEqual(BOTH);

    const off = await app.inject({
      method: "POST",
      url: `/admin/users/${author.id}/deactivate`,
      headers: { cookie: operator.cookie },
    });
    expect(off.statusCode).toBe(200);
    expect(await publicView(typeKey, slug)).toEqual(GUEST_ONLY);

    const on = await app.inject({
      method: "POST",
      url: `/admin/users/${author.id}/activate`,
      headers: { cookie: operator.cookie },
    });
    expect(on.statusCode).toBe(200);
    expect(await publicView(typeKey, slug)).toEqual(BOTH);
  });

  it("🔴 an erased author's posts leave the cached page's counts too", async () => {
    const { typeKey, slug, author } = await scene();
    const operator = await asAdmin(app);
    expect(await publicView(typeKey, slug)).toEqual(BOTH);

    const gone = await app.inject({
      method: "DELETE",
      url: `/admin/users/${author.id}`,
      headers: { cookie: operator.cookie },
    });
    expect(gone.statusCode).toBe(204);
    expect(await publicView(typeKey, slug)).toEqual(GUEST_ONLY);
  });

  it("🔴 an account disabled by any write, not only the endpoint, is left out of every read", async () => {
    // The reads decide by the account, not by remembering to be told: a status
    // written elsewhere (a recipe, a hand edit) is still honoured on a fresh read.
    const { typeKey, slug, author } = await scene();
    await prisma.user.update({ where: { id: author.id }, data: { status: "DISABLED" } });
    expect(await publicView(typeKey, slug)).toEqual(GUEST_ONLY);
  });
});
