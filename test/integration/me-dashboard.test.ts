import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { WebSocket } from "ws";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
// M41 T41.3b retired `notifyUser` — the second writer of `user_notifications`.
// The inbox provider is the only writer now, and these fixtures seed rows
// directly because what they exercise is the READ surface, not the write path.
const { createUserNotification } =
  await import("../../src/repositories/notifications/user-notification.repository.js");
const { publishUserNotification } =
  await import("../../src/services/notifications/inbox-stream.js");
const notifyUser = async (userId: string, input: { kind: string; title: string; body: string }) => {
  const row = await createUserNotification({ userId, ...input });
  await publishUserNotification(userId, {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  });
};

describe("me dashboard (M22 T22.5)", () => {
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

  async function customer() {
    const u = await prisma.user.create({
      data: {
        email: `c-${Math.random().toString(36).slice(2)}@x.com`,
        role: "CUSTOMER",
        firstName: "Ada",
      },
    });
    return { id: u.id, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function publishedArticle() {
    const type = await prisma.contentType.create({
      data: {
        key: `article-${Math.random().toString(36).slice(2)}`,
        name: "Article",
        kind: "COLLECTION",
      },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Guide",
        slug: `g-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
  }

  it("lists + marks notifications read", async () => {
    const c = await customer();
    await notifyUser(c.id, { kind: "case.submitted", title: "One", body: "b" });
    await notifyUser(c.id, { kind: "case.status_changed", title: "Two", body: "b" });

    const feed = await app.inject({
      method: "GET",
      url: "/me/notifications",
      headers: { cookie: c.cookie },
    });
    expect(feed.json().unreadCount).toBe(2);
    expect(feed.json().notifications.length).toBe(2);

    const read = await app.inject({
      method: "POST",
      url: "/me/notifications/read",
      headers: { cookie: c.cookie },
      payload: {},
    });
    expect(read.json().unreadCount).toBe(0);
  });

  it("saves / lists / removes articles (idempotent; unpublished → 400)", async () => {
    const c = await customer();
    const entry = await publishedArticle();
    const save = (id: string) =>
      app.inject({
        method: "POST",
        url: "/me/saved-articles",
        headers: { cookie: c.cookie },
        payload: { entryId: id },
      });
    expect((await save(entry.id)).statusCode).toBe(204);
    expect((await save(entry.id)).statusCode).toBe(204); // idempotent
    const list = await app.inject({
      method: "GET",
      url: "/me/saved-articles",
      headers: { cookie: c.cookie },
    });
    expect(list.json().articles.length).toBe(1);

    const draft = await prisma.entry.create({
      data: {
        contentTypeId: entry.contentTypeId,
        title: "d",
        slug: `d-${Math.random()}`,
        status: "DRAFT",
        data: {},
      },
    });
    expect((await save(draft.id)).statusCode).toBe(400);

    const del = await app.inject({
      method: "DELETE",
      url: `/me/saved-articles/${entry.id}`,
      headers: { cookie: c.cookie },
    });
    expect(del.statusCode).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/me/saved-articles",
          headers: { cookie: c.cookie },
        })
      ).json().articles.length,
    ).toBe(0);
  });

  it("returns a profile-completion percent and a /me/dashboard composite", async () => {
    const c = await customer();
    // an announcements content type with one published entry
    const annType = await prisma.contentType.create({
      data: { key: "dashboard_announcement", name: "Announcements", kind: "COLLECTION" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: annType.id,
        title: "Welcome!",
        slug: "welcome",
        status: "PUBLISHED",
        data: { body: "hi" },
      },
    });
    await notifyUser(c.id, { kind: "case.submitted", title: "One", body: "b" });

    const pc = await app.inject({
      method: "GET",
      url: "/me/profile-completion",
      headers: { cookie: c.cookie },
    });
    expect(pc.json().percent).toBeGreaterThan(0);

    const dash = await app.inject({
      method: "GET",
      url: "/me/dashboard",
      headers: { cookie: c.cookie },
    });
    const body = dash.json();
    expect(body.unreadNotifications).toBe(1);
    expect(body.announcements[0]).toMatchObject({ title: "Welcome!" });
    expect(typeof body.profileCompletion).toBe("number");
  });

  it("pushes a live notification over the WebSocket stream", async () => {
    const c = await customer();
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const port = new URL(address).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/me/notifications/stream`, {
      headers: { cookie: c.cookie },
    });

    const received = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no WS message")), 4000);
      ws.on("message", (raw) => {
        clearTimeout(timer);
        resolve(JSON.parse(raw.toString()) as Record<string, unknown>);
      });
      ws.on("error", reject);
    });
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    // give the Redis SUBSCRIBE a moment to register, then publish
    await new Promise((r) => setTimeout(r, 150));
    await notifyUser(c.id, { kind: "case.status_changed", title: "Live!", body: "b" });

    const message = await received;
    expect(message.title).toBe("Live!");
    ws.close();
  });
});
