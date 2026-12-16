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
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

/**
 * Endpoint QA for an author's own UGC (M30 T30.27 / issue #596).
 *
 * The three routes share one authorisation rule and it is not the usual one:
 * somebody else's post is a **404**, not a 403, so the list, the edit and the
 * delete all have to be proved against a second real account rather than
 * against a missing id.
 */

let app: FastifyInstance;
const unique = () => Math.random().toString(36).slice(2, 10);

const CONFIG = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  moderation: "manual",
  allowGuests: true,
  editWindowMinutes: 15,
  fields: { name: "required", email: "required", text: "required" },
  ...over,
});

async function ugcEntry(config: Prisma.InputJsonObject = CONFIG()) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${unique()}`,
      name: "Product",
      kind: "COLLECTION",
      config: { ugc: config },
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
  return { typeKey: type.key, entry, slug: entry.slug };
}

function seedPost(
  entryId: string,
  userId: string,
  over: Partial<Prisma.UgcPostUncheckedCreateInput> = {},
) {
  const bodySource = typeof over.bodySource === "string" ? over.bodySource : "seeded";
  return prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId,
      userId,
      status: "PENDING",
      bodyHtml: `<p>${bodySource}</p>`,
      bodyFormat: "plain",
      authorName: "Seed",
      ...over,
      bodySource,
    },
  });
}

const list = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/ugc/${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const patch = (id: string, body: Record<string, unknown>, cookie?: string) =>
  app.inject({
    method: "PATCH",
    url: `/me/ugc/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
    payload: body,
  });

