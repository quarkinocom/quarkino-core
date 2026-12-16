import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { Prisma } = await import("../../../src/generated/prisma/client.js");

/**
 * A person's own inbox (M30 T30.96, #656).
 *
 * The design decision this surface is built on is that **every read is scoped by
 * `userId` in the query rather than filtered after it**, and that no route takes
 * a parameter naming a person. Both are stated in the route file; neither had a
 * test until now.
 *
 * That makes `ownership` the load-bearing class, and it is only assertable with
 * **two real accounts**. A test with one user proves the endpoint returns rows,
 * which is not the claim. Every scenario marked 🔴 below has a second actor in
 * it for that reason.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const post = (path: string, cookie?: string) =>
  app.inject({ method: "POST", url: path, ...(cookie ? { headers: { cookie } } : {}) });

let seq = 0;
/** One notification, a second after the last, so "newest first" never rests on the clock (#1307). */
const notify = (userId: string, over: Record<string, unknown> = {}) =>
  prisma.userNotification.create({
    data: {
      userId,
      kind: "order.shipped",
      title: `Notification ${++seq}`,
      body: "Something happened.",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)),
      ...over,
    },
  });

describe("GET /me/inbox — a person's own notifications", () => {
  it("S1 200 — newest first, with the fields a bell menu renders", async () => {
    const me = await asUser(app);
    await notify(me.id, { kind: "order.shipped", title: "Oldest" });
    await notify(me.id, { kind: "case.status_changed", title: "Middle" });
    await notify(me.id, { kind: "order.delivered", title: "Newest", readAt: new Date() });

    const res = await get("/me/inbox", me.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(3);
    expect(body.notifications.map((n: { title: string }) => n.title)).toEqual([
      "Newest",
      "Middle",
      "Oldest",
    ]);
    expect(body.notifications[0]).toMatchObject({ kind: "order.delivered" });
    expect(body.notifications[0].readAt).not.toBeNull();
    expect(body.notifications[1].readAt).toBeNull();
  });

  it("S2 — `unread=true` narrows the rows AND the total", async () => {
    // A total that still counted the whole inbox would paginate a filtered list
    // against an unfiltered count, which shows an empty last page.
    const me = await asUser(app);
    await notify(me.id);
    await notify(me.id, { readAt: new Date() });

    const body = (await get("/me/inbox?unread=true", me.cookie)).json();
    expect(body.notifications).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  it("S3 — `group` is a PREFIX match, not an equality", async () => {
    const me = await asUser(app);
    await notify(me.id, { kind: "order.shipped" });
    await notify(me.id, { kind: "order.delivered" });
    await notify(me.id, { kind: "case.status_changed" });

    const body = (await get("/me/inbox?group=order", me.cookie)).json();
    expect(body.total).toBe(2);
    expect(body.notifications.every((n: { kind: string }) => n.kind.startsWith("order."))).toBe(
      true,
    );
  });

  it("S4 — pagination bounds are echoed and the total is of the whole set", async () => {
    const me = await asUser(app);
    await notify(me.id);
    await notify(me.id);
    await notify(me.id);

    const body = (await get("/me/inbox?page=2&pageSize=1", me.cookie)).json();
    expect(body.notifications).toHaveLength(1);
    expect(body).toMatchObject({ total: 3, page: 2, pageSize: 1 });
  });

  it("S4b — two notifications of one instant are each on exactly one page (#1307)", async () => {
    const me = await asUser(app);
    const at = new Date(Date.UTC(2026, 0, 2));
    const a = await notify(me.id, { title: "Tied A", createdAt: at });
    const b = await notify(me.id, { title: "Tied B", createdAt: at });

    const pages = [];
    for (const page of [1, 2]) {
      const body = (await get(`/me/inbox?page=${page}&pageSize=1`, me.cookie)).json();
      pages.push(...(body.notifications as { id: string }[]).map((n) => n.id));
    }
    // Both, once each, the higher id first.
    expect(pages).toEqual([a.id, b.id].sort().reverse());
  });

  it("S5 200 — an account with nothing is an empty list, not an error", async () => {
    const me = await asUser(app);
    const body = (await get("/me/inbox", me.cookie)).json();
    expect(body).toMatchObject({ notifications: [], total: 0 });
  });

  it("🔴 S6 — a second account sees none of the first's, asserted with two real users", async () => {
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    const hers = await notify(a.id, { title: "Only for A" });
    await notify(b.id, { title: "Only for B" });

    const res = await get("/me/inbox", b.cookie);
    const body = res.json();
    expect(body.total).toBe(1);
    expect(body.notifications[0].title).toBe("Only for B");
    // Over the whole serialised body: a leak that arrived as a nested field or a
    // renamed one would pass a key-by-key check.
    expect(res.body).not.toContain(hers.id);
    expect(res.body).not.toContain("Only for A");
  });

  it("S7 400 — a malformed group is refused by the schema before any query runs", async () => {
    const me = await asUser(app);
    await notify(me.id);
    const res = await get("/me/inbox?group=Order.", me.cookie);
    expect(res.statusCode).toBe(400);
  });

  it("S8 401 — no cookie, and a garbage token", async () => {
    const me = await asUser(app);
    await notify(me.id, { title: "Private" });

    const anonymous = await get("/me/inbox");
    const garbage = await get("/me/inbox", "access_token=not-a-real-token");
    expect(anonymous.statusCode).toBe(401);
    expect(garbage.statusCode).toBe(401);
    expect(anonymous.body).not.toContain("Private");
  });
});

describe("GET /me/inbox/unread-count — the most-polled endpoint in the product", () => {
  it("S1 200 — counts the unread and not the read", async () => {
    const me = await asUser(app);
    for (let i = 0; i < 4; i += 1) await notify(me.id);
    await notify(me.id, { readAt: new Date() });
    await notify(me.id, { readAt: new Date() });

    const res = await get("/me/inbox/unread-count", me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ unread: 4 });
  });

  it("S2 200 — an empty account is a zero, never an empty body or a 404", async () => {
    const me = await asUser(app);
    expect((await get("/me/inbox/unread-count", me.cookie)).json()).toEqual({ unread: 0 });
  });

  it("🔴 S3 — the count is the caller's own, with a second account holding unread rows", async () => {
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    for (let i = 0; i < 5; i += 1) await notify(a.id);
    await notify(b.id);

    expect((await get("/me/inbox/unread-count", b.cookie)).json()).toEqual({ unread: 1 });
    expect((await get("/me/inbox/unread-count", a.cookie)).json()).toEqual({ unread: 5 });
  });

  it("🔴 S4 — the planner uses the (user_id, read_at, created_at) index, not a scan", async () => {
    // Issue AC 2, and the reason it says "the query plan rather than by timing
    // it": a stopwatch passes on a fast box with a sequential scan still in it.
    //
    // 🔴 Size is not enough; SELECTIVITY is the thing. A first version put all
    // 4,000 rows under one account, and the planner chose a sequential scan —
    // correctly, because the predicate then matched two thirds of the table.
    // Real inboxes are the opposite: one person's unread rows are a sliver of
    // everybody's. So the fixture is 4,000 rows across 200 accounts, which is
    // what makes the index the right answer and the assertion meaningful.
    //
    // Below a few thousand rows Postgres also treats the whole table as free and
    // scans it whatever indexes exist, so a smaller fixture would assert the
    // planner's small-table shortcut and keep passing after the index was
    // dropped.
    const me = await asUser(app);
    const crowd = Array.from({ length: 200 }, (_, i) => ({
      email: `crowd-${i}-${Date.now()}@example.test`,
      role: "CUSTOMER" as const,
      emailVerifiedAt: new Date(),
    }));
    await prisma.user.createMany({ data: crowd });
    const others = await prisma.user.findMany({
      where: { email: { in: crowd.map((c) => c.email) } },
      select: { id: true },
    });
    expect(others).toHaveLength(200);

    await prisma.userNotification.createMany({
      data: Array.from({ length: 4000 }, (_, i) => ({
        userId: others[i % others.length]!.id,
        kind: "order.shipped",
        title: `n${i}`,
        body: "b",
        ...(i % 3 === 0 ? { readAt: new Date() } : {}),
      })),
    });
    // The caller's own sliver, so the row the endpoint counts really exists.
    await notify(me.id);
    await prisma.$executeRawUnsafe("ANALYZE user_notifications");

    const plan = (
      await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`
        EXPLAIN SELECT count(*) FROM user_notifications
        WHERE user_id = ${me.id} AND read_at IS NULL
      `)
    )
      .map((row) => row["QUERY PLAN"])
      .join("\n");

    expect(plan, `the planner chose:\n${plan}`).not.toMatch(/Seq Scan on user_notifications/);
    expect(plan, `the planner chose:\n${plan}`).toMatch(/user_notifications_user_id_read_at/);
  });

  it("S5 401 — no cookie, and a garbage token", async () => {
    expect((await get("/me/inbox/unread-count")).statusCode).toBe(401);
    expect((await get("/me/inbox/unread-count", "access_token=not-a-real-token")).statusCode).toBe(
      401,
    );
  });
});

describe("POST /me/inbox/{id}/read — marking one", () => {
  it("S1 204 — the row's readAt is set, read back from the database", async () => {
    const me = await asUser(app);
    const row = await notify(me.id);

    const res = await post(`/me/inbox/${row.id}/read`, me.cookie);
    expect(res.statusCode).toBe(204);
    const after = await prisma.userNotification.findUnique({ where: { id: row.id } });
    expect(after?.readAt).not.toBeNull();
  });

  it("S2 204 — calling it twice is idempotent", async () => {
    const me = await asUser(app);
    const row = await notify(me.id);

    await post(`/me/inbox/${row.id}/read`, me.cookie);
    const again = await post(`/me/inbox/${row.id}/read`, me.cookie);
    expect(again.statusCode).toBe(204);
    expect((await get("/me/inbox/unread-count", me.cookie)).json()).toEqual({ unread: 0 });
  });

  it("🔴 S3 — another account's notification is 404, and stays unread", async () => {
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    const hers = await notify(a.id);

    const res = await post(`/me/inbox/${hers.id}/read`, b.cookie);
    expect(res.statusCode).toBe(404);
    const after = await prisma.userNotification.findUnique({ where: { id: hers.id } });
    expect(after?.readAt).toBeNull();
  });

  it("🔴 S4 — a foreign id and an invented one are the SAME refusal", async () => {
    // A 403 here would say "this id is real and is not yours", which is how an
    // inbox is enumerated. The pair is the assertion; either alone proves
    // nothing about the distinction.
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    const hers = await notify(a.id);

    const foreign = await post(`/me/inbox/${hers.id}/read`, b.cookie);
    const invented = await post("/me/inbox/does-not-exist/read", b.cookie);
    expect(foreign.statusCode).toBe(404);
    expect(invented.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe(invented.json().error.code);
    expect(foreign.json().error.message).toBe(invented.json().error.message);
  });

  it("S5 401 — no cookie or a garbage token, and the row stays unread", async () => {
    const me = await asUser(app);
    const row = await notify(me.id);

    expect((await post(`/me/inbox/${row.id}/read`)).statusCode).toBe(401);
    expect(
      (await post(`/me/inbox/${row.id}/read`, "access_token=not-a-real-token")).statusCode,
    ).toBe(401);
    const after = await prisma.userNotification.findUnique({ where: { id: row.id } });
    expect(after?.readAt).toBeNull();
  });
});

describe("POST /me/inbox/read-all — clearing the bell", () => {
  it("S1 200 — reports how many it changed, and every row is read", async () => {
    const me = await asUser(app);
    await notify(me.id);
    await notify(me.id);
    await notify(me.id);

    const res = await post("/me/inbox/read-all", me.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ updated: 3 });
    expect(await prisma.userNotification.count({ where: { userId: me.id, readAt: null } })).toBe(0);
  });

  it("S2 200 — the second call reports 0, which is what makes it self-describing", async () => {
    const me = await asUser(app);
    await notify(me.id);

    await post("/me/inbox/read-all", me.cookie);
    expect((await post("/me/inbox/read-all", me.cookie)).json()).toEqual({ updated: 0 });
  });

  it("S3 200 — nothing to clear is a zero, not an error", async () => {
    const me = await asUser(app);
    expect((await post("/me/inbox/read-all", me.cookie)).json()).toEqual({ updated: 0 });
  });

  it("🔴 S4 — clearing one account leaves the other's unread count untouched", async () => {
    // The risk in a mark-all is not that it fails; it is that it succeeds too
    // widely, and a `where` that lost its userId looks exactly like a working
    // feature to whoever wrote it.
    const [a, b] = await Promise.all([asUser(app), asUser(app)]);
    await notify(a.id);
    await notify(a.id);
    const hers = await notify(b.id);

    expect((await post("/me/inbox/read-all", a.cookie)).json()).toEqual({ updated: 2 });

    expect((await get("/me/inbox/unread-count", b.cookie)).json()).toEqual({ unread: 1 });
    const untouched = await prisma.userNotification.findUnique({ where: { id: hers.id } });
    expect(untouched?.readAt).toBeNull();
  });

  it("S5 401 — no cookie or a garbage token, and nothing is marked", async () => {
    const me = await asUser(app);
    await notify(me.id);

    expect((await post("/me/inbox/read-all")).statusCode).toBe(401);
    expect((await post("/me/inbox/read-all", "access_token=not-a-real-token")).statusCode).toBe(
      401,
    );
    expect(await prisma.userNotification.count({ where: { userId: me.id, readAt: null } })).toBe(1);
  });
});
