import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Own posts, round 2 of #14: F-375, F-376, F-377, F-614. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cachedPage, unique } = await import("../helpers/editorial-r2.js");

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

const CONFIG = {
  enabled: true,
  moderation: "auto",
  rating: { enabled: true, scale: 5, required: false },
  maxDepth: 2,
  allowUserReplies: true,
  editWindowMinutes: 15,
  fields: { text: "required" },
};

async function setup(ugc: Record<string, unknown> = CONFIG) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      isRoutable: true,
      config: { ugc } as never,
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${unique()}`,
      urlEncode: `bag-${unique()}`,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
  const user = await prisma.user.create({
    data: { email: `m-${unique()}@x.com`, firstName: "Jane", lastName: "Roe", role: "CUSTOMER" },
  });
  const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
  const ip = () => `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.7`;
  const post = (kind: "comments" | "reviews", body: object, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/${kind}`,
      remoteAddress: ip(),
      headers: { cookie, ...headers },
      payload: body,
    });
  return { type, entry, user, cookie, post };
}

describe("POST /content/{typeKey}/{slug}/reviews — F-375: the composed page is refreshed by an own post", () => {
  it("🔴 F-375: posting, and withdrawing, an own post refresh the cached page", async () => {
    const { type, entry, post, cookie } = await setup();
    const before = await cachedPage(type.key, entry.slug);
    const res = await post("reviews", { bodySource: "Great", rating: 5 });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    expect(await before.gone(), "after the post").toBe(true);

    const again = await cachedPage(type.key, entry.slug);
    const del = await app.inject({
      method: "DELETE",
      url: `/me/ugc/${res.json().id}`,
      headers: { cookie },
    });
    expect(del.statusCode, del.body.slice(0, 200)).toBeLessThan(300);
    expect(await again.gone(), "after the withdrawal").toBe(true);
  });
});

describe("POST /content/{typeKey}/{slug}/reviews — F-376: one review per account, held by the database", () => {
  it("🔴 F-376: two reviews at once by one account leave one, and the other is 409", async () => {
    const { entry, post } = await setup();
    const results = await Promise.all([
      post("reviews", { bodySource: "First", rating: 5 }),
      post("reviews", { bodySource: "Second", rating: 4 }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await prisma.ugcPost.count({ where: { entryId: entry.id, kind: "REVIEW" } })).toBe(1);
  });

  it("F-376: the database itself refuses a second live review of one account on one entry", async () => {
    const { entry, user, post } = await setup();
    expect((await post("reviews", { bodySource: "First", rating: 5 })).statusCode).toBe(201);
    await expect(
      prisma.ugcPost.create({
        data: {
          kind: "REVIEW",
          entryId: entry.id,
          userId: user.id,
          bodySource: "x",
          bodyHtml: "x",
          organizationId: "org_root",
        },
      }),
    ).rejects.toThrow(/ugc_posts_one_review_per_user|Unique/);
  });
});

describe("POST /content/{typeKey}/{slug}/comments — F-377: a rating only where the type counts one", () => {
  it("🔴 F-377: a comment that carries a rating is 422", async () => {
    const { post } = await setup();
    const res = await post("comments", { bodySource: "hello", rating: 5 });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(422);
    expect(res.json().error.details.fields.rating).toBeTruthy();
  });

  it("🔴 F-377: a review with ratings switched off refuses a rating", async () => {
    const { post } = await setup({
      ...CONFIG,
      rating: { enabled: false, scale: 5, required: false },
    });
    const res = await post("reviews", { bodySource: "hello", rating: 5 });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(422);
    const plain = await post("reviews", { bodySource: "hello" });
    expect(plain.statusCode, plain.body.slice(0, 200)).toBe(201);
  });
});

describe("POST /content/{typeKey}/{slug}/reviews — F-614: the field map answers message keys, translated", () => {
  it("F-614 (already true): an out-of-range rating names its limit, in English and in Persian", async () => {
    const { post } = await setup();
    const en = await post("reviews", { bodySource: "x", rating: 9 });
    expect(en.statusCode).toBe(422);
    expect(en.json().error.details.fieldKeys.rating).toBe("ugc.rating_out_of_range");
    expect(en.json().error.details.fields.rating).toBe("Rating must be an integer from 1 to 5.");
    const fa = await post("reviews", { bodySource: "x", rating: 9 }, { "accept-language": "fa" });
    expect(fa.json().error.details.fields.rating).toContain("تا 5");
  });
});
