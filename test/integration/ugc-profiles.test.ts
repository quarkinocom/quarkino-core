import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("public profiles (T24.7)", () => {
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

  async function member() {
    const u = await prisma.user.create({
      data: { email: `m-${Math.random().toString(36).slice(2)}@x.com`, role: "CUSTOMER" },
    });
    return { id: u.id, email: u.email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }
  async function superAdmin() {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  const putProfile = (cookie: string, body: InjectBody) =>
    app.inject({ method: "PUT", url: "/me/profile/public", headers: { cookie }, payload: body });

  it("a fresh profile is PENDING and not publicly visible; approval makes it public", async () => {
    const user = await member();
    const put = await putProfile(user.cookie, {
      handle: "JaneDoe",
      displayName: "Jane",
      isPublic: true,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().handle).toBe("janedoe"); // lowercased
    expect(put.json().profileStatus).toBe("PENDING");

    // not public while pending
    expect((await app.inject({ method: "GET", url: "/profiles/janedoe" })).statusCode).toBe(404);

    // moderator approves
    const admin = await superAdmin();
    const mod = await app.inject({
      method: "PATCH",
      url: `/admin/ugc/profiles/${user.id}/moderate`,
      headers: { cookie: admin.cookie },
      payload: { status: "APPROVED" },
    });
    expect(mod.statusCode).toBe(200);

    const pub = await app.inject({ method: "GET", url: "/profiles/janedoe" });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().displayName).toBe("Jane");
  });

  it("duplicate / reserved / malformed handles are rejected", async () => {
    const a = await member();
    const b = await member();
    await putProfile(a.cookie, { handle: "taken", isPublic: true });

    expect((await putProfile(b.cookie, { handle: "taken" })).statusCode).toBe(409);
    expect((await putProfile(b.cookie, { handle: "admin" })).statusCode).toBe(409);
    expect((await putProfile(b.cookie, { handle: "no" })).statusCode).toBe(400); // too short
    expect((await putProfile(b.cookie, { handle: "Bad Handle!" })).statusCode).toBe(400);
  });

  it("editing a bio re-sets the profile to PENDING", async () => {
    const user = await member();
    const admin = await superAdmin();
    await putProfile(user.cookie, { handle: "editme", isPublic: true });
    await app.inject({
      method: "PATCH",
      url: `/admin/ugc/profiles/${user.id}/moderate`,
      headers: { cookie: admin.cookie },
      payload: { status: "APPROVED" },
    });
    // now approved + public
    expect((await app.inject({ method: "GET", url: "/profiles/editme" })).statusCode).toBe(200);

    const edited = await putProfile(user.cookie, {
      handle: "editme",
      bio: "new bio",
      isPublic: true,
    });
    expect(edited.json().profileStatus).toBe("PENDING");
    expect((await app.inject({ method: "GET", url: "/profiles/editme" })).statusCode).toBe(404);
  });

  it("the public profile lists approved UGC only and never leaks email/ids", async () => {
    const user = await member();
    const admin = await superAdmin();
    await putProfile(user.cookie, { handle: "author1", displayName: "Author One", isPublic: true });
    await app.inject({
      method: "PATCH",
      url: `/admin/ugc/profiles/${user.id}/moderate`,
      headers: { cookie: admin.cookie },
      payload: { status: "APPROVED" },
    });

    const type = await prisma.contentType.create({
      data: {
        key: `p-${Math.random().toString(36).slice(2)}`,
        name: "P",
        kind: "COLLECTION",
        config: {},
      },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "A bag", slug: "bag", status: "PUBLISHED", data: {} },
    });
    await prisma.ugcPost.create({
      data: {
        kind: "REVIEW",
        entryId: entry.id,
        userId: user.id,
        rating: 5,
        status: "APPROVED",
        bodySource: "great",
        bodyHtml: "<p>great</p>",
      },
    });
    await prisma.ugcPost.create({
      data: {
        kind: "COMMENT",
        entryId: entry.id,
        userId: user.id,
        status: "PENDING",
        bodySource: "hidden",
        bodyHtml: "<p>hidden</p>",
      },
    });

    const pub = await app.inject({ method: "GET", url: "/profiles/author1" });
    const body = pub.json();
    expect(body.posts).toHaveLength(1); // approved only
    expect(body.posts[0].entryTitle).toBe("A bag");
    const json = JSON.stringify(body);
    expect(json).not.toContain(user.email);
    expect(json).not.toContain(user.id);
  });

  it("an avatar must be an existing IMAGE asset", async () => {
    const user = await member();
    const raw = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `k-${Math.random()}`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "x.pdf",
        checksum: `c-${Math.random()}`,
      },
    });
    const bad = await putProfile(user.cookie, { handle: "avataruser", avatarAssetId: raw.id });
    // 422 naming the field since #1092: the old 400 carried no `details.fields`,
    // so a panel had nothing to draw against the box the member chose from.
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields).toHaveProperty("avatarAssetId");
  });
});
