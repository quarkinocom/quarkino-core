import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * Endpoint QA — the signed-in member's home (M30 T30.25).
 *   GET  /me/dashboard            GET  /me/profile-completion
 *   GET  /me/notifications        POST /me/notifications/read
 *   GET|POST /me/saved-articles   DELETE /me/saved-articles/{entryId}
 *
 * 🔴 Every one of these seven responses declares
 * `{ type: "object", additionalProperties: true }`. Fastify strips **nothing**
 * on any of them — and `/me/dashboard` is the composite that aggregates the
 * caller's cases, notifications, saved articles and profile. So there is no
 * serialisation net anywhere on this surface, the explicit maps in
 * `me-dashboard.service.ts` are the only thing shaping the payloads, and the
 * scoping assertions are written over the whole serialised body rather than key
 * by key.
 *
 * The flow-level coverage is `test/integration/me-dashboard.test.ts` where it
 * exists; the documents reference it rather than repeating it.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { createContentType, attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

const markRead = (cookie: string | undefined, body?: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/notifications/read",
    ...(body === undefined ? {} : { payload: body }),
    ...(cookie ? { headers: { cookie } } : {}),
  });

const save = (cookie: string | undefined, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/saved-articles",
    payload: body,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const unsave = (cookie: string | undefined, entryId: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/saved-articles/${entryId}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

/** A published entry of its own content type — the thing a member may save. */
async function article(over: Record<string, unknown> = {}) {
  const type = await prisma.contentType.create({
    data: { key: `article-${unique()}`, name: "Article", kind: "COLLECTION", config: {} },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "How to apply",
      slug: `how-to-${unique()}`,
      status: "PUBLISHED",
      data: {},
      ...over,
    },
  });
}

function notificationFor(userId: string, over: Record<string, unknown> = {}) {
  return prisma.userNotification.create({
    data: {
      userId,
      kind: "case.status_changed",
      title: "Your case moved",
      body: "It is now with an officer.",
      data: { caseId: "c1" },
      ...over,
    },
  });
}

describe("GET /me/notifications — the in-app feed", () => {
  it("S1 200 — unread count beside the rows, newest first", async () => {
    const user = await asUser(app);
    const older = await notificationFor(user.id, { title: "First" });
    await prisma.userNotification.update({
      where: { id: older.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    await notificationFor(user.id, { title: "Second" });

    const body = (await get("/me/notifications", user.cookie)).json();
    expect(body.unreadCount).toBe(2);
    expect(body.notifications.map((n: { title: string }) => n.title)).toEqual(["Second", "First"]);
    expect(Object.keys(body.notifications[0]).sort()).toEqual([
      "body",
      "createdAt",
      "data",
      "id",
      "kind",
      "read",
      "title",
    ]);
  });

  it("S2 200 — a DIFFERENT input: an account with nothing in its feed", async () => {
    const user = await asUser(app);
    expect((await get("/me/notifications", user.cookie)).json()).toEqual({
      unreadCount: 0,
      notifications: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
  });

  it("S3 200 🔴 — one account's feed never contains another's (AC3)", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const theirs = await notificationFor(other.id, { title: "SOMEBODY-ELSES-NOTICE" });

    const res = await get("/me/notifications", user.cookie);
    expect(res.json()).toEqual({
      unreadCount: 0,
      notifications: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    // Over the whole body — and it is worth saying what that is worth NOW.
    // This assertion was written when the route had an open root and the
    // comment said so: "there is no response schema here to strip a stray
    // field, so a leak would arrive intact". #922 closed the root, so an
    // undeclared field no longer arrives and this check can no longer see one.
    // What it still catches is the leak that matters more: another account's
    // row coming back through the DECLARED properties, which is a wrong filter
    // rather than a wrong schema.
    expect(res.body).not.toContain("SOMEBODY-ELSES-NOTICE");
    expect(res.body).not.toContain(theirs.id);
  });

  it("S4 200 — `read` is a derived flag, not a stored one", async () => {
    const user = await asUser(app);
    await notificationFor(user.id, { readAt: new Date() });
    const res = await get("/me/notifications", user.cookie);
    const body = res.json();
    // `readAt` is a timestamp on the row and a boolean on the wire; the wire
    // shape is what a client renders, and it must not carry the timestamp.
    expect(body.notifications[0].read).toBe(true);
    expect(body.notifications[0]).not.toHaveProperty("readAt");
    // And over the RAW body, because `data` is declared `{}` — an open field
    // under no serialisation net, which a key-by-key check walks straight past
    // if a mapper ever nests the timestamp inside it.
    expect(res.body, "the stored timestamp must not arrive anywhere in the body").not.toContain(
      "readAt",
    );
    expect(body.unreadCount).toBe(0);
  });

  it("S5 401 — no credentials, then a garbage token", async () => {
    expectError(await get("/me/notifications"), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/notifications",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  it("S6 200 — a person's feed is never cached", async () => {
    const user = await asUser(app);
    expect((await get("/me/notifications", user.cookie)).headers["cache-control"]).toBe(
      "private, no-store",
    );
  });
});

describe("POST /me/notifications/read — mark them read", () => {
  it("S1 200 round-trip — named ids are marked and the count follows (AC1)", async () => {
    const user = await asUser(app);
    const one = await notificationFor(user.id);
    const two = await notificationFor(user.id);

    const res = await markRead(user.cookie, { ids: [one.id] });

    expect(res.json()).toEqual({ unreadCount: 1 });
    await expectPersisted("userNotification", { id: two.id }, { readAt: null });
    const marked = await prisma.userNotification.findUniqueOrThrow({ where: { id: one.id } });
    expect(marked.readAt).not.toBeNull();
  });

  it("S2 200 🔴 — re-posting the same ids changes nothing further (AC1)", async () => {
    // Idempotence is not "it does not error" — it is that the second call moves
    // no timestamp. The mark is `where: { readAt: null }`, so a row already
    // read is not touched, and a person's "read at" stays when they first read
    // it rather than when they last refreshed the page.
    const user = await asUser(app);
    const one = await notificationFor(user.id);
    await markRead(user.cookie, { ids: [one.id] });
    const firstReadAt = (await prisma.userNotification.findUniqueOrThrow({ where: { id: one.id } }))
      .readAt;

    const res = await markRead(user.cookie, { ids: [one.id] });

    expect(res.json()).toEqual({ unreadCount: 0 });
    expect(
      (await prisma.userNotification.findUniqueOrThrow({ where: { id: one.id } })).readAt,
    ).toEqual(firstReadAt);
  });

  it("S3 200 🔴 — another account's id is ignored, not marked (AC1)", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const theirs = await notificationFor(other.id);
    const mine = await notificationFor(user.id);

    const res = await markRead(user.cookie, { ids: [theirs.id, mine.id] });

    // Ignored rather than refused: a 404 naming the id would confirm it exists.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ unreadCount: 0 });
    await expectPersisted("userNotification", { id: theirs.id }, { readAt: null });
  });

  it("S4 200 — a DIFFERENT input: no ids at all marks the whole feed", async () => {
    const user = await asUser(app);
    await notificationFor(user.id);
    await notificationFor(user.id);

    expect((await markRead(user.cookie, {})).json()).toEqual({ unreadCount: 0 });
    await expectRowCount("userNotification", { userId: user.id, readAt: null }, 0);
  });

  it("🔴 F-553 S5 200 — an empty id list marks nothing: only an omitted one means all", async () => {
    const user = await asUser(app);
    await notificationFor(user.id);
    await notificationFor(user.id);

    // The same unread count as before, and no row moved.
    expect((await markRead(user.cookie, { ids: [] })).json()).toEqual({ unreadCount: 2 });
    await expectRowCount("userNotification", { userId: user.id, readAt: null }, 2);
  });

  it("S6 400 — the body is closed against anything else", async () => {
    const user = await asUser(app);
    expectValidationError(await markRead(user.cookie, { userId: "somebody-else" }));
  });

  it("S7 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await markRead(undefined, { ids: ["x"] }), 401, "UNAUTHORIZED");
    expect(envelope.details?.fields).toBeUndefined();
  });
});

describe("GET /me/saved-articles — what I kept", () => {
  it("S1 200 — each row resolves its entry", async () => {
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });

    const body = (await get("/me/saved-articles", user.cookie)).json();
    expect(body.articles).toHaveLength(1);
    expect(Object.keys(body.articles[0]).sort()).toEqual([
      "entryId",
      "image",
      "path",
      "savedAt",
      "slug",
      "title",
      "type",
      "typeKey",
    ]);
    expect(body.articles[0]).toMatchObject({ entryId: entry.id, title: "How to apply" });
  });

  it("S2 200 🔴 — a deleted entry drops out rather than appearing untitled", async () => {
    // The list resolves the entries in a second query, so an article that has
    // since been removed has no row to render. Dropping it is the decision; the
    // alternative is a card with no title that nothing can open.
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });
    await prisma.entry.update({ where: { id: entry.id }, data: { deletedAt: new Date() } });

    expect((await get("/me/saved-articles", user.cookie)).json().articles).toEqual([]);
  });

  it.each([
    ["unpublished", { status: "DRAFT" as const }],
    ["restricted to a role", { visibleToRoleIds: ["role_that_nobody_holds"] }],
    ["put behind a membership", { data: { requires_entitlement: "content.read" } }],
  ])(
    "S2b 200 🔒 — an article %s later drops out, with its current title (F-055)",
    async (_what, change) => {
      const user = await asUser(app);
      const entry = await article();
      expect((await save(user.cookie, { entryId: entry.id })).statusCode).toBe(204);
      // An editor withdraws it and renames it: the new title is nobody's business.
      await prisma.entry.update({
        where: { id: entry.id },
        data: { ...change, title: "WITHDRAWN-NEW-TITLE" },
      });

      const res = await get("/me/saved-articles", user.cookie);
      expect(res.json()).toMatchObject({ articles: [], total: 0 });
      expect(res.body).not.toContain("WITHDRAWN-NEW-TITLE");
      expect((await get("/me/dashboard", user.cookie)).json().savedCount).toBe(0);
    },
  );

  it("S2d 200 🔴 — an article outside its dates is neither listed nor counted, and the page is full (#265)", async () => {
    const user = await asUser(app);
    const kept = [];
    for (let i = 0; i < 4; i += 1) {
      const entry = await article();
      expect((await save(user.cookie, { entryId: entry.id })).statusCode).toBe(204);
      kept.push(entry);
    }
    // The two saved last are first in the list, and are members-only for a while longer.
    for (const entry of kept.slice(2)) {
      await prisma.entry.update({
        where: { id: entry.id },
        data: {
          title: "EARLY-TITLE",
          data: { early_access_until: new Date(Date.now() + 86_400_000).toISOString() },
        },
      });
    }

    const res = await get("/me/saved-articles?pageSize=2", user.cookie);
    expect(res.json().total).toBe(2);
    expect(res.json().articles.map((row: { entryId: string }) => row.entryId)).toEqual([
      kept[1]!.id,
      kept[0]!.id,
    ]);
    expect(res.body).not.toContain("EARLY-TITLE");
    expect((await get("/me/dashboard", user.cookie)).json().savedCount).toBe(2);

    // The window passes, and they are the person's again.
    await prisma.entry.updateMany({
      where: { id: { in: kept.map((entry) => entry.id) } },
      data: { data: { early_access_until: new Date(Date.now() - 1000).toISOString() } },
    });
    expect((await get("/me/saved-articles?pageSize=2", user.cookie)).json().total).toBe(4);
  });

  it("S2c 200 — published and open again, the saved row comes back (F-055)", async () => {
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });
    await prisma.entry.update({ where: { id: entry.id }, data: { status: "DRAFT" } });
    await prisma.entry.update({ where: { id: entry.id }, data: { status: "PUBLISHED" } });
    expect((await get("/me/saved-articles", user.cookie)).json().total).toBe(1);
  });

  it("S3 200 — a DIFFERENT input: nothing saved", async () => {
    const user = await asUser(app);
    expect((await get("/me/saved-articles", user.cookie)).json()).toEqual({
      articles: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
  });

  it("S4 200 🔴 — one account never sees another's saved list", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const entry = await article();
    await save(other.cookie, { entryId: entry.id });

    const res = await get("/me/saved-articles", user.cookie);
    expect(res.json()).toEqual({ articles: [], total: 0, page: 1, pageSize: 20 });
    expect(res.body).not.toContain(entry.id);
  });

  it("S5 401 — no credentials", async () => {
    expectError(await get("/me/saved-articles"), 401);
  });
});

describe("POST /me/saved-articles — keep one", () => {
  it("S1 204 round-trip — the relation is written once", async () => {
    const user = await asUser(app);
    const entry = await article();

    expect((await save(user.cookie, { entryId: entry.id })).statusCode).toBe(204);

    await expectPersisted(
      "userRelation",
      { userId: user.id, targetId: entry.id },
      { targetType: "entry", type: "favourite" },
    );
  });

  it("S2 204 🔴 — saving twice makes no second row, and does not move the timestamp (AC2)", async () => {
    // The upsert's `update` is deliberately empty. Re-saving that moved
    // `createdAt` would reorder somebody's "recently saved" list under them for
    // an action they did not take.
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });
    const first = await prisma.userRelation.findFirstOrThrow({
      where: { userId: user.id, targetId: entry.id },
    });

    expect((await save(user.cookie, { entryId: entry.id })).statusCode).toBe(204);

    await expectRowCount("userRelation", { userId: user.id, targetId: entry.id }, 1);
    const second = await prisma.userRelation.findFirstOrThrow({
      where: { userId: user.id, targetId: entry.id },
    });
    expect(second.createdAt).toEqual(first.createdAt);
  });

  it("S3 400 🔴 — an entry that is not published cannot be saved", async () => {
    const user = await asUser(app);
    const draftEntry = await article({ status: "DRAFT" });

    expectError(await save(user.cookie, { entryId: draftEntry.id }), 400);
    await expectRowCount("userRelation", { userId: user.id }, 0);
  });

  it("S4 400 — a DIFFERENT input: an entry id nobody has, and a deleted one", async () => {
    const user = await asUser(app);
    const gone = await article();
    await prisma.entry.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    expectError(await save(user.cookie, { entryId: "not-a-real-id" }), 400);
    expectError(await save(user.cookie, { entryId: gone.id }), 400);
  });

  it("S4b 400 🔒 — a members-only or role-restricted article cannot be saved (F-055)", async () => {
    const user = await asUser(app);
    const gated = await article({ data: { requires_entitlement: "content.read" } });
    const staff = await article({ visibleToRoleIds: ["role_that_nobody_holds"] });
    for (const entry of [gated, staff]) {
      expectError(await save(user.cookie, { entryId: entry.id }), 400);
    }
    await expectRowCount("userRelation", { userId: user.id }, 0);
  });

  it("S5 400 — the body is required and closed", async () => {
    const user = await asUser(app);
    expectValidationError(await save(user.cookie, {}), "entryId");
    expectValidationError(await save(user.cookie, { entryId: "x", userId: "somebody" }));
  });

  it("S6 401 — no credentials, whatever the body", async () => {
    expectError(await save(undefined, { entryId: "x" }), 401);
  });

  it("S7 204 🔴 — two people may save the same article", async () => {
    // The uniqueness is (user, target, type). An index that forgot the user
    // would make a popular article savable by exactly one person.
    const user = await asUser(app);
    const other = await asUser(app);
    const entry = await article();

    expect((await save(user.cookie, { entryId: entry.id })).statusCode).toBe(204);
    expect((await save(other.cookie, { entryId: entry.id })).statusCode).toBe(204);

    await expectRowCount("userRelation", { targetId: entry.id, type: "favourite" }, 2);
  });
});

