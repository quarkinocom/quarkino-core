import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/**
 * M24 close-out e2e — the full member ↔ guest ↔ moderator ↔ community loop.
 */
describe("UGC & moderation e2e (T24.9)", () => {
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

  async function customer(over: Partial<{ firstName: string; lastName: string }> = {}) {
    const u = await prisma.user.create({
      data: {
        email: `c-${Math.random().toString(36).slice(2)}@x.com`,
        firstName: over.firstName ?? "Cara",
        lastName: over.lastName ?? "Buyer",
        role: "CUSTOMER",
      },
    });
    return { id: u.id, email: u.email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }
  async function moderator() {
    const u = await prisma.user.create({
      data: {
        email: `m-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }
  async function entryOf(config: Prisma.InputJsonObject) {
    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: { ugc: config },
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
    return { type, entry };
  }

  it("member reviews → ops alert → moderated → public + aggregate + official reply", async () => {
    const { type, entry } = await entryOf({
      enabled: true,
      displayActive: true,
      moderation: "manual",
      rating: { enabled: true, scale: 5, required: true },
      fields: { name: "off", email: "off", text: "required" },
    });
    const member = await customer();

    // 1) Post a review — sanitized body, PENDING, ops alerted.
    const posted = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/reviews`,
      headers: { cookie: member.cookie },
      payload: { bodySource: "Superb!<script>alert(1)</script>", bodyFormat: "html", rating: 5 },
    });
    expect(posted.statusCode).toBe(201);
    expect(posted.json().bodyHtml).not.toContain("<script");
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.submitted.ops",
      expect.anything(),
      expect.anything(),
    );
    const reviewId = posted.json().id;

    // 2) Not public while pending.
    const before = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews`,
    });
    expect(before.json().total).toBe(0);
    expect(before.json().summary.count).toBe(0);

    // 3) Moderator approves → public + author notified + aggregate rises.
    const mod = await moderator();
    const approve = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/${reviewId}/moderate`,
      headers: { cookie: mod.cookie },
      payload: { status: "APPROVED" },
    });
    expect(approve.statusCode).toBe(200);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.approved",
      expect.anything(),
      expect.anything(),
    );

    const after = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/reviews`,
    });
    expect(after.json().total).toBe(1);
    expect(after.json().summary.average).toBe(5);

    const page = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/page`,
    });
    expect(page.json().ugc.reviews.count).toBe(1);

    // 4) Official admin reply appears distinguished in the public thread of a comment.
    const reply = await app.inject({
      method: "POST",
      url: `/admin/ugc/${reviewId}/reply`,
      headers: { cookie: mod.cookie },
      payload: { bodySource: "Thanks for the kind words!" },
    });
    expect(reply.statusCode).toBe(201);
    expect(reply.json().isOfficial).toBe(true);
  });

  it("a guest posts a comment with a required-phone matrix (no code change)", async () => {
    const { type, entry } = await entryOf({
      enabled: true,
      displayActive: true,
      moderation: "auto",
      allowGuests: true,
      requireLogin: false,
      fields: { name: "required", mobile: "required", email: "off", text: "required" },
    });

    // Missing the required phone → 422.
    const missing = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/comments`,
      payload: { bodySource: "hi", authorName: "Guest" },
    });
    expect(missing.statusCode).toBe(422);

    // With the phone → accepted (auto-approved).
    const ok = await app.inject({
      method: "POST",
      url: `/content/${type.key}/${entry.slug}/comments`,
      payload: { bodySource: "Loved it", authorName: "Guest", authorMobile: "+3912345" },
    });
    expect(ok.statusCode).toBe(201);
    const list = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/comments`,
    });
    expect(list.json().total).toBe(1);
  });

  it("a community pile-on past the threshold auto-holds a post + alerts ops once", async () => {
    await prisma.setting.create({
      data: {
        key: "ugc_report_threshold",
        group: "ugc",
        label: "t",
        type: "NUMBER",
        value: 2 as never,
      },
    });
    const { entry } = await entryOf({
      enabled: true,
      displayActive: true,
      fields: { text: "required" },
    });
    const author = await customer();
    const post = await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        userId: author.id,
        status: "APPROVED",
        bodySource: "spammy",
        bodyHtml: "<p>spammy</p>",
      },
    });

    const r1 = await customer();
    const r2 = await customer();
    await app.inject({
      method: "POST",
      url: `/ugc/${post.id}/report`,
      headers: { cookie: r1.cookie },
      payload: { reason: "spam" },
    });
    await app.inject({
      method: "POST",
      url: `/ugc/${post.id}/report`,
      headers: { cookie: r2.cookie },
      payload: { reason: "spam" },
    });

    const held = await prisma.ugcPost.findUnique({ where: { id: post.id } });
    expect(held?.status).toBe("PENDING"); // auto-held
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "ugc.reported.ops",
      expect.anything(),
      expect.anything(),
    );
  });
});
