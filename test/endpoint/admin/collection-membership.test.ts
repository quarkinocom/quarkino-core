import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { deleteUserForAdmin } = await import("../../../src/services/user/admin-user.service.js");

/**
 * Collection membership (M52 T52.4, #715) — T30.180.
 *
 * The mixed-type set is the feature, and everything about it that can go wrong
 * quietly is refused here rather than reported later: a duplicate swallowed, a
 * position invented, a gap left where a member was, a member from another
 * organisation pinned into this one's rail.
 *
 * **Positions are read back, never counted.** A count cannot tell a contiguous
 * `[0,1,2]` from a `[0,1,3]` with a hole in it, and the hole is the one that
 * leaks — a public read renders the stored order, so a gap tells an anonymous
 * caller that something used to be there.
 */
describe("admin collection membership", () => {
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
  /** What a refusal calls each kind of member. */
  const WORD_OF: Record<string, string> = {
    entry: "The entry",
    term: "The term",
    user: "The person",
  };

  const messageOf = (res: { json: () => unknown }) =>
    (res.json() as { error?: { message?: string } }).error?.message ?? "";

  async function rail(cookie: string) {
    const res = await app.inject({
      method: "POST",
      url: `${BASE}/`,
      headers: { cookie },
      payload: { key: `rail-${uid()}`, title: "Rail" },
    });
    return res.json().collection.id as string;
  }

  const add = (cookie: string, id: string, memberType: string, memberId: string) =>
    app.inject({
      method: "POST",
      url: `${BASE}/${id}/items`,
      headers: { cookie },
      payload: { memberType, memberId },
    });

  const remove = (cookie: string, id: string, itemId: string) =>
    app.inject({ method: "DELETE", url: `${BASE}/${id}/items/${itemId}`, headers: { cookie } });

  const items = (cookie: string, id: string, query = "") =>
    app.inject({ method: "GET", url: `${BASE}/${id}/items${query}`, headers: { cookie } });

  /** The positions actually stored, in order. Read back, never counted. */
  const positionsOf = (collectionId: string) =>
    prisma.collectionItem
      .findMany({ where: { collectionId }, orderBy: { position: "asc" } })
      .then((rows) => rows.map((r) => r.position));

  async function makeEntry(organizationId?: string) {
    const contentType = await prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: contentType.id,
        title: "E",
        slug: `e-${uid()}`,
        data: {},
        ...(organizationId ? { organizationId } : {}),
      },
    });
  }
  async function makeTerm() {
    const taxonomy = await prisma.taxonomy.create({ data: { key: `tx-${uid()}`, name: "Tx" } });
    return prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "T", slug: `t-${uid()}` },
    });
  }
  const makeUser = () => prisma.user.create({ data: { email: `u-${uid()}@x.com` } });

  describe("AC1 — the three member types coexist in one ordered set", () => {
    it("holds an entry, a term and a user, each through its own typed column", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      const [entry, term, user] = [await makeEntry(), await makeTerm(), await makeUser()];

      expect((await add(actor.cookie, id, "entry", entry.id)).statusCode).toBe(201);
      expect((await add(actor.cookie, id, "term", term.id)).statusCode).toBe(201);
      expect((await add(actor.cookie, id, "user", user.id)).statusCode).toBe(201);

      const listed = await items(actor.cookie, id);
      expect(listed.statusCode).toBe(200);
      expect(
        listed
          .json()
          .items.map((i: { memberType: string; memberId: string }) => [i.memberType, i.memberId]),
      ).toEqual([
        ["entry", entry.id],
        ["term", term.id],
        ["user", user.id],
      ]);

      // Each really is in its own column, not a discriminator string.
      const rows = await prisma.collectionItem.findMany({
        where: { collectionId: id },
        orderBy: { position: "asc" },
      });
      expect(rows.map((r) => [r.entryId, r.termId, r.userId])).toEqual([
        [entry.id, null, null],
        [null, term.id, null],
        [null, null, user.id],
      ]);
    });
  });

  describe("AC2 — the same member twice is refused, never deduplicated", () => {
    it("409s per member type and leaves one row", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      const cases: [string, string][] = [
        ["entry", (await makeEntry()).id],
        ["term", (await makeTerm()).id],
        ["user", (await makeUser()).id],
      ];
      for (const [type, memberId] of cases) {
        expect((await add(actor.cookie, id, type, memberId)).statusCode).toBe(201);
        const again = await add(actor.cookie, id, type, memberId);
        expect(again.statusCode).toBe(409);
        // Names the TYPE, so an editor is told what they duplicated.
        expect(messageOf(again)).toBe(
          `${WORD_OF[type]} you chose is already in this collection.`,
        );
      }
      // Three rows, not six and not three-with-a-silent-overwrite.
      expect(await positionsOf(id)).toEqual([0, 1, 2]);
    });

    it("allows the same member in a DIFFERENT collection", async () => {
      const actor = await asAdmin(app);
      const [a, b] = [await rail(actor.cookie), await rail(actor.cookie)];
      const entry = await makeEntry();
      expect((await add(actor.cookie, a, "entry", entry.id)).statusCode).toBe(201);
      expect((await add(actor.cookie, b, "entry", entry.id)).statusCode).toBe(201);
    });
  });

  describe("AC3/AC4 — positions are contiguous from zero, and stay that way", () => {
    it("appends with no position from the caller", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (let i = 0; i < 4; i += 1) await add(actor.cookie, id, "entry", (await makeEntry()).id);
      expect(await positionsOf(id)).toEqual([0, 1, 2, 3]);
      // A caller cannot name one: position is the server's answer.
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${id}/items`,
        headers: { cookie: actor.cookie },
        payload: { memberType: "entry", memberId: (await makeEntry()).id, position: 0 },
      });
      expect(res.statusCode).toBe(400);
    });

    it("🔴 re-contiguates after a removal from the MIDDLE", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      const entries = [];
      for (let i = 0; i < 5; i += 1) {
        const entry = await makeEntry();
        entries.push(entry);
        await add(actor.cookie, id, "entry", entry.id);
      }
      const middle = await prisma.collectionItem.findFirstOrThrow({
        where: { collectionId: id, position: 2 },
      });

      expect((await remove(actor.cookie, id, middle.id)).statusCode).toBe(204);

      // No gap at 2 — and the surviving members kept their relative order.
      expect(await positionsOf(id)).toEqual([0, 1, 2, 3]);
      const rows = await prisma.collectionItem.findMany({
        where: { collectionId: id },
        orderBy: { position: "asc" },
      });
      expect(rows.map((r) => r.entryId)).toEqual([
        entries[0]!.id,
        entries[1]!.id,
        entries[3]!.id,
        entries[4]!.id,
      ]);
    });

    it("re-contiguates after removing the FIRST and the LAST too", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (let i = 0; i < 4; i += 1) await add(actor.cookie, id, "entry", (await makeEntry()).id);

      const first = await prisma.collectionItem.findFirstOrThrow({
        where: { collectionId: id, position: 0 },
      });
      expect((await remove(actor.cookie, id, first.id)).statusCode).toBe(204);
      expect(await positionsOf(id)).toEqual([0, 1, 2]);

      const last = await prisma.collectionItem.findFirstOrThrow({
        where: { collectionId: id, position: 2 },
      });
      expect((await remove(actor.cookie, id, last.id)).statusCode).toBe(204);
      expect(await positionsOf(id)).toEqual([0, 1]);
    });

    it("REVERSES a whole collection by removals, the case a one-statement shift cannot survive", async () => {
      // Removing position 0 repeatedly makes every remaining row move down into
      // a slot its neighbour is still occupying — the arrangement in which
      // `SET position = position - 1` fails or succeeds depending on the order
      // PostgreSQL happens to visit rows in.
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (let i = 0; i < 8; i += 1) await add(actor.cookie, id, "entry", (await makeEntry()).id);
      for (let remaining = 8; remaining > 1; remaining -= 1) {
        const head = await prisma.collectionItem.findFirstOrThrow({
          where: { collectionId: id, position: 0 },
        });
        expect((await remove(actor.cookie, id, head.id)).statusCode).toBe(204);
        expect(await positionsOf(id)).toEqual(Array.from({ length: remaining - 1 }, (_, i) => i));
      }
    });
  });

  describe("🔒 AC5/AC6 — an unreachable member is refused indistinguishably", () => {
    /** An admin acting inside `organizationId`, holding content:manage there. */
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

    it("answers another organisation's ENTRY exactly as it answers a made-up id", async () => {
      const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
      const orgB = await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } });
      const theirs = await makeEntry(orgB.id);

      const actor = await memberOf(orgA.id);
      const headers = { cookie: actor.cookie, "x-organization": orgA.key };
      const mine = await app.inject({
        method: "POST",
        url: `${BASE}/`,
        headers,
        payload: { key: `rail-${uid()}`, title: "Mine" },
      });
      const id = mine.json().collection.id as string;

      const foreign = await app.inject({
        method: "POST",
        url: `${BASE}/${id}/items`,
        headers,
        payload: { memberType: "entry", memberId: theirs.id },
      });
      const invented = await app.inject({
        method: "POST",
        url: `${BASE}/${id}/items`,
        headers,
        payload: { memberType: "entry", memberId: "no-such-entry" },
      });

      // 422, not 404: `memberId` is a body field (§1 of the contract standards).
      // The property this scenario is about is SAMENESS, and it is untouched.
      expect(foreign.statusCode).toBe(422);
      expect(invented.statusCode).toBe(422);
      // Byte-identical: a different status or message is the probe.
      expect(messageOf(foreign)).toBe(messageOf(invented));
      expect(await prisma.collectionItem.count()).toBe(0);
    });

    it("a term and a user are INSTANCE-scoped, so neither can cross an organisation", async () => {
      // `scoped-tables.ts` declares both `global_()`: a term is "a term in a
      // shared taxonomy" and a user is "a person, not a tenant's record". This
      // asserts the DECISION rather than leaving its absence to look like a
      // forgotten check — refusing them for belonging elsewhere would refuse
      // them for a property they do not have.
      const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
      const actor = await memberOf(orgA.id);
      const headers = { cookie: actor.cookie, "x-organization": orgA.key };
      const id = (
        await app.inject({
          method: "POST",
          url: `${BASE}/`,
          headers,
          payload: { key: `rail-${uid()}`, title: "Mine" },
        })
      ).json().collection.id as string;

      const [term, user] = [await makeTerm(), await makeUser()];
      for (const [type, memberId] of [
        ["term", term.id],
        ["user", user.id],
      ] as [string, string][]) {
        const res = await app.inject({
          method: "POST",
          url: `${BASE}/${id}/items`,
          headers,
          payload: { memberType: type, memberId },
        });
        expect(res.statusCode, `${type} is instance-scoped and must be addable`).toBe(201);
      }
    });

    it("AC6 — a non-existent id is a 422 naming the field AND the type", async () => {
      // 404 until #1041. `memberId` is a field in the request body, so §1 of
      // `docs/api-contract-standards.md` puts it on the NAMED side — a panel
      // draws the error against the box, which a page-level 404 cannot do. The
      // collection id in the PATH keeps its 404, and the two are now telling
      // a client apart rather than both saying "not found".
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (const type of ["entry", "term", "user"]) {
        const res = await add(actor.cookie, id, type, `nope-${uid()}`);
        expect(res.statusCode).toBe(422);
        expect(res.json().error.details.fields).toHaveProperty("memberId");
        expect(messageOf(res)).toBe(`${WORD_OF[type]} you chose does not exist any more.`);
        // Not a 500 and not a Prisma message leaking a constraint name.
        expect(messageOf(res)).not.toMatch(/foreign key|constraint|prisma/i);
      }
    });

    it("removing an item of ANOTHER collection is a 404, not a cross-collection delete", async () => {
      const actor = await asAdmin(app);
      const [a, b] = [await rail(actor.cookie), await rail(actor.cookie)];
      await add(actor.cookie, a, "entry", (await makeEntry()).id);
      const itemOfA = await prisma.collectionItem.findFirstOrThrow({ where: { collectionId: a } });

      expect((await remove(actor.cookie, b, itemOfA.id)).statusCode).toBe(404);
      expect(await prisma.collectionItem.count({ where: { collectionId: a } })).toBe(1);
    });
  });

  describe("AC7 — an add does not rewrite the set", () => {
    it("leaves every existing row byte-identical, including its position", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (let i = 0; i < 6; i += 1) await add(actor.cookie, id, "entry", (await makeEntry()).id);
      const before = await prisma.collectionItem.findMany({
        where: { collectionId: id },
        orderBy: { position: "asc" },
      });

      await add(actor.cookie, id, "entry", (await makeEntry()).id);

      const after = await prisma.collectionItem.findMany({
        where: { collectionId: id, id: { in: before.map((r) => r.id) } },
        orderBy: { position: "asc" },
      });
      expect(after).toEqual(before);
      expect(await positionsOf(id)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });
  });

  describe("POST /admin/collections/{id}/items — ✅ one liveness rule, all three types (#1041)", () => {
    // `resolveMember` had three answers to "is this thing still a thing" and
    // only the entry's was written down: a soft-deleted entry and a template
    // were refused, a soft-deleted USER was accepted, and so was a term in a
    // retired taxonomy. They are one rule now, and it is the predicate the
    // PUBLIC read already pages by (`visibleMembersFrom`) — so a member the
    // storefront is guaranteed never to render cannot be curated in the first
    // place, and the two cannot drift apart.
    //
    // All four cases are asserted together on purpose (AC4): a fourth member
    // type added later has a place to fail, and the table is what makes "one
    // rule" a claim rather than a comment.

    it("refuses a dead member of every type, identically (AC4)", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);

      const entry = await makeEntry();
      await prisma.entry.update({ where: { id: entry.id }, data: { deletedAt: new Date() } });

      const user = await makeUser();
      // Both markers an account carries once it is gone: soft-deleted, and
      // scrubbed the way `personalData().User` says erasure scrubs it —
      // `erase: "scrub"`, so the row SURVIVES as a tombstone and
      // `findUserById` keeps returning it. That tombstone is what made this
      // the one type with no liveness check at all.
      await prisma.user.update({
        where: { id: user.id },
        data: { deletedAt: new Date(), email: `${user.id}@tombstone`, firstName: null },
      });

      const retiredTerm = await makeTerm();
      await prisma.taxonomy.update({
        where: { id: retiredTerm.taxonomyId },
        data: { isActive: false },
      });
      const inactiveTerm = await makeTerm();
      await prisma.term.update({ where: { id: inactiveTerm.id }, data: { isActive: false } });

      const cases: [string, string][] = [
        ["entry", entry.id],
        ["user", user.id],
        ["term", retiredTerm.id],
        ["term", inactiveTerm.id],
      ];
      for (const [memberType, memberId] of cases) {
        const res = await add(actor.cookie, id, memberType, memberId);
        // 422 and not 404: `memberId` is a field in the request BODY, so
        // `docs/api-contract-standards.md` §1 puts it on the named side, and a
        // panel can draw the error against the box the operator typed into.
        expect(res.statusCode, `${memberType} ${memberId}`).toBe(422);
        expect(res.json().error.details.fields).toHaveProperty("memberId");
      }
      expect(await prisma.collectionItem.count({ where: { collectionId: id } })).toBe(0);
    });

    it("🔒 a dead member is refused exactly as a made-up id is", async () => {
      // The anti-probe property, which the 404→422 move must not have spent:
      // every reason gives the SAME answer, so an operator cannot learn from a
      // refusal whether an account existed and was erased.
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const user = await makeUser();
      await prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });

      const erased = await add(actor.cookie, id, "user", user.id);
      const fictional = await add(actor.cookie, id, "user", "usr_never_existed");

      expect(erased.statusCode).toBe(fictional.statusCode);
      expect(erased.json().error.messageKey).toBe(fictional.json().error.messageKey);
      expect(erased.json().error.message).toBe(fictional.json().error.message);
    });

    it("still accepts a LIVE member of every type", async () => {
      // The other half, and the one a matcher tightened too far would break: a
      // draft entry and an unapproved profile are states that come BACK, so
      // they are curatable and merely invisible. Liveness is the half that does
      // not come back, which is why it is the half the write borrows.
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const entry = await makeEntry();
      const user = await makeUser();
      const term = await makeTerm();

      for (const [memberType, memberId] of [
        ["entry", entry.id],
        ["user", user.id],
        ["term", term.id],
      ] as [string, string][]) {
        expect((await add(actor.cookie, id, memberType, memberId)).statusCode).toBe(201);
      }
      expect(await prisma.collectionItem.count({ where: { collectionId: id } })).toBe(3);
    });

    it("🔒 a member erased AFTER being curated loses the placement, not just the badge", async () => {
      // §6.3's second half — "the read filters, or the erasure cascades" —
      // MEASURED rather than assumed, because the write refusal cannot reach a
      // row that already exists and the case the issue is actually about is an
      // account erased later.
      //
      // The answer is the cascade: `CollectionItem` is declared
      // `erase: "delete"` in `personal-data.ts`, so the erasure removes the
      // placement outright and there is nothing left to filter. The public
      // read's `u."deleted_at" IS NULL` is the second line, for a tombstone a
      // future disposition change would leave behind — both halves, and each
      // one covers the other's failure.
      //
      // Exercised through the real erasure, not by setting `deletedAt` by hand:
      // a hand-set column proves the FILTER and says nothing about the
      // disposition, which is the half that actually runs here.
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const user = await makeUser();
      expect((await add(actor.cookie, id, "user", user.id)).statusCode).toBe(201);

      await deleteUserForAdmin(user.id, "system");

      expect(await prisma.collectionItem.count({ where: { userId: user.id } })).toBe(0);
      const listed = await items(actor.cookie, id);
      expect(listed.statusCode).toBe(200);
      expect(listed.json().items).toEqual([]);
    });
  });

  describe("POST /admin/collections/{id}/items — 🔒 the visibility badge (T52.6 AC 9)", () => {
    // Required on every item, not optional: a flag a panel must check before
    // rendering is a flag that goes unrendered, and a rail full of unpublished
    // entries then looks exactly like a rail that works.

    it("marks an unpublished entry invisible and a published one visible", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const draft = await makeEntry();
      const live = await makeEntry();
      await prisma.entry.update({ where: { id: live.id }, data: { status: "PUBLISHED" } });

      const draftItem = await add(actor.cookie, id, "entry", draft.id);
      const liveItem = await add(actor.cookie, id, "entry", live.id);

      // Both halves. An assertion that only checked the `false` would stay
      // green through a badge hard-coded to `false`, which is the way this
      // regresses — the expensive direction is the one that says "invisible"
      // about a member a visitor can see.
      expect(draftItem.json().item.visible).toBe(false);
      expect(liveItem.json().item.visible).toBe(true);

      // The list agrees with the add, which is the property: the badge is
      // computed with the same fragment the public read pages by, so the two
      // cannot disagree.
      const listed = (await items(actor.cookie, id)).json().items as {
        id: string;
        visible: boolean;
      }[];
      expect(new Map(listed.map((item) => [item.id, item.visible]))).toEqual(
        new Map([
          [draftItem.json().item.id, false],
          [liveItem.json().item.id, true],
        ]),
      );
    });
  });

  describe("POST /admin/collections/{id}/items — the request shape", () => {
    it("names the offending field in details.fields", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);

      expectValidationError(await add(actor.cookie, id, "widget", "x"), "memberType");
      expectValidationError(
        await app.inject({
          method: "POST",
          url: `${BASE}/${id}/items`,
          headers: { cookie: actor.cookie },
          payload: { memberType: "entry" },
        }),
        "memberId",
      );
      expectValidationError(
        await app.inject({
          method: "POST",
          url: `${BASE}/${id}/items`,
          headers: { cookie: actor.cookie },
          payload: { memberType: "entry", memberId: "x", position: 3 },
        }),
      );
      expect(await prisma.collectionItem.count({ where: { collectionId: id } })).toBe(0);
    });

    it("🌍 refuses a duplicate member in the reader's language", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const entry = await makeEntry();
      expect((await add(actor.cookie, id, "entry", entry.id)).statusCode).toBe(201);

      const again = await app.inject({
        method: "POST",
        url: `${BASE}/${id}/items`,
        headers: { cookie: actor.cookie, "accept-language": "fa" },
        payload: { memberType: "entry", memberId: entry.id },
      });
      expectError(again, 409, "CONFLICT");
      expect(again.headers["content-language"]).toBe("fa");
      // The kind of member is a word of the reader's language as well (#362).
      expect(messageOf(again)).toBe("نوشته‌ای که انتخاب کردید از قبل در این مجموعه هست.");
    });

    it("🔒 a user member is added by id and nothing about the person is echoed", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const user = await makeUser();
      expect((await add(actor.cookie, id, "user", user.id)).statusCode).toBe(201);

      const listed = await items(actor.cookie, id);
      const serialised = JSON.stringify(listed.json());
      expectNoPii(listed.json());
      // The item names a person by id and NOTHING else to an operator who may
      // not read accounts. A name here would put an address book behind a
      // capability granted for curating rails (`record-names.ts`).
      expect(listed.json().items[0].name).toBeNull();
      expect(serialised).not.toContain(user.email);
      expect(listed.json().items[0].memberId).toBe(user.id);
    });
  });

  describe("GET /admin/collections/{id}/items — reading the members", () => {
    it("the EMPTY set is a page, not a 404", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const res = await items(actor.cookie, id);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ items: [], total: 0, page: 1 });
    });

    it("401 with no credentials, and 401 with a garbage token", async () => {
      const owner = await asAdmin(app);
      const id = await rail(owner.cookie);

      expectError(await app.inject({ method: "GET", url: `${BASE}/${id}/items` }), 401);
      // A malformed credential is refused by the same door as an absent one —
      // not a 500 from whatever tried to parse it.
      expectError(
        await app.inject({
          method: "GET",
          url: `${BASE}/${id}/items`,
          headers: { cookie: "admin_token=not-a-token" },
        }),
        401,
      );
    });
  });

  describe("GET /admin/collections/{id}/items — what each member is called (#222)", () => {
    it("🔴 names an entry, a term in the reader's language, and a person to who may read accounts", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage", "users:manage"]);
      const id = await rail(actor.cookie);
      const entry = await makeEntry();
      const term = await makeTerm();
      const user = await prisma.user.create({
        data: { email: `named-${uid()}@x.com`, firstName: "Sara", lastName: "Karimi" },
      });
      await prisma.translation.create({
        data: { entityType: "term", entityId: term.id, field: "name", locale: "fa", value: "کفش" },
      });
      const added = await add(actor.cookie, id, "entry", entry.id);
      expect(added.json().item.name).toBe(entry.title);
      await add(actor.cookie, id, "term", term.id);
      await add(actor.cookie, id, "user", user.id);

      const namesFor = async (cookie: string, locale: string) => {
        const res = await app.inject({
          method: "GET",
          url: `${BASE}/${id}/items`,
          headers: { cookie, "accept-language": locale },
        });
        return (res.json().items as { name: string | null }[]).map((item) => item.name);
      };
      expect(await namesFor(actor.cookie, "en")).toEqual([entry.title, term.name, "Sara Karimi"]);
      expect(await namesFor(actor.cookie, "fa")).toEqual([entry.title, "کفش", "Sara Karimi"]);

      const curator = await asAdminWithCapability(app, ["content:manage"]);
      expect(await namesFor(curator.cookie, "en")).toEqual([entry.title, term.name, null]);

      // Kept for a role the curator does not hold: still listed, no longer named.
      const role = await prisma.role.create({
        data: { key: "someone_else", name: "Someone else", level: 10, sortOrder: 900 },
      });
      await prisma.entry.update({
        where: { id: entry.id },
        data: { visibleToRoleIds: [role.id] },
      });
      expect(await namesFor(curator.cookie, "en")).toEqual([null, term.name, null]);
    });
  });

  describe("DELETE /admin/collections/{id}/items/{itemId} — removing a member", () => {
    it("removes the row and leaves the MEMBER alone", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const id = await rail(actor.cookie);
      const entry = await makeEntry();
      const itemId = (await add(actor.cookie, id, "entry", entry.id)).json().item.id as string;

      expect((await remove(actor.cookie, id, itemId)).statusCode).toBe(204);

      // Both halves, and the second is the point: a rail is an arrangement OF
      // things, never an owner of them, so removing a member from a rail must
      // not touch the entry it pointed at.
      expect(await prisma.collectionItem.count({ where: { id: itemId } })).toBe(0);
      await expectPersisted("entry", { id: entry.id }, { deletedAt: null });
    });

    it("404s an item that is not in THIS collection, and one that never was", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const mine = await rail(actor.cookie);
      const theirs = await rail(actor.cookie);
      const entry = await makeEntry();
      const itemId = (await add(actor.cookie, theirs, "entry", entry.id)).json().item.id as string;

      expectError(await remove(actor.cookie, mine, itemId), 404, "NOT_FOUND");
      expectError(await remove(actor.cookie, mine, "does-not-exist"), 404, "NOT_FOUND");
      // The other collection still holds it — a cross-collection delete would
      // have removed somebody else's member and answered 204.
      expect(await prisma.collectionItem.count({ where: { id: itemId } })).toBe(1);
    });
  });

  describe("the member list is the baseline contract", () => {
    it("paginates in position order and refuses an unknown query key", async () => {
      const actor = await asAdmin(app);
      const id = await rail(actor.cookie);
      for (let i = 0; i < 5; i += 1) await add(actor.cookie, id, "entry", (await makeEntry()).id);

      const page1 = await items(actor.cookie, id, "?page=1&pageSize=2");
      expect(page1.json().items.map((i: { position: number }) => i.position)).toEqual([0, 1]);
      expect(page1.json()).toMatchObject({ total: 5, page: 1, pageSize: 2 });
      const page3 = await items(actor.cookie, id, "?page=3&pageSize=2");
      expect(page3.json().items.map((i: { position: number }) => i.position)).toEqual([4]);

      expect((await items(actor.cookie, id, "?sort=position")).statusCode).toBe(400);
    });

    it("404s the member list of a collection the caller cannot see", async () => {
      const actor = await asAdmin(app);
      const res = await items(actor.cookie, "no-such-collection");
      expect(res.statusCode).toBe(404);
    });
  });
});