describe("DELETE /me/saved-articles/{entryId} — let one go", () => {
  it("S1 204 round-trip — the relation is gone and the list is empty", async () => {
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });

    expect((await unsave(user.cookie, entry.id)).statusCode).toBe(204);

    await expectGone("userRelation", { userId: user.id, targetId: entry.id });
    expect((await get("/me/saved-articles", user.cookie)).json().articles).toEqual([]);
  });

  it("S2 204 🔴 — removing one that was never saved is a 204, not a 500 (AC2)", async () => {
    const user = await asUser(app);
    const entry = await article();

    // The delete is a `deleteMany`, so "nothing matched" is a successful no-op
    // rather than an error. That is the documented answer: the caller asked for
    // a state — not saved — and that state is now true.
    expect((await unsave(user.cookie, entry.id)).statusCode).toBe(204);
    expect((await unsave(user.cookie, "not-even-an-entry")).statusCode).toBe(204);
  });

  it("S3 204 🔴 — removing does not reach another account's save", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const entry = await article();
    await save(other.cookie, { entryId: entry.id });

    expect((await unsave(user.cookie, entry.id)).statusCode).toBe(204);

    // The delete is scoped by userId, so the same entry id from the wrong
    // account matches nothing — a `deleteMany` on the entry alone would empty
    // everybody's list.
    await expectPersisted("userRelation", { userId: other.id, targetId: entry.id }, {});
  });

  it("S4 401 — no credentials", async () => {
    expectError(await unsave(undefined, "x"), 401);
  });
});

