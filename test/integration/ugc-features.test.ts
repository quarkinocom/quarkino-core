import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
// Read flags live so a toggle takes effect immediately in-test.
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("ugc features + page aggregate + events (T24.8)", () => {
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

  const setFlag = (key: string, enabled: boolean) =>
    prisma.featureFlag.upsert({ where: { key }, update: { enabled }, create: { key, enabled } });

  async function ugcEntry() {
    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: { ugc: { enabled: true, displayActive: true, maxDepth: 3 } },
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

  it("disabling `comments` 404s comment routes but leaves reviews reachable", async () => {
    const { type, entry } = await ugcEntry();
    await setFlag("comments", false);

    const comments = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(comments.statusCode).toBe(404);

    // reviews unaffected (200 with an empty list)
    const reviews = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews`,
    });
    expect(reviews.statusCode).toBe(200);

    // re-enable restores comments
    await setFlag("comments", true);
    const back = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(back.statusCode).toBe(200);
  });

  it("disabling `public_profiles` 404s the profile routes", async () => {
    await setFlag("public_profiles", false);
    expect((await app.inject({ method: "GET", url: "/profiles/anyone" })).statusCode).toBe(404);
  });

  it("the /page composition carries the UGC aggregate and is busted by moderation", async () => {
    const { type, entry } = await ugcEntry();
    await prisma.ugcPost.create({
      data: {
        kind: "REVIEW",
        entryId: entry.id,
        rating: 4,
        status: "APPROVED",
        bodySource: "ok",
        bodyHtml: "<p>ok</p>",
      },
    });
    const pending = await prisma.ugcPost.create({
      data: {
        kind: "REVIEW",
        entryId: entry.id,
        rating: 2,
        status: "PENDING",
        bodySource: "meh",
        bodyHtml: "<p>meh</p>",
      },
    });

    const page1 = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/page`,
    });
    expect(page1.json().ugc.reviews).toMatchObject({ average: 4, count: 1 });

    // Approve the pending review via the admin CRM → busts the page cache.
    const admin = await prisma.user.create({
      data: { email: `a-${Math.random()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${pending.id}/moderate`,
      headers: { cookie },
      payload: { status: "APPROVED" },
    });

    const page2 = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/page`,
    });
    expect(page2.json().ugc.reviews).toMatchObject({ average: 3, count: 2 }); // (4+2)/2, fresh
  });

  it("an official admin reply fires ugc.replied to the parent's author", async () => {
    const { entry } = await ugcEntry();
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        status: "APPROVED",
        bodySource: "hi",
        bodyHtml: "<p>hi</p>",
        authorEmail: "author@x.com",
      },
    });
    const admin = await prisma.user.create({
      data: { email: `a-${Math.random()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await app.inject({
      method: "POST",
      url: `/admin/ugc/${post.id}/reply`,
      headers: { cookie },
      payload: { bodySource: "official reply" },
    });
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.replied",
      expect.anything(),
      expect.objectContaining({ user: "author@x.com" }),
    );
  });

  it("approving a public profile fires profile.approved to its owner", async () => {
    const user = await prisma.user.create({
      data: { email: `u-${Math.random()}@x.com`, role: "CUSTOMER" },
    });
    await prisma.publicProfile.create({
      data: {
        userId: user.id,
        handle: `h${Math.random().toString(36).slice(2, 8)}`,
        isPublic: true,
      },
    });
    const admin = await prisma.user.create({
      data: { email: `a-${Math.random()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await app.inject({
      method: "PATCH",
      url: `/admin/ugc/profiles/${user.id}/moderate`,
      headers: { cookie },
      payload: { status: "APPROVED" },
    });
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "profile.approved",
      expect.anything(),
      expect.objectContaining({ user: user.email }),
    );
  });
});
