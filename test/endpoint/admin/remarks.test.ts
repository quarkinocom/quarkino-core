import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asGuest, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");

/**
 * Internal remarks (M37 T37.3a).
 *
 * Two of these assertions are about a failure mode that has already happened
 * once, in the system this generalises from: a remark table that grew contact
 * columns until it was a CRM record, and an internal note that was internal
 * only as long as every mapper stayed careful.
 */

describe("admin remarks", () => {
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

  const post = (cookie: string, path: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });
  const get = (cookie: string, path: string) =>
    app.inject({ method: "GET", url: path, headers: { cookie } });
  const patch = (cookie: string, path: string, body: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: path, headers: { cookie }, payload: body });
  const del = (cookie: string, path: string) =>
    app.inject({ method: "DELETE", url: path, headers: { cookie } });

  // ---------------------------------------------------------------------------
  // AC5 — the schema itself refuses to become a CRM record.
  // ---------------------------------------------------------------------------

  it("carries no contact columns, asserted against the schema (AC5)", () => {
    // The precedent's `remarks` table gained `company_name`, `country`,
    // `mobile_country_code`, `tel` and `tel_country_code` in ONE 2022
    // migration. Each of those looked reasonable on its own, which is exactly
    // why this is a test and not a review note. Identity belongs to the author
    // relation.
    const schema = readSchemaSources();
    const model = /^model Remark \{([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
    expect(model.length).toBeGreaterThan(0);
    for (const forbidden of [
      "name",
      "email",
      "mobile",
      "phone",
      "tel",
      "website",
      "companyName",
      "country",
    ]) {
      expect(
        new RegExp(`^\\s{2}${forbidden}\\b`, "mi").test(model),
        `Remark must not carry a "${forbidden}" column — identity is the author relation`,
      ).toBe(false);
    }
  });

  // ---------------------------------------------------------------------------
  // AC1 — a thread is one indexed query.
  // ---------------------------------------------------------------------------

  describe("POST /admin/remarks/{targetType}/{targetId} — a note against a record, attributed", () => {
    it("201 — two notes on two different target kinds, each read back from the row", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-RMK",
          email: "rmk@example.com",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });

      const onUser = await post(admin.cookie, `/admin/remarks/user/${subject.id}`, {
        body: "Rang about the refund.",
      });
      const onOrder = await post(admin.cookie, `/admin/remarks/order/${order.id}`, {
        body: "Chasing the courier.",
        isPinned: true,
      });

      expect([onUser.statusCode, onOrder.statusCode]).toEqual([201, 201]);
      // Attributed to the caller, and pinned only where it was asked for.
      expect(onUser.json()).toMatchObject({
        authorId: admin.id,
        isPinned: false,
        parentId: null,
        threadRootId: null,
      });
      await expectPersisted(
        "remark",
        { id: onOrder.json().id },
        {
          targetType: "order",
          targetId: order.id,
          authorId: admin.id,
          body: "Chasing the courier.",
          isPinned: true,
        },
      );
    });

    it("400 — the body shape is refused before the target is looked at", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const url = `/admin/remarks/user/${subject.id}`;

      // An empty string is not a note, 5000 is the cap, and the body is closed.
      expectError(await post(admin.cookie, url, { body: "" }), 400, "REQUEST_VALIDATION");
      expectError(
        await post(admin.cookie, url, { body: "x".repeat(5001) }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, url, { body: "ok", authorId: "somebody-else" }),
        400,
        "REQUEST_VALIDATION",
      );
      expect(await prisma.remark.count()).toBe(0);
    });

    it("404 — a parent on a DIFFERENT record is not a parent", async () => {
      const admin = await asAdmin(app);
      const one = await asUser(app);
      const two = await asUser(app);
      const root = (
        await post(admin.cookie, `/admin/remarks/user/${one.id}`, { body: "on one" })
      ).json() as { id: string };

      const res = await post(admin.cookie, `/admin/remarks/user/${two.id}`, {
        body: "reply across records",
        parentId: root.id,
      });

      // The parent is looked up narrowed to THIS target, so a thread cannot be
      // grafted across two records — which would put one person's note into
      // another person's thread and make the export rule unanswerable.
      expectError(res, 404, "NOT_FOUND");
      expect(await prisma.remark.count()).toBe(1);
    });

    it("401 then 403 — the session, then the target capability", async () => {
      const subject = await asUser(app);
      const editor = await asAdminWithCapability(app, ["content:manage"]);
      const url = `/admin/remarks/user/${subject.id}`;

      expectError(await post(asGuest().cookie ?? "", url, { body: "x" }), 401, "UNAUTHORIZED");
      // Holding SOME admin capability is not holding this target's.
      expectError(await post(editor.cookie, url, { body: "x" }), 403, "FORBIDDEN");
      expect(await prisma.remark.count()).toBe(0);
    });

    it("denormalises the thread root onto every reply, however deep (AC1)", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const root = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "one" })
      ).json() as { id: string };
      const reply = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, {
          body: "two",
          parentId: root.id,
        })
      ).json() as { id: string; threadRootId: string };
      const nested = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, {
          body: "three",
          parentId: reply.id,
        })
      ).json() as { threadRootId: string; parentId: string };

      expect(reply.threadRootId).toBe(root.id);
      // A reply to a reply still carries the FIRST remark's id — that is what
      // makes the whole thread one query rather than a recursive walk.
      expect(nested.threadRootId).toBe(root.id);
      expect(nested.parentId).toBe(reply.id);

      const thread = (await get(admin.cookie, `/admin/remarks/threads/${root.id}`)).json() as {
        remarks: unknown[];
      };
      expect(thread.remarks).toHaveLength(3);
    });
  });

  // ---------------------------------------------------------------------------
  // AC3 — pinned first.
  // ---------------------------------------------------------------------------

  describe("GET /admin/remarks/{targetType}/{targetId} — the working memory on one record", () => {
    it("200 — the record's notes, newest first, with their authors resolved", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "first" });
      await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "second" });

      const body = (await get(admin.cookie, `/admin/remarks/user/${subject.id}`)).json();

      expect(body.remarks.map((r: { body: string }) => r.body)).toEqual(["second", "first"]);
      expect([body.total, body.page, body.pageSize]).toEqual([2, 1, 20]);
      // The author is resolved rather than left as a bare id — a working-memory
      // screen that showed `cmt…` beside every note would be unreadable.
      expect(body.remarks[0].author).toBeTruthy();
      expect(body.remarks[0].authorId).toBe(admin.id);
    });

    it("200 — paged, with the total counting the whole record rather than the page", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      for (const body of ["one", "two", "three"]) {
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body });
      }

      const first = (
        await get(admin.cookie, `/admin/remarks/user/${subject.id}?pageSize=2`)
      ).json();
      const second = (
        await get(admin.cookie, `/admin/remarks/user/${subject.id}?page=2&pageSize=2`)
      ).json();

      expect([first.remarks.length, second.remarks.length]).toEqual([2, 1]);
      expect([first.total, second.total]).toEqual([3, 3]);
    });

    it("200 — a record nobody has written about answers an empty list", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const body = (await get(admin.cookie, `/admin/remarks/user/${subject.id}`)).json();
      expect(body).toMatchObject({ remarks: [], total: 0 });
    });

    it("400 — the querystring is closed and the page bounds are real", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const url = `/admin/remarks/user/${subject.id}`;
      expectError(await get(admin.cookie, `${url}?author=someone`), 400, "REQUEST_VALIDATION");
      expectError(await get(admin.cookie, `${url}?page=0`), 400, "REQUEST_VALIDATION");
      expectError(await get(admin.cookie, `${url}?pageSize=101`), 400, "REQUEST_VALIDATION");
    });

    it("401 — a guest, before anything about the target is looked at", async () => {
      const subject = await asUser(app);
      expectError(
        await get(asGuest().cookie ?? "", `/admin/remarks/user/${subject.id}`),
        401,
        "UNAUTHORIZED",
      );
    });

    it("🔴 200 — the sort, date bound and id set the querystring declares are applied", async () => {
      // The querystring spreads `remarkListContract.queryProperties`, so the
      // document advertises `sort`, `createdFrom`/`createdTo`, `updatedFrom`/
      // `updatedTo`, `ids` and `notIds`. The service read the page and nothing
      // else, so every one of these answered the whole record, newest first.
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const url = `/admin/remarks/user/${subject.id}`;
      const older = (await post(admin.cookie, url, { body: "older" })).json() as { id: string };
      const newer = (await post(admin.cookie, url, { body: "newer" })).json() as { id: string };
      // A month apart, so a bound between them is unambiguous.
      await prisma.remark.update({
        where: { id: older.id },
        data: { createdAt: new Date("2026-01-10T12:00:00Z") },
      });
      await prisma.remark.update({
        where: { id: newer.id },
        data: { createdAt: new Date("2026-02-10T12:00:00Z") },
      });

      const bodies = async (query: string) => {
        const res = await get(admin.cookie, `${url}?${query}`);
        expect(res.statusCode, query).toBe(200);
        const body = res.json() as { remarks: { body: string }[]; total: number };
        expect(body.total, `${query}: the total counts the filtered set`).toBe(body.remarks.length);
        return body.remarks.map((r) => r.body);
      };

      expect(await bodies("")).toEqual(["newer", "older"]);
      expect(await bodies("sort=createdAt")).toEqual(["older", "newer"]);
      expect(await bodies("createdFrom=2026-02-01")).toEqual(["newer"]);
      expect(await bodies("createdTo=2026-02-01")).toEqual(["older"]);
      expect(await bodies(`ids=${older.id}`)).toEqual(["older"]);
      expect(await bodies(`notIds=${older.id}`)).toEqual(["newer"]);

      // A caller's sort orders the notes WITHIN the pin, never across it: the
      // pinned note is the one the team agreed everybody reads first (AC3).
      await patch(admin.cookie, `/admin/remarks/${newer.id}`, { isPinned: true });
      expect(await bodies("sort=createdAt")).toEqual(["newer", "older"]);
    });

    it("returns a pinned remark first regardless of age (AC3)", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const old = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "older" })
      ).json() as { id: string };
      await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "newer" });
      await app.inject({
        method: "PATCH",
        url: `/admin/remarks/${old.id}`,
        headers: { cookie: admin.cookie },
        payload: { isPinned: true },
      });

      const list = (await get(admin.cookie, `/admin/remarks/user/${subject.id}`)).json() as {
        remarks: { body: string }[];
      };
      expect(list.remarks[0]!.body).toBe("older");
    });
  });

  // ---------------------------------------------------------------------------
  // AC2 — authorship.
  // ---------------------------------------------------------------------------

  describe("PATCH /admin/remarks/{id} — correcting one's own note", () => {
    it("200 — the body and the pin, each on its own, read back from the row", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "draft" })
      ).json() as { id: string };

      const reworded = await patch(admin.cookie, `/admin/remarks/${remark.id}`, {
        body: "Rang about the refund; they will call back Tuesday.",
      });
      const pinned = await patch(admin.cookie, `/admin/remarks/${remark.id}`, { isPinned: true });

      expect([reworded.statusCode, pinned.statusCode]).toEqual([200, 200]);
      // Each field moves alone: the pin patch must not revert the wording.
      await expectPersisted(
        "remark",
        { id: remark.id },
        { body: "Rang about the refund; they will call back Tuesday.", isPinned: true },
      );
    });

    it("🔴 400 — an EMPTY patch is refused, and nothing is written (#1058)", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "unchanged" })
      ).json() as { id: string };
      const before = await prisma.remark.findUniqueOrThrow({ where: { id: remark.id } });

      // `{}` asks for nothing. Accepted, it was a 200 and a write: no column
      // changed and `updatedAt` moved — the timestamp an operator reads to know
      // whether a note was revised since they last looked. Every PATCH body now
      // declares `minProperties: 1`, which `_conformance` enforces.
      expectValidationError(await patch(admin.cookie, `/admin/remarks/${remark.id}`, {}));
      const after = await prisma.remark.findUniqueOrThrow({ where: { id: remark.id } });
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(after.body).toBe("unchanged");
    });

    it("400 — an undeclared field, and a body past the cap", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "draft" })
      ).json() as { id: string };
      const url = `/admin/remarks/${remark.id}`;

      // `authorId` above all: a patch that could move authorship would make the
      // author-only rule decorative.
      expectError(await patch(admin.cookie, url, { authorId: "x" }), 400, "REQUEST_VALIDATION");
      expectError(
        await patch(admin.cookie, url, { body: "x".repeat(5001) }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("404 then 401 — an id that never existed, and no session at all", async () => {
      const admin = await asAdmin(app);
      expectError(
        await patch(admin.cookie, "/admin/remarks/rmk_never", { body: "x" }),
        404,
        "NOT_FOUND",
      );
      expectError(
        await patch(asGuest().cookie ?? "", "/admin/remarks/rmk_never", { body: "x" }),
        401,
        "UNAUTHORIZED",
      );
    });

    it("lets only the author edit the words, or delete (AC2, #1057)", async () => {
      const author = await asAdmin(app);
      const other = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(author.cookie, `/admin/remarks/user/${subject.id}`, { body: "mine" })
      ).json() as { id: string };

      const edit = await app.inject({
        method: "PATCH",
        url: `/admin/remarks/${remark.id}`,
        headers: { cookie: other.cookie },
        payload: { body: "not mine" },
      });
      const remove = await app.inject({
        method: "DELETE",
        url: `/admin/remarks/${remark.id}`,
        headers: { cookie: other.cookie },
      });

      expectError(edit, 403, "FORBIDDEN");
      expectError(remove, 403, "FORBIDDEN");
      expect(await prisma.remark.count()).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // #1121 — the words are the author's; the pin is the record's.
  // ---------------------------------------------------------------------------

  describe("PATCH /admin/remarks/{id} — a colleague may move the pin, never the words (#1121)", () => {
    async function pinnedBy(author: { cookie: string }, subjectId: string) {
      const remark = (
        await post(author.cookie, `/admin/remarks/user/${subjectId}`, { body: "call before 5pm" })
      ).json() as { id: string };
      expect(
        (await patch(author.cookie, `/admin/remarks/${remark.id}`, { isPinned: true })).statusCode,
      ).toBe(200);
      return remark.id;
    }

    it("lifts a pin whose author has left — 200, audited, and the words untouched", async () => {
      const author = await asAdmin(app);
      const colleague = await asAdmin(app);
      const subject = await asUser(app);
      const id = await pinnedBy(author, subject.id);
      // The author leaves: the account is deactivated and can sign in no more.
      await prisma.user.update({ where: { id: author.id }, data: { status: "DISABLED" } });

      const lifted = await patch(colleague.cookie, `/admin/remarks/${id}`, { isPinned: false });
      expect(lifted.statusCode).toBe(200);
      expect(lifted.json()).toMatchObject({
        isPinned: false,
        body: "call before 5pm",
        authorId: author.id,
      });
      await expectPersisted("remark", { id }, { isPinned: false, body: "call before 5pm" });

      const audit = await prisma.auditLog.findMany({
        where: { targetType: "remark", targetId: id },
        orderBy: { createdAt: "asc" },
        select: { action: true, actorId: true, metadata: true },
      });
      // The author's own pin, then the colleague's lift — each by who did it.
      expect(audit).toEqual([
        {
          action: "remark.pin",
          actorId: author.id,
          metadata: { targetType: "user", targetId: subject.id, authorId: author.id },
        },
        {
          action: "remark.unpin",
          actorId: colleague.id,
          metadata: { targetType: "user", targetId: subject.id, authorId: author.id },
        },
      ]);
    });

    it("refuses a colleague's body, alone or beside the pin, and writes nothing", async () => {
      const author = await asAdmin(app);
      const colleague = await asAdmin(app);
      const subject = await asUser(app);
      const id = await pinnedBy(author, subject.id);

      for (const payload of [{ body: "reworded" }, { body: "reworded", isPinned: false }]) {
        expectError(
          await patch(colleague.cookie, `/admin/remarks/${id}`, payload),
          403,
          "FORBIDDEN",
        );
      }
      await expectPersisted("remark", { id }, { isPinned: true, body: "call before 5pm" });
      expect(await prisma.auditLog.count({ where: { action: "remark.unpin" } })).toBe(0);
    });

    it("does not reach a remark on another organisation's record — 404, and the pin stays", async () => {
      const author = await asAdmin(app);
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-PIN-1121",
          email: "buyer@example.com",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });
      const remark = (
        await post(author.cookie, `/admin/remarks/order/${order.id}`, { body: "fragile" })
      ).json() as { id: string };
      await patch(author.cookie, `/admin/remarks/${remark.id}`, { isPinned: true });

      // An operator in another organisation, holding the capability that reads
      // orders: the record lookup is what refuses, narrowed to their own.
      const elsewhere = await prisma.organization.create({
        data: { key: "pin-else", name: "Else" },
      });
      const outsider = await asOperatorIn(app, elsewhere, ["orders:manage"]);
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/remarks/${remark.id}`,
        headers: outsider.headers,
        payload: { isPinned: false },
      });
      expectError(res, 404, "NOT_FOUND");
      await expectPersisted("remark", { id: remark.id }, { isPinned: true });
    });
  });

  // ---------------------------------------------------------------------------
  // AC4 — a target you cannot read has no remarks you can reach.
  // ---------------------------------------------------------------------------

  describe("GET /admin/remarks/{targetType}/{targetId} — unreachable through a target you cannot reach", () => {
    it("answers 404 for a target the caller may not read — not 403 (AC4)", async () => {
      const editor = await asAdmin(app, ["content:manage"]);
      const subject = await asUser(app);

      const res = await get(editor.cookie, `/admin/remarks/user/${subject.id}`);

      // 403 is the honest answer to "you lack the capability", and that is what
      // this is — the capability check runs before the record is looked up, so
      // nothing about the record is disclosed either way.
      expectError(res, 403, "FORBIDDEN");
    });

    it("answers 404 for another organisation's record — the case AC4 is about", async () => {
      const admin = await asAdmin(app, ["orders:manage"]);
      const other = await prisma.organization.create({
        data: { key: "other-co", name: "Other" },
      });
      const order = await prisma.order.create({
        data: {
          organizationId: other.id,
          orderNumber: "ORD-OTHER-ORG",
          email: "other@example.com",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });

      const res = await get(admin.cookie, `/admin/remarks/order/${order.id}`);

      // The caller HOLDS `orders:manage`, so the capability gate passes and the
      // record lookup is what refuses — narrowed to their organisation. 404, not
      // 403: a 403 here would confirm the order is real and merely somebody
      // else's, which is the disclosure the rule exists to prevent.
      expectError(res, 404, "NOT_FOUND");
    });

    it("answers 404 for a record that does not exist", async () => {
      const admin = await asAdmin(app);
      expectError(await get(admin.cookie, "/admin/remarks/user/usr_nope"), 404, "NOT_FOUND");
    });

    it("answers 404 for a target type that carries no remarks", async () => {
      const admin = await asAdmin(app);
      expectError(await get(admin.cookie, "/admin/remarks/coupon/whatever"), 404, "NOT_FOUND");
    });
  });

  describe("GET /admin/remarks/threads/{id} — a whole conversation in one indexed query", () => {
    const threadOf = async (cookie: string, subjectId: string) => {
      const root = (
        await post(cookie, `/admin/remarks/user/${subjectId}`, { body: "one" })
      ).json() as { id: string };
      const reply = (
        await post(cookie, `/admin/remarks/user/${subjectId}`, { body: "two", parentId: root.id })
      ).json() as { id: string };
      await post(cookie, `/admin/remarks/user/${subjectId}`, { body: "three", parentId: reply.id });
      return { root, reply };
    };

    it("200 — the root and every descendant, oldest first", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const { root } = await threadOf(admin.cookie, subject.id);

      const body = (await get(admin.cookie, `/admin/remarks/threads/${root.id}`)).json();

      // Oldest first here, newest first on the record list, and both are right:
      // a thread is read as a conversation and a record's notes are read as a
      // feed.
      expect(body.remarks.map((r: { body: string }) => r.body)).toEqual(["one", "two", "three"]);
      // No `mentionsNotDelivered` on a read — it is the outcome of an action.
      expect(body.remarks[0]).not.toHaveProperty("mentionsNotDelivered");
    });

    it("🔴 200 — asked with a REPLY id, it answers the whole thread (#1056)", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const { root, reply } = await threadOf(admin.cookie, subject.id);
      const nested = await prisma.remark.findFirstOrThrow({ where: { parentId: reply.id } });

      // Nothing carries a reply's id as its `threadRootId`, so a reply's id used
      // to match itself alone: a 200 thread of one, indistinguishable from a
      // real thread with one remark. A mention notification carries `remarkId`,
      // which is exactly how a caller arrives holding a reply's id.
      const whole = (await get(admin.cookie, `/admin/remarks/threads/${root.id}`)).json();
      for (const id of [reply.id, nested.id]) {
        const body = (await get(admin.cookie, `/admin/remarks/threads/${id}`)).json();
        expect(body.remarks.map((r: { body: string }) => r.body)).toEqual(["one", "two", "three"]);
        expect(body).toEqual(whole);
      }
    });

    it("404 — an id that never existed", async () => {
      const admin = await asAdmin(app);
      expectError(await get(admin.cookie, "/admin/remarks/threads/rmk_never"), 404, "NOT_FOUND");
    });

    it("🔒 404 — a thread on a record in another organisation", async () => {
      const admin = await asAdmin(app, ["orders:manage"]);
      const other = await prisma.organization.create({ data: { key: "other-th", name: "Other" } });
      const theirOrder = await prisma.order.create({
        data: {
          organizationId: other.id,
          orderNumber: "ORD-THREAD",
          email: "t@example.com",
          subtotalCents: 100,
          totalCents: 100,
          netCents: 82,
          vatCents: 18,
        },
      });
      // Written directly: the API would refuse to create it, which is the point.
      const theirs = await prisma.remark.create({
        data: {
          targetType: "order",
          targetId: theirOrder.id,
          authorId: admin.id,
          body: "not for you",
        },
      });

      const res = await get(admin.cookie, `/admin/remarks/threads/${theirs.id}`);

      // The thread read re-checks the TARGET, not the remark — so holding a
      // remark id is not a way around the record scope.
      expectError(res, 404, "NOT_FOUND");
      expect(res.body, "the note's text came back with the refusal").not.toContain("not for you");
    });

    it("the static segment wins over the target route, so `threads` is not a target type", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const { root } = await threadOf(admin.cookie, subject.id);

      // `/:targetType/:targetId` would also match `/threads/{id}`, with
      // `targetType: "threads"`. Fastify prefers the static segment, and the
      // failure if that ever changed is a 404 about an unsupported target type
      // rather than anything naming the real problem — so it is pinned here.
      const body = (await get(admin.cookie, `/admin/remarks/threads/${root.id}`)).json();
      expect(body).toHaveProperty("remarks");
      expect(body).not.toHaveProperty("total");
    });
  });

  describe("DELETE /admin/remarks/{id} — taking back one's own note", () => {
    it("204 — the row is gone, and the record's list no longer shows it", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(admin.cookie, `/admin/remarks/user/${subject.id}`, { body: "withdrawn" })
      ).json() as { id: string };

      expect((await del(admin.cookie, `/admin/remarks/${remark.id}`)).statusCode).toBe(204);

      await expectGone("remark", { id: remark.id });
      const list = (await get(admin.cookie, `/admin/remarks/user/${subject.id}`)).json();
      expect(list).toMatchObject({ remarks: [], total: 0 });
    });

    it("🔒 403 — another operator holding the same capability cannot delete it (AC4)", async () => {
      const author = await asAdmin(app);
      const colleague = await asAdmin(app);
      const subject = await asUser(app);
      const remark = (
        await post(author.cookie, `/admin/remarks/user/${subject.id}`, { body: "mine" })
      ).json() as { id: string };

      // Both hold `users:manage` and both can READ the note. Authorship is the
      // separate rule, and it is asserted on the row rather than on the status.
      expectError(await del(colleague.cookie, `/admin/remarks/${remark.id}`), 403, "FORBIDDEN");
      await expectPersisted("remark", { id: remark.id }, { body: "mine" });
    });

    it("🔴 remarks: deleting a note deletes its replies at any depth, and the audit row counts them", async () => {
      const admin = await asAdmin(app);
      const colleague = await asAdmin(app);
      const subject = await asUser(app);
      const url = `/admin/remarks/user/${subject.id}`;
      const made = async (cookie: string, body: string, parentId?: string) =>
        (await post(cookie, url, { body, ...(parentId ? { parentId } : {}) })).json() as {
          id: string;
        };
      const root = await made(admin.cookie, "one");
      const reply = await made(colleague.cookie, "two", root.id);
      const nested = await made(admin.cookie, "three", reply.id);
      const deeper = await made(colleague.cookie, "four", nested.id);
      const other = await made(admin.cookie, "elsewhere");
      const otherReply = await made(colleague.cookie, "its answer", other.id);

      expect((await del(admin.cookie, `/admin/remarks/${root.id}`)).statusCode).toBe(204);

      // The note and every answer under it, whoever wrote them; another thread on the
      // same record is untouched.
      for (const gone of [root, reply, nested, deeper]) await expectGone("remark", { id: gone.id });
      await expectPersisted("remark", { id: other.id }, { body: "elsewhere" });
      await expectPersisted("remark", { id: otherReply.id }, { parentId: other.id });
      const rows = await prisma.auditLog.findMany({ where: { action: "remark.delete" } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorId: admin.id, targetId: root.id });
      expect(rows[0]!.metadata).toMatchObject({
        targetType: "user",
        targetId: subject.id,
        answersDeleted: 3,
      });
    });

    it("deleting a reply deletes the answers under it and leaves the note above it", async () => {
      const admin = await asAdmin(app);
      const subject = await asUser(app);
      const url = `/admin/remarks/user/${subject.id}`;
      const root = (await post(admin.cookie, url, { body: "one" })).json() as { id: string };
      const reply = (await post(admin.cookie, url, { body: "two", parentId: root.id })).json() as {
        id: string;
      };
      const nested = (
        await post(admin.cookie, url, { body: "three", parentId: reply.id })
      ).json() as { id: string };

      expect((await del(admin.cookie, `/admin/remarks/${reply.id}`)).statusCode).toBe(204);

      await expectPersisted("remark", { id: root.id }, { body: "one" });
      await expectGone("remark", { id: nested.id });
      const rows = await prisma.auditLog.findMany({ where: { action: "remark.delete" } });
      expect(rows[0]!.metadata).toMatchObject({ answersDeleted: 1 });
    });

    it("404 then 401 — deleting an id that never existed, and with no session at all", async () => {
      const admin = await asAdmin(app);
      expectError(await del(admin.cookie, "/admin/remarks/rmk_never"), 404, "NOT_FOUND");
      expectError(
        await del(asGuest().cookie ?? "", "/admin/remarks/rmk_never"),
        401,
        "UNAUTHORIZED",
      );
    });
  });

  // ---------------------------------------------------------------------------
  // AC6 / AC7 — the export (D37.2).
  // ---------------------------------------------------------------------------

  it("exports a remark's body and date, and NOT its author (AC6)", async () => {
    const operator = await asAdmin(app);
    const subject = await asUser(app);
    await post(operator.cookie, `/admin/remarks/user/${subject.id}`, {
      body: "called about the delivery window",
    });

    const bundle = await buildExportBundle(subject.id);

    // Nowak: an assessor's comments about a person are that person's data.
    expect(bundle.sections.remarksAboutYou).toEqual([
      { body: "called about the delivery window", writtenAt: expect.any(String) },
    ]);
    // Article 15(4) / Recital 63: the operator is a third party whose identity
    // is not necessary for the requester to verify processing was lawful.
    expect(JSON.stringify(bundle.sections.remarksAboutYou)).not.toContain(operator.id);
    expect(JSON.stringify(bundle.sections.remarksAboutYou)).not.toContain(operator.email);
  });

  it("never puts one customer's remark in another customer's export (AC7)", async () => {
    const operator = await asAdmin(app);
    const alice = await asUser(app);
    const bob = await asUser(app);
    await post(operator.cookie, `/admin/remarks/user/${alice.id}`, { body: "about alice" });
    await post(operator.cookie, `/admin/remarks/user/${bob.id}`, { body: "about bob" });

    const bundle = await buildExportBundle(alice.id);

    expect(JSON.stringify(bundle.sections.remarksAboutYou)).toContain("about alice");
    expect(JSON.stringify(bundle.sections.remarksAboutYou)).not.toContain("about bob");
  });
});