describe("GET /me/profile-completion — how far along am I", () => {
  it("S1 200 round-trip 🔴 — filling a field moves the figure (AC4)", async () => {
    // Derived, not stored. A percentage cached on the row would drift the first
    // time anything wrote a name by another path, and nothing would notice.
    const user = await asUser(app, { firstName: null, lastName: null });

    const before = (await get("/me/profile-completion", user.cookie)).json().percent;
    await prisma.user.update({
      where: { id: user.id },
      data: { firstName: "Sofia", lastName: "Rossi" },
    });
    const after = (await get("/me/profile-completion", user.cookie)).json().percent;

    expect(after).toBeGreaterThan(before);
  });

  it("S2 200 — the answer is a percentage and nothing else", async () => {
    const user = await asUser(app);
    const body = (await get("/me/profile-completion", user.cookie)).json();
    expect(Object.keys(body)).toEqual(["percent"]);
    expect(body.percent).toBeGreaterThanOrEqual(0);
    expect(body.percent).toBeLessThanOrEqual(100);
  });

  it("S3 200 🔴 — a DIFFERENT input: a fully answered account reaches 100", async () => {
    // The figure used to be capped at 75 for anybody without a case, which made
    // it a nudge disguised as a measurement (M58 T58.6). 100 has to be
    // reachable by answering questions.
    const user = await asUser(app, { firstName: "Sofia", lastName: "Rossi" });
    expect((await get("/me/profile-completion", user.cookie)).json().percent).toBe(100);
  });

  it("S4 401 — no credentials", async () => {
    expectError(await get("/me/profile-completion"), 401);
  });
});

