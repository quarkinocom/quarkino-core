import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

/**
 * Administering a curated collection (M52 T52.3, #714) — T30.180.
 *
 * ## The assertion that looks redundant and is not
 *
 * Every verb is asserted BOTH ways: refused for an operator without
 * `content:manage`, and reached by one with it. The positive half is the whole
 * point. A resource declared in the catalogue and expanded to by no capability
 * answers 403 to **everybody, including a super-admin** — and every
 * "an unauthorised actor is refused" test passes more easily than it should.
 * That is #691, it shipped, and the only thing that catches it is BUILDING an
 * operator who holds the capability and watching them through the gate.
 *
 * ## Not-found rather than forbidden, and why it needs two organisations
 *
 * A collection of another organisation must be absent, not refused: a 403 would
 * tell the caller the row exists, which for a collection means learning that a
 * competitor tenant has a rail called `black-friday` before it runs. The two
 * answers are only distinguishable with a real second organisation holding a
 * real collection, which is what the fixture below builds.
 */
describe("admin collections", () => {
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

  const uid = () => Math.random().toString(36).slice(2, 10);
  const BASE = "/admin/collections";

  const get = (cookie: string, path = "/") =>
    app.inject({ method: "GET", url: `${BASE}${path}`, headers: { cookie } });
  const post = (cookie: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `${BASE}/`, headers: { cookie }, payload: body });
  const patch = (cookie: string, id: string, body: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `${BASE}/${id}`, headers: { cookie }, payload: body });
  const destroy = (cookie: string, id: string) =>
    app.inject({ method: "DELETE", url: `${BASE}/${id}`, headers: { cookie } });

  const messageOf = (res: { json: () => unknown }) =>
    (res.json() as { error?: { message?: string } }).error?.message ?? "";

  describe("AC1/AC3 — the capability is declared AND reachable", () => {
    it("lets an operator holding content:manage through every verb", async () => {
      // Minted from the capability rather than from a system role, so what this
      // proves is that `content:manage` really reaches `collections.*` — not
      // that a super-admin can do everything.
      const actor = await asAdminWithCapability(app, ["content:manage"]);

      const created = await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" });
      expect(created.statusCode).toBe(201);
      const id = created.json().collection.id as string;

      expect((await get(actor.cookie)).statusCode).toBe(200);
      expect((await get(actor.cookie, `/${id}`)).statusCode).toBe(200);
      expect((await patch(actor.cookie, id, { title: "Renamed" })).statusCode).toBe(200);
      expect((await destroy(actor.cookie, id)).statusCode).toBe(204);
    });

    it("lets a super-admin through too", async () => {
      const actor = await asAdmin(app);
      const created = await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" });
      expect(created.statusCode).toBe(201);
    });
  });

  describe("AC2 — an operator without content:manage is refused on every verb", () => {
    it("refuses list, read, create, rename and delete", async () => {
      const owner = await asAdmin(app);
      const id = (await post(owner.cookie, { key: `rail-${uid()}`, title: "Rail" })).json()
        .collection.id as string;

      const stranger = await asAdminWithout(app, "content:manage");
      expect((await get(stranger.cookie)).statusCode).toBe(403);
      expect((await get(stranger.cookie, `/${id}`)).statusCode).toBe(403);
      expect((await post(stranger.cookie, { key: "x", title: "X" })).statusCode).toBe(403);
      expect((await patch(stranger.cookie, id, { title: "X" })).statusCode).toBe(403);
      expect((await destroy(stranger.cookie, id)).statusCode).toBe(403);
      // …and nothing happened.
      expect(await prisma.collection.count()).toBe(1);
    });

    it("refuses an anonymous caller with 401, not 403", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/` });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("AC4 — a duplicate key is a specific refusal, not a 500", () => {
    it("409s the second create in one organisation and names the collision", async () => {
      const actor = await asAdmin(app);
      const key = `rail-${uid()}`;
      expect((await post(actor.cookie, { key, title: "First" })).statusCode).toBe(201);

      const again = await post(actor.cookie, { key, title: "Second" });
      expect(again.statusCode).toBe(409);
      expect(messageOf(again)).toBe("A collection with that key already exists.");
      expect(await prisma.collection.count({ where: { key } })).toBe(1);
    });

    it("AC6 — the same key in ANOTHER organisation is accepted", async () => {
      const actor = await asAdmin(app);
      const other = await prisma.organization.create({ data: { key: `o-${uid()}`, name: "O" } });
      await prisma.collection.create({
        data: { organizationId: other.id, key: "homepage-rail", title: "Theirs" },
      });
      const mine = await post(actor.cookie, { key: "homepage-rail", title: "Mine" });
      expect(mine.statusCode).toBe(201);
      expect(await prisma.collection.count({ where: { key: "homepage-rail" } })).toBe(2);
    });
  });

  describe("AC5 — the list is the baseline contract", () => {
    it("paginates, sorts and refuses an unknown query key", async () => {
      const actor = await asAdmin(app);
      for (const title of ["Charlie", "Alpha", "Bravo"]) {
        await post(actor.cookie, { key: `k-${title.toLowerCase()}`, title });
      }

      const sorted = await get(actor.cookie, "/?sort=title");
      expect(sorted.statusCode).toBe(200);
      expect(sorted.json().collections.map((c: { title: string }) => c.title)).toEqual([
        "Alpha",
        "Bravo",
        "Charlie",
      ]);
      expect(sorted.json()).toMatchObject({ total: 3, page: 1, pageSize: 20 });

      const page2 = await get(actor.cookie, "/?sort=title&page=2&pageSize=2");
      expect(page2.json().collections.map((c: { title: string }) => c.title)).toEqual(["Charlie"]);
      // The total is over the whole filtered set, not the page.
      expect(page2.json().total).toBe(3);

      // #530: an unknown key is a 400, never ignored.
      expect((await get(actor.cookie, "/?make_me_rich=1")).statusCode).toBe(400);
      expect((await get(actor.cookie, "/?sort=purpose")).statusCode).toBe(400);
    });

    it("carries a stable tiebreaker, so a page boundary cannot swap two rows", async () => {
      const actor = await asAdmin(app);
      // Three rows sharing the sorted column entirely: without a tiebreaker
      // Postgres may order them differently per query, and a row can appear on
      // both pages or on neither.
      for (let i = 0; i < 3; i += 1) {
        await post(actor.cookie, { key: `k-${uid()}`, title: "Same" });
      }
      const first = await get(actor.cookie, "/?sort=title&page=1&pageSize=2");
      const second = await get(actor.cookie, "/?sort=title&page=2&pageSize=2");
      const ids = [
        ...first.json().collections.map((c: { id: string }) => c.id),
        ...second.json().collections.map((c: { id: string }) => c.id),
      ];
      expect(new Set(ids).size).toBe(3);
    });
  });

  describe("AC6 — deleting takes the items and nothing else", () => {
    it("removes the collection and its items, leaving the members alone", async () => {
      const actor = await asAdmin(app);
      const id = (await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" })).json()
        .collection.id as string;
      const contentType = await prisma.contentType.create({
        data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
      });
      const entry = await prisma.entry.create({
        data: { contentTypeId: contentType.id, title: "E", slug: `e-${uid()}`, data: {} },
      });
      await prisma.collectionItem.create({
        data: { collectionId: id, position: 0, entryId: entry.id },
      });

      expect((await destroy(actor.cookie, id)).statusCode).toBe(204);
      expect(await prisma.collectionItem.count()).toBe(0);
      expect(await prisma.entry.findUnique({ where: { id: entry.id } })).not.toBeNull();
    });
  });

  describe("🔒 AC7 — another organisation's collection is NOT FOUND, not forbidden", () => {
    /** An admin whose acting organisation is `organizationId`, holding content:manage there. */
    async function memberOf(organizationId: string) {
      const actor = await asAdminWithCapability(app, []);
      const role = await prisma.role.create({
        data: {
          key: `r-${uid()}`,
          name: "R",
          level: 40,
          capabilities: { create: [{ capability: "content:manage" }] },
        },
      });
      await prisma.membership.create({
        data: { userId: actor.id, organizationId, status: "ACTIVE", roleId: role.id },
      });
      return actor;
    }

    it("answers a foreign collection exactly as it answers a made-up id", async () => {
      const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
      const orgB = await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } });
      const theirs = await prisma.collection.create({
        data: { organizationId: orgB.id, key: "black-friday", title: "Theirs" },
      });

      const actor = await memberOf(orgA.id);
      const headers = { cookie: actor.cookie, "x-organization": orgA.key };

      const foreign = await app.inject({
        method: "GET",
        url: `${BASE}/${theirs.id}`,
        headers,
      });
      const invented = await app.inject({
        method: "GET",
        url: `${BASE}/does-not-exist`,
        headers,
      });

      // Byte-identical, which is the property: a different status or a
      // different message is the disclosure the rule exists to prevent.
      expect(foreign.statusCode).toBe(404);
      expect(invented.statusCode).toBe(404);
      expect(messageOf(foreign)).toBe(messageOf(invented));

      // The writes answer the same way, so existence cannot be probed by verb.
      const renamed = await app.inject({
        method: "PATCH",
        url: `${BASE}/${theirs.id}`,
        headers,
        payload: { title: "Mine now" },
      });
      expect(renamed.statusCode).toBe(404);
      const deleted = await app.inject({
        method: "DELETE",
        url: `${BASE}/${theirs.id}`,
        headers,
      });
      expect(deleted.statusCode).toBe(404);

      // …and it is untouched.
      expect(await prisma.collection.findUniqueOrThrow({ where: { id: theirs.id } })).toMatchObject(
        { title: "Theirs" },
      );
    });

    it("keeps the LIST to the caller's own organisation, total included", async () => {
      const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
      const orgB = await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } });
      await prisma.collection.create({
        data: { organizationId: orgA.id, key: "mine", title: "Mine" },
      });
      await prisma.collection.create({
        data: { organizationId: orgB.id, key: "theirs", title: "Theirs" },
      });

      const actor = await memberOf(orgA.id);
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/`,
        headers: { cookie: actor.cookie, "x-organization": orgA.key },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().collections.map((c: { key: string }) => c.key)).toEqual(["mine"]);
      // The count is the leak with a number on it — #531, one level up.
      expect(res.json().total).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Per-endpoint scenarios (T30.180). The describes above are cross-cutting on
  // purpose — one claim asserted across five verbs — and these carry the
  // classes each endpoint owes on its own, named so `conventions.test.ts` can
  // read the endpoint out of the title (see #1036).
  // -------------------------------------------------------------------------

  describe("POST /admin/collections/ — creating a rail", () => {
    it("creates two DIFFERENT rails and reads both back from the row", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);

      const bare = await post(actor.cookie, { key: `plain-${uid()}`, title: "Plain" });
      const described = await post(actor.cookie, {
        key: `noted-${uid()}`,
        title: "Noted",
        purpose: "The rail the homepage renders above the fold",
      });

      expect(bare.statusCode).toBe(201);
      expect(described.statusCode).toBe(201);
      // The round-trip, from the row rather than from the response — including
      // the nullable column, which is where a silent drop hides.
      await expectPersisted(
        "collection",
        { id: bare.json().collection.id },
        { title: "Plain", purpose: null, organizationId: "org_root" },
      );
      await expectPersisted(
        "collection",
        { id: described.json().collection.id },
        { purpose: "The rail the homepage renders above the fold" },
      );
      // A new rail is empty and says so, rather than omitting the count.
      expect(bare.json().collection.itemCount).toBe(0);
    });

    it("names the offending field in details.fields", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);

      // `key` is a handle a surface renders by, so its pattern is part of the
      // contract rather than tidiness: `Homepage Rail` would be a key no URL
      // can carry.
      expectValidationError(await post(actor.cookie, { key: "Homepage Rail", title: "X" }), "key");
      expectValidationError(await post(actor.cookie, { key: `k-${uid()}` }), "title");
      expectValidationError(
        await post(actor.cookie, { key: `k-${uid()}`, title: "X", position: 1 }),
      );
      expect(await prisma.collection.count()).toBe(0);
    });

    it("🌍 refuses a duplicate key in the reader's language, still naming the key", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const key = `rail-${uid()}`;
      expect((await post(actor.cookie, { key, title: "First" })).statusCode).toBe(201);

      const again = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers: { cookie: actor.cookie, "accept-language": "fa" },
        payload: { key, title: "Second" },
      });
      expectError(again, 409, "CONFLICT");
      expect(again.headers["content-language"]).toBe("fa");
      expect(messageOf(again)).not.toBe("A collection with that key already exists.");
      expect(await prisma.collection.count()).toBe(1);
    });
  });

  describe("GET /admin/collections/ — the list", () => {
    it("answers the EMPTY set as a page, not as a 404", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const res = await get(actor.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ collections: [], total: 0, page: 1 });
    });

    it("🔒 carries no credential material and no member array", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" });
      const res = await get(actor.cookie);

      expectNoPii(res.json());
      // A rail may hold a thousand things, so the collection carries a COUNT
      // and never the members (#553 AC 11) — the failure #730 describes for
      // taxonomy trees, which is fine until the day it is not.
      const [first] = res.json().collections as Record<string, unknown>[];
      expect(Object.keys(first!)).not.toContain("items");
      expect(first!.itemCount).toBe(0);
    });
  });

  describe("PATCH /admin/collections/{id} — renaming", () => {
    it("writes the title and CLEARS the purpose, read back from the row", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = (
        await post(actor.cookie, { key: `rail-${uid()}`, title: "Before", purpose: "Old" })
      ).json().collection.id as string;

      expect((await patch(actor.cookie, id, { title: "After" })).statusCode).toBe(200);
      await expectPersisted("collection", { id }, { title: "After", purpose: "Old" });

      // `null` is a value here, not an absence: the schema types `purpose` as
      // `["string", "null"]` precisely so an editor can take a note back off.
      expect((await patch(actor.cookie, id, { purpose: null })).statusCode).toBe(200);
      await expectPersisted("collection", { id }, { title: "After", purpose: null });
    });

    it("names the offending field in details.fields", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = (await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" })).json()
        .collection.id as string;

      expectValidationError(await patch(actor.cookie, id, { title: "" }), "title");
      expectValidationError(await patch(actor.cookie, id, { key: "new-key" }), "key");
      await expectPersisted("collection", { id }, { title: "Rail" });
    });
  });

  describe("DELETE /admin/collections/{id} — and GET /admin/collections/{id} after it", () => {
    it("is gone from the read as well as from the table", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = (await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" })).json()
        .collection.id as string;

      expect((await destroy(actor.cookie, id)).statusCode).toBe(204);
      // Both halves. The row is gone AND the read says so with the house
      // envelope — a hard delete that left the read answering 200 from a cache
      // would pass a row count and fail a user.
      expect(await prisma.collection.count({ where: { id } })).toBe(0);
      expectError(await get(actor.cookie, `/${id}`), 404, "NOT_FOUND");
      // Deleting it twice is the same 404, not a 500 from the missing row.
      expectError(await destroy(actor.cookie, id), 404, "NOT_FOUND");
    });
  });

  describe("GET /admin/collections/{id} — who may read one", () => {
    it("401 with no credentials, and 401 with a garbage token", async () => {
      const actor = await asAdmin(app);
      const id = (await post(actor.cookie, { key: `rail-${uid()}`, title: "Rail" })).json()
        .collection.id as string;

      expectError(await app.inject({ method: "GET", url: `${BASE}/${id}` }), 401);
      // A malformed credential is refused by the same door as an absent one —
      // not a 500 from whatever tried to parse it.
      expectError(
        await app.inject({
          method: "GET",
          url: `${BASE}/${id}`,
          headers: { cookie: "admin_token=not-a-token" },
        }),
        401,
      );
    });
  });

  describe("the key is not editable", () => {
    it("refuses a PATCH carrying one rather than ignoring it", async () => {
      const actor = await asAdmin(app);
      const key = `rail-${uid()}`;
      const id = (await post(actor.cookie, { key, title: "Rail" })).json().collection.id as string;

      const res = await patch(actor.cookie, id, { key: "something-else" });
      expect(res.statusCode).toBe(400);
      expect(
        (await prisma.collection.findUniqueOrThrow({ where: { id } })).key,
        "silently ignoring the field would leave the row correct and the caller misinformed",
      ).toBe(key);
    });
  });
});