const remove = (id: string, cookie?: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/ugc/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /me/ugc/ — the only surface where a held post is visible to somebody", () => {
  it("S1 200 — every status of the caller's own, with SPAM masked and the row unchanged", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    for (const status of ["PENDING", "APPROVED", "REJECTED", "SPAM"] as const) {
      await seedPost(entry.id, user.id, { bodySource: `mine-${status}`, status });
    }

    const body = (await list(user.cookie)).json();
    expect(body.total).toBe(4);
    const byBody = Object.fromEntries(
      body.items.map((i: { bodySource: string; status: string }) => [i.bodySource, i.status]),
    );
    expect(byBody["mine-APPROVED"]).toBe("APPROVED");
    expect(byBody["mine-REJECTED"]).toBe("REJECTED");
    expect(byBody["mine-SPAM"], "the author is never told they were caught").toBe("PENDING");
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { bodySource: "mine-SPAM" } })).status,
      "and the row still says what really happened",
    ).toBe("SPAM");
  });

  /** Each own post's status, by its body — the rows a mask is compared across. */
  const statusesOf = async (cookie: string): Promise<Record<string, string>> =>
    Object.fromEntries(
      ((await list(cookie)).json().items as { bodySource: string; status: string }[]).map((i) => [
        i.bodySource,
        i.status,
      ]),
    );

  it("🔴 S1b 200 — under auto moderation a SPAM post reads as the clean post beside it (#1104)", async () => {
    // AC 1 + AC 3. Under `auto` a clean post is APPROVED on submit and PENDING
    // never happens legitimately, so the hard-coded PENDING this list used to
    // fall back on was the announcement the mask exists to prevent. Asserted as
    // a COMPARISON of two rows in one response: an oracle is a difference.
    const user = await asUser(app);
    const { entry } = await ugcEntry(CONFIG({ moderation: "auto" }));
    await seedPost(entry.id, user.id, { bodySource: "clean", status: "APPROVED" });
    await seedPost(entry.id, user.id, { bodySource: "caught", status: "SPAM" });

    const status = await statusesOf(user.cookie);
    expect(status.caught, "the spam row must read as the clean row does").toBe(status.clean);
    expect(status.caught).toBe("APPROVED");
  });

  it("🔴 S1c 200 — one list, two surfaces: each post is masked by its own type's moderation (#1104)", async () => {
    // AC 1 and AC 2 in ONE response, which is what proves the per-row join: a
    // single configuration applied to the whole list gets one of them wrong.
    const user = await asUser(app);
    const surfaces = [
      { name: "auto", clean: "APPROVED", ...(await ugcEntry(CONFIG({ moderation: "auto" }))) },
      { name: "manual", clean: "PENDING", ...(await ugcEntry(CONFIG({ moderation: "manual" }))) },
    ] as const;
    for (const { name, clean, entry } of surfaces) {
      await seedPost(entry.id, user.id, { bodySource: `${name}-clean`, status: clean });
      await seedPost(entry.id, user.id, { bodySource: `${name}-caught`, status: "SPAM" });
    }

    const status = await statusesOf(user.cookie);
    for (const { name, clean } of surfaces) {
      expect(status[`${name}-caught`], name).toBe(status[`${name}-clean`]);
      expect(status[`${name}-caught`], name).toBe(clean);
    }

    // AC 4 — the moderator is told the truth under both settings.
    const moderator = await asAdmin(app, ["ugc:manage"]);
    const queue = await app.inject({
      method: "GET",
      url: "/admin/ugc?status=SPAM",
      headers: { cookie: moderator.cookie },
    });
    expect(queue.statusCode, queue.body).toBe(200);
    const caught = (queue.json().items as { bodySource: string; status: string }[])
      .map((i) => `${i.bodySource}:${i.status}`)
      .sort();
    expect(caught).toEqual(["auto-caught:SPAM", "manual-caught:SPAM"]);
  });

  it("S1d 200 — a type that has since stopped taking posts still masks by the moderation it had (#1104)", async () => {
    // The list outlives the switch: the author still sees posts written while
    // the type accepted them, and they are masked by the moderation they were
    // written under — not by the default a disabled type would read as.
    const user = await asUser(app);
    const { entry } = await ugcEntry(CONFIG({ moderation: "auto", enabled: false }));
    await seedPost(entry.id, user.id, { bodySource: "clean", status: "APPROVED" });
    await seedPost(entry.id, user.id, { bodySource: "caught", status: "SPAM" });

    const status = await statusesOf(user.cookie);
    expect(status.caught).toBe(status.clean);
  });

  it("S2 200 — a DIFFERENT input: the page and the sort both move, and the total does not", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    await seedPost(entry.id, user.id, {
      bodySource: "older",
      createdAt: new Date(Date.now() - 60_000),
    });
    await seedPost(entry.id, user.id, { bodySource: "newer" });

    const first = (await list(user.cookie, "?pageSize=1&page=1")).json();
    const second = (await list(user.cookie, "?pageSize=1&page=2")).json();
    expect(first.items[0].bodySource, "newest first by default").toBe("newer");
    expect(second.items[0].bodySource).toBe("older");
    expect([first.total, second.total], "the total is of the set, not the page").toEqual([2, 2]);

    const ascending = (await list(user.cookie, "?sort=createdAt")).json();
    expect(ascending.items[0].bodySource).toBe("older");
  });

  it("S3 200 🔴 — another account's posts are absent, by id and by content", async () => {
    const user = await asUser(app);
    const other = await asUser(app);
    const { entry } = await ugcEntry();
    await seedPost(entry.id, user.id, { bodySource: "mine" });
    const theirs = await seedPost(entry.id, other.id, { bodySource: "THEIRS-SECRET" });

    const res = await list(user.cookie);
    expect(res.json().items).toHaveLength(1);
    expect(res.body, "another account's post reached this list").not.toContain(theirs.id);
    expect(res.body).not.toContain("THEIRS-SECRET");
  });

  it("S4 200 — a soft-deleted post is gone from its author's list too", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    await seedPost(entry.id, user.id, { bodySource: "kept" });
    await seedPost(entry.id, user.id, { bodySource: "withdrawn", deletedAt: new Date() });

    const body = (await list(user.cookie)).json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].bodySource).toBe("kept");
  });

  it("S5 400 — two different 400s from one query string, and only one carries details.fields", async () => {
    const user = await asUser(app);
    // The schema's refusals: a field map the panel renders inline.
    expectValidationError(await list(user.cookie, "?sort=nonsense"), "sort");
    expectValidationError(await list(user.cookie, "?pageSize=101"), "pageSize");

    // The list contract's own date parser refuses later and differently — a
    // plain BAD_REQUEST naming the parameter in the message. What matters is
    // that it refuses at all: the implementation this replaced dropped an
    // unparseable filter and answered 200 with the whole table.
    const badDate = await list(user.cookie, "?createdFrom=not-a-date");
    expectError(badDate, 400, "BAD_REQUEST");
    expect(badDate.json().error.message, "the refusal names the parameter").toContain(
      "createdFrom",
    );
    expect(badDate.json().error.details?.fields).toBeUndefined();
  });

  it("S6 401 — no credentials, then a garbage token", async () => {
    const anon = await list();
    expectError(anon, 401);
    expect(anon.json().error.details?.fields).toBeUndefined();
    expectError(await list("access_token=not-a-jwt"), 401);
  });

  it("S7 200 — an account that has never posted gets the page meta, not a bare array", async () => {
    const user = await asUser(app);
    expect((await list(user.cookie)).json()).toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
  });

  it("S8 200 — the total describes the FILTERED list, not everything (#900)", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();

    /*
     * AC1/AC2, and the fixture's three numbers are the assertion.
     *
     * 🔴 Thirty posts, ten inside the filter, four to a page — so the total
     * (10) differs from the unfiltered count (30) AND from the page's own
     * length (4). A fixture where any two of those coincide cannot fail: the
     * defect returned the unfiltered count, and the lazy repair returns
     * `items.length`, and a 10-of-10-on-one-page fixture calls both of them
     * correct. The old skipped version of this scenario had exactly that shape.
     */
    const old = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    for (let i = 0; i < 20; i++) {
      await seedPost(entry.id, user.id, { bodySource: `old-${i}`, createdAt: old });
    }
    for (let i = 0; i < 10; i++) {
      await seedPost(entry.id, user.id, { bodySource: `recent-${i}` });
    }

    const today = new Date().toISOString().slice(0, 10);
    const body = (await list(user.cookie, `?createdFrom=${today}&pageSize=4`)).json();
    expect(body.items, "the page is the page size").toHaveLength(4);
    expect(body.total, "a client paging on this walks off the end of the set").toBe(10);
    expect(body.pageSize).toBe(4);

    // The unfiltered read still counts everything, so the narrowing is what
    // moved the number rather than the number having been wrong all along.
    expect((await list(user.cookie)).json().total).toBe(30);
  });

  it("S9 200 🔴 — what the row records about the request does not come back out", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    await seedPost(entry.id, user.id, {
      ip: "203.0.113.5",
      userAgent: "CurlBot/9",
      authorEmail: "recorded-secret@example.com",
      moderationNote: "held by a moderator",
    });

    const res = await list(user.cookie);
    for (const [what, secret] of [
      ["the source address", "203.0.113.5"],
      ["the user agent", "CurlBot/9"],
      ["the stored address", "recorded-secret@example.com"],
      ["the moderator's note", "held by a moderator"],
    ] as const) {
      expect(res.body, `${what} reached the author's own list`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });
});