describe("GET /me/dashboard — one call for the whole page", () => {
  it("S1 200 — the composite carries every part the page needs", async () => {
    const user = await asUser(app);
    const entry = await article();
    await save(user.cookie, { entryId: entry.id });
    await notificationFor(user.id);

    const body = (await get("/me/dashboard", user.cookie)).json();
    expect(Object.keys(body).sort()).toEqual([
      "announcements",
      "caseCount",
      "faq",
      "latestCase",
      "profileCompletion",
      "recentNotifications",
      "savedCount",
      "savedCountByType",
      "unreadNotifications",
    ]);
    expect(body).toMatchObject({ savedCount: 1, unreadNotifications: 1, caseCount: 0 });
    expect(body.latestCase, "no case yet is null, not an omission").toBeNull();
  });

  it("S2 200 🔴 — a second seeded account appears nowhere in the payload (AC3)", async () => {
    // Six aggregates in one response, no response schema to strip anything, and
    // a scoping mistake in any ONE of them would look like a correct dashboard.
    // So the assertion is over the whole serialised body, against values only
    // the other account has.
    const user = await asUser(app);
    const other = await asUser(app);
    const theirEntry = await article({ title: "THEIR-SAVED-ARTICLE" });
    await save(other.cookie, { entryId: theirEntry.id });
    const theirNotice = await notificationFor(other.id, { title: "THEIR-NOTICE" });

    const res = await get("/me/dashboard", user.cookie);
    const body = res.json();

    expect(body).toMatchObject({
      savedCount: 0,
      unreadNotifications: 0,
      caseCount: 0,
      recentNotifications: [],
    });
    for (const [what, secret] of [
      ["their notification's title", "THEIR-NOTICE"],
      ["their notification's id", theirNotice.id],
      ["their saved article", theirEntry.id],
      ["their account id", other.id],
      ["their address", other.email],
    ] as const) {
      expect(res.body, `${what} reached somebody else's dashboard`).not.toContain(secret);
    }
    expectNoPii(body);
  });

  it("S3 200 — a DIFFERENT input: an account with a case shows its latest", async () => {
    const user = await asUser(app);
    const type = await prisma.contentType.create({
      data: {
        key: `program-${unique()}`,
        name: "Program",
        kind: "COLLECTION",
        config: { case: { enabled: true, statuses: ["draft"], initialStatus: "draft" } },
      },
    });
    const kase = await prisma.case.create({
      data: {
        userId: user.id,
        contentTypeId: type.id,
        status: "draft",
        trackingCode: `CASE-${unique()}`,
        data: {},
      },
    });

    const body = (await get("/me/dashboard", user.cookie)).json();
    expect(body.caseCount).toBe(1);
    expect(body.latestCase).toMatchObject({ id: kase.id, status: "draft" });
  });

  it("S4 200 — the recent feed is bounded, whatever the feed holds", async () => {
    const user = await asUser(app);
    for (let n = 0; n < 8; n += 1) await notificationFor(user.id, { title: `N${n}` });

    const body = (await get("/me/dashboard", user.cookie)).json();
    // Five, so a member with two hundred notices still gets a dashboard.
    expect(body.recentNotifications).toHaveLength(5);
    expect(body.unreadNotifications, "the COUNT is not truncated with the list").toBe(8);
  });

  it("S5 401 — no credentials, then a garbage token", async () => {
    expectError(await get("/me/dashboard"), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/dashboard",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  // Both branches of the public list: the plain one, and the SQL one a pinning
  // type takes, which applies the language and the organisation on its own.
  it.each([
    ["the plain list", {}],
    ["a pinning type's list", { engagement: { pinning: true } }],
  ] as const)(
    "S7 200 🔒 — announcements come through the public read, %s (F-053)",
    async (_branch, config) => {
      // It read rows by type and status only: a members-only entry, another
      // organisation's, every language at once, each with its whole `data`.
      const user = await asUser(app);
      const type = await createContentType({
        key: "dashboard_announcement",
        name: "Announcement",
        kind: "COLLECTION",
      });
      await prisma.contentType.update({
        where: { id: type.id },
        data: { config: config as Prisma.InputJsonObject },
      });
      for (const [index, key] of ["body", "members_note", "staff_note"].entries()) {
        const field = await createContentField({
          key,
          label: key,
          type: "TEXT",
          // A members-only field: the public view withholds it from a non-member.
          ...(key === "members_note" ? { config: { requiresEntitlement: "content.read" } } : {}),
        });
        await attachField(type.id, {
          fieldId: field.id,
          sortOrder: index,
          required: false,
          labelOverride: null,
          group: null,
        });
      }
      // An operators' field: it names a read permission, which no reader of the
      // home page holds as such.
      await prisma.contentTypeField.updateMany({
        where: { contentTypeId: type.id, field: { key: "staff_note" } },
        data: { readPermission: "content.edit" },
      });
      const other = await prisma.organization.create({
        data: { key: `branch-${unique()}`, name: "Branch" },
      });
      const announce = (title: string, over: Record<string, unknown> = {}) =>
        prisma.entry.create({
          data: {
            contentTypeId: type.id,
            title,
            slug: `a-${unique()}`,
            status: "PUBLISHED",
            publishedAt: new Date(),
            locale: "en",
            data: { body: "Open to all", members_note: "MEMBERS-FIELD", staff_note: "STAFF-FIELD" },
            ...over,
          },
        });
      await announce("PUBLIC-NOTICE");
      await announce("MEMBERS-NOTICE", {
        data: { body: "x", requires_entitlement: "content.read" },
      });
      await announce("STAFF-NOTICE", { visibleToRoleIds: ["role_that_nobody_holds"] });
      await announce("BRANCH-NOTICE", { organizationId: other.id });
      await announce("PERSIAN-NOTICE", { locale: "fa" });

      const res = await get("/me/dashboard", user.cookie);
      expect(res.statusCode).toBe(200);
      const announcements = res.json().announcements as { title: string; data: unknown }[];
      expect(announcements.map((a) => a.title)).toEqual(["PUBLIC-NOTICE"]);
      expect(announcements[0]!.data).toEqual({ body: "Open to all" });
      for (const secret of [
        "MEMBERS-NOTICE",
        "STAFF-NOTICE",
        "BRANCH-NOTICE",
        "PERSIAN-NOTICE",
        "MEMBERS-FIELD",
        "STAFF-FIELD",
      ]) {
        expect(res.body, `${secret} reached the home page`).not.toContain(secret);
      }
    },
  );

  it("S6 200 — the dashboard is never cached", async () => {
    const user = await asUser(app);
    expect((await get("/me/dashboard", user.cookie)).headers["cache-control"]).toBe(
      "private, no-store",
    );
  });
});
