import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Before the app is built — `@fastify/rate-limit` reads the ceiling once at
// boot. The tier here is `authenticated-write` keyed by the ACTOR, and every
// test below mints its own operator, so a low ceiling is a fresh budget per
// test rather than a shared one. R1 is the only scenario that spends it.
process.env.RATE_LIMIT_MAX = "12";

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
 * `PATCH /admin/collections/{id}/order` — the whole arrangement in one request
 * (M52 T52.5, #716) — T30.180.
 *
 * Scenarios and reasoning:
 * `docs/endpoints/scenarios/admin-collections/PATCH_admin_collections_id_order.md`.
 *
 * ## Why this file exists when `test/integration/collection-reorder.test.ts` does
 *
 * That file is the better test of the MECHANISM and it stays: it counts write
 * statements, it runs two genuinely overlapping transactions, and it proves the
 * two-pass rewrite is needed by watching the naive single-pass swap be refused
 * by the database. None of that is visible from the wire.
 *
 * What it cannot make is the endpoint's own contract — the envelope and the
 * code of each refusal, the classes every endpoint owes (`unauth` with a
 * garbage token, `locale`, `pii`, `ratelimit`), and the round-trip a client
 * actually sees. B-AC2 also requires the scenario document's `test:` to live
 * under `test/endpoint/`, and the generator refuses a path outside it.
 *
 * So the split is deliberate and stated: **mechanism there, contract here**,
 * and where they touch (the stale-version 409) this file asserts the envelope
 * and that file asserts that nothing moved.
 */
describe("PATCH /admin/collections/{id}/order — the whole arrangement, in one request", () => {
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

  const messageOf = (res: { json: () => unknown }) =>
    (res.json() as { error?: { message?: string } }).error?.message ?? "";

  const reorder = (
    cookie: string | undefined,
    id: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: "PATCH",
      url: `${BASE}/${id}/order`,
      headers: { ...(cookie ? { cookie } : {}), ...headers },
      payload: body as Record<string, unknown>,
    });

  /** The stored arrangement, read back — never counted. */
  const arrangementOf = (collectionId: string) =>
    prisma.collectionItem
      .findMany({ where: { collectionId }, orderBy: { position: "asc" } })
      .then((rows) => rows.map((row) => [row.id, row.position] as const));

  /** A collection with `count` entry members, and the version it reads with. */
  async function railOf(cookie: string, count: number) {
    const created = await app.inject({
      method: "POST",
      url: `${BASE}/`,
      headers: { cookie },
      payload: { key: `rail-${uid()}`, title: "Rail" },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    const id = created.json().collection.id as string;

    const contentType = await prisma.contentType.create({
      data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
    });
    const itemIds: string[] = [];
    for (let i = 0; i < count; i++) {
      const entry = await prisma.entry.create({
        data: { contentTypeId: contentType.id, title: `E${i}`, slug: `e-${uid()}`, data: {} },
      });
      const added = await app.inject({
        method: "POST",
        url: `${BASE}/${id}/items`,
        headers: { cookie },
        payload: { memberType: "entry", memberId: entry.id },
      });
      expect(added.statusCode, added.body.slice(0, 200)).toBe(201);
      itemIds.push(added.json().item.id as string);
    }

    const read = await app.inject({ method: "GET", url: `${BASE}/${id}`, headers: { cookie } });
    return { id, itemIds, version: read.json().collection.version as string };
  }

  describe("the happy path, twice, with the round-trip read back", () => {
    it("applies an arbitrary permutation and hands back a NEW version", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 4);
      const wanted = [itemIds[2]!, itemIds[0]!, itemIds[3]!, itemIds[1]!];

      const res = await reorder(actor.cookie, id, { version, itemIds: wanted });

      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      // A 200 is not proof: the positions are read back, and contiguously from
      // zero, because a count cannot tell [0,1,2,3] from [0,1,3,4].
      expect(await arrangementOf(id)).toEqual(wanted.map((itemId, index) => [itemId, index]));
      // The version the client must send next. Handing back the OLD one would
      // let the same client replay its claim, which is the whole point of it.
      expect(res.json().collection.version).not.toBe(version);
      // And the audit record, because a reorder is an editorial act somebody
      // may have to account for.
      await expectPersisted(
        "auditLog",
        { targetId: id, action: "collection.reorder" },
        { actorId: actor.id, targetType: "collection" },
      );
    });

    it("a REVERSAL too, which is the arrangement every intermediate position collides on", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 5);
      const reversed = [...itemIds].reverse();

      const res = await reorder(actor.cookie, id, { version, itemIds: reversed });

      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      expect(await arrangementOf(id)).toEqual(reversed.map((itemId, index) => [itemId, index]));
    });

    it("an EMPTY collection is a valid total arrangement", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, version } = await railOf(actor.cookie, 0);

      const res = await reorder(actor.cookie, id, { version, itemIds: [] });

      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      // The claim is still spent, even though nothing moved: the version is the
      // collection's, not the arrangement's, so a caller cannot hold a stale one
      // alive by sending an empty order.
      expect(res.json().collection.version).not.toBe(version);
    });
  });

  describe("the arrangement is total, or it is refused", () => {
    it("refuses one that omits a member, names one twice, or names a stranger", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 3);
      const before = await arrangementOf(id);
      const other = await railOf(actor.cookie, 1);

      const omits = await reorder(actor.cookie, id, { version, itemIds: itemIds.slice(0, 2) });
      const twice = await reorder(actor.cookie, id, {
        version,
        itemIds: [itemIds[0]!, itemIds[0]!, itemIds[1]!],
      });
      const stranger = await reorder(actor.cookie, id, {
        version,
        itemIds: [...itemIds, other.itemIds[0]!],
      });

      // Three different editorial mistakes, three different sentences — and all
      // three are BAD_REQUEST rather than REQUEST_VALIDATION, because none of
      // them is a schema failure: the body is well formed and the arrangement
      // is wrong about the world.
      expect(expectError(omits, 400, "BAD_REQUEST").message).not.toBe(
        expectError(twice, 400, "BAD_REQUEST").message,
      );
      expect(expectError(stranger, 400, "BAD_REQUEST").message).not.toBe(messageOf(omits));
      expect(messageOf(stranger)).not.toBe(messageOf(twice));
      // Nothing moved, three times over.
      expect(await arrangementOf(id)).toEqual(before);
    });
  });

  describe("🔒 the version claim", () => {
    it("409s a stale version and changes nothing", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 3);
      const reversed = [...itemIds].reverse();

      expect((await reorder(actor.cookie, id, { version, itemIds: reversed })).statusCode).toBe(
        200,
      );
      const after = await arrangementOf(id);

      // The same claim again, now spent.
      const replayed = await reorder(actor.cookie, id, { version, itemIds });
      expectError(replayed, 409, "CONFLICT");
      expect(await arrangementOf(id)).toEqual(after);
    });

    it("🔴 a scalar edit spends the claim too, and the message says so", async () => {
      // The version is the COLLECTION's `updatedAt`, not the arrangement's. So
      // renaming a rail conflicts a reorder that was read before the rename,
      // even though the title cannot affect the order.
      //
      // Written down rather than filed: the refusal is conservative in the safe
      // direction, and the sentence is "This collection changed since you read
      // it" — which is true. A version scoped to the arrangement would need a
      // second column and would answer a question nobody has asked. What would
      // be a defect is a message claiming the ORDER changed, and it does not.
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 3);

      await app.inject({
        method: "PATCH",
        url: `${BASE}/${id}`,
        headers: { cookie: actor.cookie },
        payload: { title: "Renamed" },
      });

      const res = await reorder(actor.cookie, id, { version, itemIds: [...itemIds].reverse() });
      expectError(res, 409, "CONFLICT");
      expect(messageOf(res)).toContain("changed since you read it");
      expect(await arrangementOf(id)).toEqual(itemIds.map((itemId, index) => [itemId, index]));
    });
  });

  describe("the request shape", () => {
    it("names the offending field in details.fields", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds } = await railOf(actor.cookie, 2);

      expectValidationError(
        await reorder(actor.cookie, id, { version: "not-a-date", itemIds }),
        "version",
      );
      expectValidationError(await reorder(actor.cookie, id, { itemIds }), "version");
      expectValidationError(
        await reorder(actor.cookie, id, { version: new Date().toISOString() }),
        "itemIds",
      );
    });

    it("refuses an undeclared property rather than ignoring it", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 2);
      const res = await reorder(actor.cookie, id, {
        version,
        itemIds,
        positions: [1, 0],
      });
      expectValidationError(res);
      expect(await arrangementOf(id)).toEqual(itemIds.map((itemId, index) => [itemId, index]));
    });
  });

  describe("🔒 who may apply an arrangement", () => {
    it("401 with no credentials, and 401 with a garbage token", async () => {
      const actor = await asAdmin(app);
      const { id, itemIds, version } = await railOf(actor.cookie, 2);

      expectError(await reorder(undefined, id, { version, itemIds }), 401);
      expectError(
        await reorder(undefined, id, { version, itemIds }, { cookie: "admin_token=not-a-token" }),
        401,
      );
      // A garbage token is a 401 and not a 500, which is the assertion: a
      // malformed credential must be refused by the same door as an absent one.
      expect(await arrangementOf(id)).toEqual(itemIds.map((itemId, index) => [itemId, index]));
    });

    it("403 for an authenticated operator without content:manage", async () => {
      const owner = await asAdmin(app);
      const { id, itemIds, version } = await railOf(owner.cookie, 2);
      const stranger = await asAdminWithout(app, "content:manage");

      expectError(await reorder(stranger.cookie, id, { version, itemIds }), 403, "FORBIDDEN");
      expect(await arrangementOf(id)).toEqual(itemIds.map((itemId, index) => [itemId, index]));
    });

    it("🔒 another organisation's collection answers exactly as a made-up id", async () => {
      const orgA = await prisma.organization.create({ data: { key: `a-${uid()}`, name: "A" } });
      const orgB = await prisma.organization.create({ data: { key: `b-${uid()}`, name: "B" } });
      const theirs = await prisma.collection.create({
        data: { organizationId: orgB.id, key: "black-friday", title: "Theirs" },
      });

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
        data: { userId: actor.id, organizationId: orgA.id, status: "ACTIVE", roleId: role.id },
      });
      const headers = { cookie: actor.cookie, "x-organization": orgA.key };
      const body = { version: new Date().toISOString(), itemIds: [] };

      const foreign = await app.inject({
        method: "PATCH",
        url: `${BASE}/${theirs.id}/order`,
        headers,
        payload: body,
      });
      const invented = await app.inject({
        method: "PATCH",
        url: `${BASE}/does-not-exist/order`,
        headers,
        payload: body,
      });

      // Identical, which is the property: a 403 here would tell an operator
      // that another tenant holds a rail called `black-friday` before it runs,
      // and a different message would do the same more slowly.
      expect(foreign.statusCode).toBe(404);
      expect(invented.statusCode).toBe(404);
      expect(messageOf(foreign)).toBe(messageOf(invented));
    });
  });

  describe("what the answers carry", () => {
    it("🌍 refuses in the reader's language", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds } = await railOf(actor.cookie, 2);

      const res = await reorder(
        actor.cookie,
        id,
        { version: new Date(0).toISOString(), itemIds },
        { "accept-language": "fa" },
      );
      expectError(res, 409, "CONFLICT");
      expect(res.headers["content-language"]).toBe("fa");
      expect(messageOf(res)).not.toContain("changed since you read it");
      expect(messageOf(res).length).toBeGreaterThan(0);
    });

    it("🔒 carries no credential material and no member payload", async () => {
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id, itemIds, version } = await railOf(actor.cookie, 2);
      const res = await reorder(actor.cookie, id, { version, itemIds: [...itemIds].reverse() });

      const body = res.json() as Record<string, unknown>;
      expectNoPii(body);
      // The collection carries a COUNT of its members and never the members —
      // a rail may hold a thousand things, and an unbounded array in a response
      // is the defect #730 describes for taxonomy trees.
      expect(Object.keys(body.collection as Record<string, unknown>)).not.toContain("items");
      expect((body.collection as { itemCount: number }).itemCount).toBe(2);
    });
  });

  describe("R1 — the tier", () => {
    it("answers 429 in the house envelope past the ceiling", async () => {
      // `authenticated-write` keyed by the ACTOR (RATE-LIMITS.md), so this
      // operator's budget is its own and no other scenario spends it.
      const actor = await asAdminWithCapability(app, ["content:manage"]);
      const { id } = await railOf(actor.cookie, 0);

      let tripped;
      for (let i = 0; i < 30; i++) {
        const res = await reorder(actor.cookie, id, {
          version: new Date(0).toISOString(),
          itemIds: [],
        });
        if (res.statusCode === 429) {
          tripped = res;
          break;
        }
      }
      expect(tripped, "the limiter never tripped within 30 requests").toBeDefined();
      expectError(tripped!, 429, "RATE_LIMITED");
      expect(tripped!.headers["retry-after"]).toBeDefined();
    });
  });
});