describe("PATCH /me/ugc/{id} — an edit is refused after moderation, never re-queued", () => {
  it("S1 200 — a pending post inside its window is edited and stays pending", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id, { bodySource: "first draft" });

    const res = await patch(post.id, { bodySource: "second draft" }, user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().bodySource).toBe("second draft");
    expect(res.json().status, "an edit does not advance moderation").toBe("PENDING");
  });

  it("S2 200 — a DIFFERENT input: the title is replaced, then cleared", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id, { title: "Original" });

    await patch(post.id, { bodySource: "body", title: "Replaced" }, user.cookie);
    expect((await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).title).toBe(
      "Replaced",
    );

    await patch(post.id, { bodySource: "body", title: "" }, user.cookie);
    expect(
      (await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).title,
      "an empty title clears it rather than storing an empty string",
    ).toBeNull();
  });

  it("S3 200 🔴 — the round trip: the source is kept, the html is re-sanitised, the status is not touched", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);
    const payload = `<b>kept</b><script>alert(1)</script>`;

    const res = await patch(post.id, { bodySource: payload, bodyFormat: "html" }, user.cookie);
    expect(res.statusCode, res.body).toBe(200);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.bodySource, "the source is stored verbatim on an edit too").toBe(payload);
    expect(row.bodyHtml).toContain("<b>kept</b>");
    expect(row.bodyHtml, "an edit is sanitised like a create").not.toContain("<script");
    expect(row.editedAt, "the edit is dated").not.toBeNull();
    expect(row.status).toBe("PENDING");
  });

  it("S4 409 🔴 — an APPROVED post cannot be rewritten under the moderator who read it (AC3)", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id, {
      bodySource: "what was approved",
      status: "APPROVED",
    });

    const res = await patch(post.id, { bodySource: "something else entirely" }, user.cookie);
    expectError(res, 409);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.bodySource, "the refusal must not have written anything").toBe("what was approved");
    expect(row.status, "and it must not have re-queued it either").toBe("APPROVED");
    expect(row.editedAt).toBeNull();
  });

  it("S5 409 🔴 — a pending post whose window has closed, refused differently", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry(CONFIG({ editWindowMinutes: 15 }));
    const stale = await seedPost(entry.id, user.id, {
      bodySource: "written yesterday",
      createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    const approved = await seedPost(entry.id, user.id, { status: "APPROVED" });

    const closed = await patch(stale.id, { bodySource: "too late" }, user.cookie);
    expectError(closed, 409);
    expect((await prisma.ugcPost.findFirstOrThrow({ where: { id: stale.id } })).bodySource).toBe(
      "written yesterday",
    );

    const moderated = await patch(approved.id, { bodySource: "nope" }, user.cookie);
    expect(
      closed.json().error.message,
      "a closed window and a moderated post are different refusals",
    ).not.toBe(moderated.json().error.message);
  });

  it("S6 409 — an edit window of zero means never, not always", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry(CONFIG({ editWindowMinutes: 0 }));
    const post = await seedPost(entry.id, user.id, { bodySource: "fresh" });

    expectError(await patch(post.id, { bodySource: "changed" }, user.cookie), 409);
    expect((await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } })).bodySource).toBe(
      "fresh",
    );
  });

  it("S7 404 🔴 — another account's post is not found, not forbidden, and is untouched (AC4)", async () => {
    const author = await asUser(app);
    const stranger = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, author.id, { bodySource: "theirs", status: "PENDING" });

    const res = await patch(post.id, { bodySource: "mine now" }, stranger.cookie);
    expectError(res, 404);
    expect(res.statusCode, "403 would confirm the id exists").not.toBe(403);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.bodySource).toBe("theirs");
    expect(row.status).toBe("PENDING");
    expect(row.editedAt).toBeNull();
  });

  it("S8 400/422 — an empty body is caught by the schema, a blank one by the service", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);

    expectValidationError(await patch(post.id, { bodySource: "" }, user.cookie), "bodySource");
    expectError(await patch(post.id, { bodySource: "   " }, user.cookie), 422, "VALIDATION_FAILED");
  });

  it("S9 401 — no credentials, then a garbage token", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);
    expectError(await patch(post.id, { bodySource: "hi" }), 401);
    expectError(await patch(post.id, { bodySource: "hi" }, "access_token=not-a-jwt"), 401);
  });

  it("S10 404 — an id that belongs to nothing", async () => {
    const user = await asUser(app);
    expectError(await patch(`missing-${unique()}`, { bodySource: "hi" }, user.cookie), 404);
  });

  it("S11 200 🔴 — a masked SPAM post takes the edit the pending post it claims to be would (#901)", async () => {
    // `maskStatusForAuthor` shows SPAM as PENDING here (manual moderation) so a
    // spammer learns nothing. `editOwnPost` used to read the STORED status, so
    // the same post that reported itself pending refused the edit — post, try
    // to edit, learn whether you were caught. #901 made the refusal read the
    // mask; this was written skipped against that defect and was still skipped
    // after the fix landed, which is how a closed oracle stays unguarded.
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const spam = await seedPost(entry.id, user.id, { bodySource: "caught", status: "SPAM" });

    expect((await list(user.cookie)).json().items[0].status).toBe("PENDING");
    const res = await patch(spam.id, { bodySource: "edited" }, user.cookie);
    expect(res.statusCode, "a masked post must behave like the pending post it claims to be").toBe(
      200,
    );
  });

  it("S12 200 🔴 — the edited post comes back without what the row records about the request", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id, {
      ip: "203.0.113.6",
      userAgent: "CurlBot/9",
      moderationNote: "a note for moderators",
    });

    const res = await patch(post.id, { bodySource: "edited" }, user.cookie);
    expect(res.statusCode, res.body).toBe(200);
    for (const secret of ["203.0.113.6", "CurlBot/9", "a note for moderators"]) {
      expect(res.body, `${secret} reached the edit response`).not.toContain(secret);
    }
    expectNoPii(res.json());
  });
});

describe("DELETE /me/ugc/{id} — soft, one-way, and allowed at any status", () => {
  it("S1 204 — the caller withdraws their own pending post", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);

    const res = await remove(post.id, user.cookie);
    expect(res.statusCode, res.body).toBe(204);
    expect(res.body).toBe("");
  });

  it("S2 204 🔴 — the row survives with its body and its moderation state", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id, { bodySource: "evidence", status: "APPROVED" });

    await remove(post.id, user.cookie);
    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.deletedAt, "a delete is soft — the row is still evidence").not.toBeNull();
    expect(row.bodySource).toBe("evidence");
    expect(row.status).toBe("APPROVED");
  });

  it("S3 204 — a DIFFERENT input: an approved post leaves the public listing at once", async () => {
    const user = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry(CONFIG({ moderation: "auto" }));
    const post = await seedPost(entry.id, user.id, { bodySource: "published", status: "APPROVED" });

    const read = () =>
      app
        .inject({ method: "GET", url: `/content/${typeKey}/${slug}/comments` })
        .then((r) => r.json());
    expect((await read()).items).toHaveLength(1);

    expect((await remove(post.id, user.cookie)).statusCode).toBe(204);
    expect((await read()).items, "the withdrawal reaches the public surface").toHaveLength(0);
  });

  it("S4 404 — deleting twice is not two 204s: the author cannot see it either", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);

    expect((await remove(post.id, user.cookie)).statusCode).toBe(204);
    expectError(await remove(post.id, user.cookie), 404);
  });

  it("S5 404 🔴 — another account's post is not found, and is not deleted (AC4)", async () => {
    const author = await asUser(app);
    const stranger = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, author.id, { status: "APPROVED" });

    expectError(await remove(post.id, stranger.cookie), 404);
    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: post.id } });
    expect(row.deletedAt, "somebody else's withdrawal must not have happened").toBeNull();
    expect(row.status).toBe("APPROVED");
  });

  it("S6 401 — no credentials, then a garbage token", async () => {
    const user = await asUser(app);
    const { entry } = await ugcEntry();
    const post = await seedPost(entry.id, user.id);
    expectError(await remove(post.id), 401);
    expectError(await remove(post.id, "access_token=not-a-jwt"), 401);
  });

  it("S7 404 — an id that belongs to nothing", async () => {
    const user = await asUser(app);
    expectError(await remove(`missing-${unique()}`, user.cookie), 404);
  });

  it("S8 204 🔴 — deleting a root does not delete the reply that answered it", async () => {
    const author = await asUser(app);
    const replier = await asUser(app);
    const { typeKey, slug, entry } = await ugcEntry(CONFIG({ moderation: "auto", maxDepth: 3 }));
    const root = await seedPost(entry.id, author.id, {
      bodySource: "the question",
      status: "APPROVED",
    });
    const reply = await seedPost(entry.id, replier.id, {
      bodySource: "the answer",
      status: "APPROVED",
      parentId: root.id,
      rootId: root.id,
    });

    await remove(root.id, author.cookie);

    const row = await prisma.ugcPost.findFirstOrThrow({ where: { id: reply.id } });
    expect(row.deletedAt, "the reply belongs to its own author").toBeNull();
    const listed = await app.inject({ method: "GET", url: `/content/${typeKey}/${slug}/comments` });
    expect(listed.json().items, "the thread head is gone, so the thread is").toHaveLength(0);
    expect(listed.body).not.toContain("the question");
  });
});
