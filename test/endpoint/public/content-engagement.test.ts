import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LightMyRequestResponse } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { hashAddress } = await import("../../../src/services/security/ip-address.js");
const { addressHashKey } = await import("../../../src/services/security/address-key.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");

/**
 * Public content engagement — T30.115, over HTTP.
 *
 * ## What is new here, and what deliberately is not
 *
 * The reaction RULES already have a suite: `test/integration/entry-reactions.test.ts`
 * calls `reactToEntry`, `setEntryReaction` and `clearEntryReaction` directly and
 * owns S1..S12 of M44 T44.2 — uniqueness, the concurrent recount, the locale
 * aggregation. The filter REGISTRY has one too: `test/unit/filter-registry.test.ts`
 * owns the boot guards, the composition semantics and the audience boundary.
 *
 * Neither of them makes an HTTP request. Nothing in the suite did, until this
 * file: the route table, the credential gate, the status codes, the rate limit,
 * the cache directive and the serialised envelope were all unasserted. So this
 * file tests the LAYER, not the rules, and where a rule is already owned above
 * it is referenced rather than re-asserted — two tests of one rule disagree the
 * day the rule changes.
 *
 * ## The one thing that cannot be falsified here, said out loud
 *
 * AC 7 asks for the public document to be checked "per admin-only filter by
 * name". Every filter the registry declares today is `public: true`, so that
 * loop would run over an EMPTY set and pass however broken the endpoint was.
 * The unit test faces the same wall and answers it with a stand-in filter it
 * injects into a registry of its own (`S13`, `S14`) — which is the right place
 * for it, because the mechanism is not reachable from a route.
 *
 * What IS falsifiable from out here is the other half of the same predicate:
 * `filtersFor` refuses a filter by SURFACE and by CONTENT TYPE as well as by
 * audience, and those two refusals have a non-empty set of names to enumerate.
 * S4 of the filters block enumerates all nine catalogue filters as absences,
 * and the sabotage log on the merge request shows it going red when
 * `appliesToContentType` is broken. A vacuous loop is worse than no loop; this
 * is the nearest honest thing to what AC 7 asked for.
 */

/** The catalogue's filters, by name. Pinned as MEMBERS rather than as a count. */
const CATALOGUE_FILTERS = [
  "attribute",
  "availability",
  "brand",
  "category",
  "collection_id",
  "featured",
  "on_sale",
  "price_max",
  "price_min",
  "search",
] as const;

/** The content list's filters, by name. One tree over whatever the type declares. */
const CONTENT_FILTERS = ["fields"] as const;

interface ReactionBody {
  likeCount: number;
  dislikeCount: number;
  myReaction: number;
}

interface FilterDoc {
  surface: string;
  resource: string;
  filters: { key: string; label: string; public: boolean; valueSchema: unknown; index: unknown }[];
}

describe("public content engagement", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  /**
   * A fresh remote address for every test in this file.
   *
   * The limiter's store is IN MEMORY under `NODE_ENV=test`
   * (`src/plugins/rateLimit.plugin.ts:82` only reaches for Redis outside it),
   * so its counters are not reset by `resetDatabase` and live as long as the
   * app — which `beforeAll` builds once for the whole file. Every tokenless
   * read here counts against the `public-unauthenticated` tier keyed by IP,
   * and this file makes roughly eighty requests against a ceiling of a hundred.
   *
   * That is a pass with no headroom, and the way it fails is the reason this
   * helper exists rather than a comment: the next scenario added to the file
   * spends the last of the budget and the 429 lands on a scenario NOBODY
   * touched, looking exactly like flake.
   *
   * Per TEST, not per request: `S9` asserts that two accounts on the SAME
   * address get separate buckets, which needs the address held still inside a
   * test.
   */
  let testAddress = "";
  let addressCounter = 0;
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    addressCounter += 1;
    testAddress = `10.30.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  /**
   * A content type with its engagement switches set explicitly.
   *
   * Every switch is named on every call, never spread over a default. The
   * switches are the subject of half this file, and a fixture that let one of
   * them default would make "reactions are off" and "nobody said" the same
   * state — which is exactly the distinction AC 1 turns on.
   */
  async function makeType(engagement: {
    reactions: boolean;
    negativeReactions: boolean;
  }): Promise<{ id: string; key: string }> {
    const key = `ct-${uid()}`;
    const row = await prisma.contentType.create({
      data: {
        key,
        name: key,
        kind: "COLLECTION",
        config: {
          engagement: {
            reactions: engagement.reactions,
            negativeReactions: engagement.negativeReactions,
            favourites: false,
            pinning: false,
          },
        },
      },
    });
    return { id: row.id, key: row.key };
  }

  /** A type that has never been configured at all — `config` absent, not `{}`. */
  async function makeUnconfiguredType(): Promise<{ id: string; key: string }> {
    const key = `ct-${uid()}`;
    const row = await prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
    return { id: row.id, key: row.key };
  }

  async function makeEntry(
    typeId: string,
    slug: string,
    opts: { locale?: string; status?: "PUBLISHED" | "DRAFT"; groupId?: string } = {},
  ) {
    return prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: slug,
        slug,
        urlEncode: `${slug}-${uid()}`,
        locale: opts.locale ?? "en",
        status: opts.status ?? "PUBLISHED",
        data: {},
        ...(opts.groupId ? { translationGroupId: opts.groupId } : {}),
      },
    });
  }

  const react = (
    typeKey: string,
    slug: string,
    opts: { cookie?: string; body?: unknown; query?: string } = {},
  ) =>
    app.inject({
      method: "POST",
      url: `/content/${typeKey}/${slug}/react${opts.query ?? ""}`,
      remoteAddress: testAddress,
      ...(opts.cookie ? { headers: { cookie: opts.cookie } } : {}),
      ...(opts.body === undefined ? {} : { payload: opts.body as object }),
    });

  const filters = (typeKey: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/content/${typeKey}/filters${query}`,
      remoteAddress: testAddress,
    });

  const body = <T>(res: LightMyRequestResponse): T => JSON.parse(res.body) as T;

  /** The reaction rows and the entry's cached counters, read from the database. */
  async function persisted(entryId: string) {
    const [rows, entry] = await Promise.all([
      prisma.ugcReaction.findMany({ where: { entryId }, select: { userId: true, value: true } }),
      prisma.entry.findUniqueOrThrow({
        where: { id: entryId },
        select: { likeCount: true, dislikeCount: true },
      }),
    ]);
    return { rows, entry };
  }

  /**
   * Wait for a fire-and-forget write.
   *
   * `postEntryReaction` records the abuse observation with `void … .catch()`,
   * so the row lands AFTER the response is written — a straight read right
   * after the request finds nothing and would make S5 assert the opposite of
   * what happens. Bounded, and it fails by timing out rather than by passing.
   */
  async function eventually<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 40; attempt++) {
      const value = await read();
      if (ok(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return read();
  }

  describe("POST /content/{typeKey}/{slug}/react — an account's reaction to an entry", () => {
    it("S1 — stores a like and a dislike, and the row is the authority for both", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const entry = await makeEntry(type.id, "s1");
      const user = await asUser(app);

      const up = await react(type.key, "s1", { cookie: user.cookie, body: { value: 1 } });
      expect(up.statusCode).toBe(200);
      expect(body<ReactionBody>(up)).toEqual({ likeCount: 1, dislikeCount: 0, myReaction: 1 });

      // Two DIFFERENT inputs, not one golden case: the negative branch takes a
      // different column and a different half of the recount.
      const down = await react(type.key, "s1", { cookie: user.cookie, body: { value: -1 } });
      expect(down.statusCode).toBe(200);
      expect(body<ReactionBody>(down)).toEqual({ likeCount: 0, dislikeCount: 1, myReaction: -1 });

      const after = await persisted(entry.id);
      expect(after.rows).toEqual([{ userId: user.id, value: -1 }]);
      expect(after.entry).toEqual({ likeCount: 0, dislikeCount: 1 });
    });

    it("S2 — clearing removes the row rather than storing a zero", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const entry = await makeEntry(type.id, "s2");
      const user = await asUser(app);

      await react(type.key, "s2", { cookie: user.cookie, body: { value: 1 } });
      const cleared = await react(type.key, "s2", { cookie: user.cookie, body: { value: 0 } });

      expect(cleared.statusCode).toBe(200);
      expect(body<ReactionBody>(cleared)).toEqual({
        likeCount: 0,
        dislikeCount: 0,
        myReaction: 0,
      });
      // A stored `value: 0` would produce the same body and the same counters,
      // and would then be counted by anything that asks "who reacted".
      const after = await persisted(entry.id);
      expect(after.rows).toEqual([]);
    });

    it("S3 — a type with reactions off is 404, and is INDISTINGUISHABLE from a slug that does not exist", async () => {
      const off = await makeType({ reactions: false, negativeReactions: false });
      const entry = await makeEntry(off.id, "s3");
      const user = await asUser(app);

      const refused = await react(off.key, "s3", { cookie: user.cookie, body: { value: 1 } });
      expectError(refused, 404, "NOT_FOUND");

      // The whole of AC 1. A 403 would confirm the surface exists; so would a
      // 404 whose body differed from the one an absent entry gets. The two
      // bodies are compared whole, because "both are 404" is the assertion
      // that passes while the message says which.
      const absent = await react(off.key, `no-such-${uid()}`, {
        cookie: user.cookie,
        body: { value: 1 },
      });
      expect(refused.body).toBe(absent.body);

      // And a type that was never configured behaves as one switched off.
      const bare = await makeUnconfiguredType();
      await makeEntry(bare.id, "s3");
      const never = await react(bare.key, "s3", { cookie: user.cookie, body: { value: 1 } });
      expect(never.body).toBe(absent.body);

      expect(await persisted(entry.id)).toEqual({
        rows: [],
        entry: { likeCount: 0, dislikeCount: 0 },
      });
    });

    it("S4 — a negative value on a type that offers none is a keyed 400 that writes NOTHING", async () => {
      const type = await makeType({ reactions: true, negativeReactions: false });
      const entry = await makeEntry(type.id, "s4");
      const user = await asUser(app);

      const refused = await react(type.key, "s4", { cookie: user.cookie, body: { value: -1 } });
      const envelope = expectError(refused, 400, "BAD_REQUEST");
      // Its OWN message, not the generic one. A silent clamp to zero would be a
      // 200; a shared "bad request" would be indistinguishable from a malformed
      // body, and a client could not tell the person to stop offering a
      // thumbs-down this type does not have.
      expect(String(envelope.message)).toMatch(/negative reaction/i);

      // AC 2's actual subject: the read-back. A clamp to zero looks identical
      // from the status code and leaves a row behind.
      expect(await persisted(entry.id)).toEqual({
        rows: [],
        entry: { likeCount: 0, dislikeCount: 0 },
      });

      // The refusal is COUNTED — `engagement.reaction`, threshold 50/hour. A
      // client hammering a surface that keeps saying no is what the counter is
      // for, and a refusal swallowed silently is the failure.
      // This test's own address only. The counting is fire-and-forget, so an
      // earlier test's count can land after this test's reset, under that
      // test's address; reading every row made this flaky in CI.
      const mine = hashAddress(testAddress, await addressHashKey());
      const counters = await eventually(
        () =>
          prisma.abuseCounter.findMany({
            where: { addressHash: mine },
            select: { action: true, count: true },
          }),
        (rows) => rows.length > 0,
      );
      expect(counters).toEqual([{ action: "engagement.reaction", count: 1 }]);

      // The positive value on the same type is accepted, so S4 is about the
      // NEGATIVE switch and not about the type being unusable.
      const accepted = await react(type.key, "s4", { cookie: user.cookie, body: { value: 1 } });
      expect(accepted.statusCode).toBe(200);
    });

    it("S5 — anonymous is 401 whatever the body, including no body at all", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const entry = await makeEntry(type.id, "s5");

      // D44.4: engagement is an action of an account. The credential gate runs
      // in `onRequest`, BEFORE body validation — so a caller with no token and
      // no body is told about the token, not about the body. That ordering is
      // the assertion: 400 here would leak that the surface exists and would
      // hand an anonymous caller the body schema.
      for (const payload of [{ value: 1 }, { value: 9 }, {}, undefined]) {
        const res = await react(type.key, "s5", { body: payload });
        expectError(res, 401, "UNAUTHORIZED");
      }

      const garbage = await react(type.key, "s5", {
        cookie: "access_token=garbage-not-a-token",
        body: { value: 1 },
      });
      expectError(garbage, 401, "UNAUTHORIZED");

      expect(await persisted(entry.id)).toEqual({
        rows: [],
        entry: { likeCount: 0, dislikeCount: 0 },
      });
    });

    it("S6 — the body is validated field by field, and `details.fields` names it", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      await makeEntry(type.id, "s6");
      const user = await asUser(app);

      for (const payload of [{}, { value: null }, { value: "1" }, { value: 7 }, { value: 2 }]) {
        const res = await react(type.key, "s6", { cookie: user.cookie, body: payload });
        expectValidationError(res, "value");
      }
      const extra = await react(type.key, "s6", {
        cookie: user.cookie,
        body: { value: 1, extra: 2 },
      });
      expectValidationError(extra, "extra");
    });

    it("S7 — reacting twice replaces rather than duplicates, per account", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const entry = await makeEntry(type.id, "s7");
      const [a, b] = await Promise.all([asUser(app), asUser(app)]);

      await react(type.key, "s7", { cookie: a.cookie, body: { value: 1 } });
      await react(type.key, "s7", { cookie: a.cookie, body: { value: 1 } });
      await react(type.key, "s7", { cookie: b.cookie, body: { value: 1 } });

      const after = await persisted(entry.id);
      expect(after.rows).toHaveLength(2);
      expect(after.entry).toEqual({ likeCount: 2, dislikeCount: 0 });

      // Ownership: A withdrawing does not touch B.
      const cleared = await react(type.key, "s7", { cookie: a.cookie, body: { value: 0 } });
      expect(body<ReactionBody>(cleared).likeCount).toBe(1);
      const finalState = await persisted(entry.id);
      expect(finalState.rows).toEqual([{ userId: b.id, value: 1 }]);
    });

    it("S8 — the entry's cached counters agree with the rows they summarise after concurrent writes", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const entry = await makeEntry(type.id, "s8");
      const users = await Promise.all(Array.from({ length: 8 }, () => asUser(app)));

      const responses = await Promise.all(
        users.map((u) => react(type.key, "s8", { cookie: u.cookie, body: { value: 1 } })),
      );
      expect(responses.map((r) => r.statusCode)).toEqual(Array(8).fill(200));

      // The cached-counter race the milestone exists to not repeat: under READ
      // COMMITTED eight overlapping recounts each read a snapshot missing the
      // seven uncommitted siblings, and the last writer wins with a number that
      // was never true. The assertion is the AGREEMENT, not the eight.
      const after = await persisted(entry.id);
      expect(after.rows).toHaveLength(8);
      expect(after.entry.likeCount).toBe(after.rows.filter((r) => r.value > 0).length);
      expect(after.entry.likeCount).toBe(8);

      // What a caller may NOT conclude: the totals in a response are a snapshot
      // taken mid-flight, so an early responder legitimately reports fewer than
      // eight. The entry row is the authority; the body is a courtesy.
      const reported = responses.map((r) => body<ReactionBody>(r).likeCount);
      expect(Math.max(...reported)).toBeLessThanOrEqual(8);
      expect(reported.every((n) => n >= 1)).toBe(true);
    });

    it("S9 — the per-account limit comes from the SETTING, proved by changing it", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      await makeEntry(type.id, "s9");
      await prisma.setting.upsert({
        where: { key: "engagement_reactions_per_minute" },
        update: { value: 3 },
        create: {
          key: "engagement_reactions_per_minute",
          value: 3,
          group: "engagement",
          label: "Reactions per minute",
          type: "NUMBER",
        },
      });

      const first = await asUser(app);
      const statuses: number[] = [];
      const limits: string[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await react(type.key, "s9", { cookie: first.cookie, body: { value: 1 } });
        statuses.push(res.statusCode);
        limits.push(String(res.headers["x-ratelimit-limit"]));
      }
      expect(statuses).toEqual([200, 200, 200, 429]);
      expect(limits.slice(0, 3)).toEqual(["3", "3", "3"]);
      // The 429 is the standard envelope, not a bare Fastify body.
      const tripped = await react(type.key, "s9", { cookie: first.cookie, body: { value: 1 } });
      expectError(tripped, 429, "RATE_LIMITED");
      expect(tripped.headers["retry-after"]).toBeDefined();

      // Another account on the same address is a different bucket — the key is
      // the ACTOR (D44.4), which only holds because the limiter runs after the
      // credential is resolved. A hook reordering breaks this silently.
      const second = await asUser(app);
      const other = await react(type.key, "s9", { cookie: second.cookie, body: { value: 1 } });
      expect(other.statusCode).toBe(200);

      // And now the half that makes this AC 6 rather than "there is a limit":
      // raise the setting and a fresh account gets the NEW ceiling. Four
      // requests would have been a 429 a moment ago.
      await prisma.setting.update({
        where: { key: "engagement_reactions_per_minute" },
        data: { value: 9 },
      });
      const third = await asUser(app);
      const raised: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await react(type.key, "s9", { cookie: third.cookie, body: { value: 1 } });
        raised.push(res.statusCode);
        expect(String(res.headers["x-ratelimit-limit"])).toBe("9");
      }
      expect(raised).toEqual([200, 200, 200, 200]);
    });

    it("S10 — the locale decides WHICH entry is reacted to, and sisters are separate rows", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      const group = uid();
      const en = await makeEntry(type.id, "s10", { locale: "en", groupId: group });
      const fa = await makeEntry(type.id, "s10", { locale: "fa", groupId: group });
      const faOnly = await makeEntry(type.id, "s10-fa-only", { locale: "fa" });
      const user = await asUser(app);

      await react(type.key, "s10", { cookie: user.cookie, body: { value: 1 } });
      await react(type.key, "s10", {
        cookie: user.cookie,
        body: { value: 1 },
        query: "?locale=fa",
      });
      // One person, one slug, two rows: the sisters are separate documents and
      // reacting to one is not reacting to the other. The aggregation across a
      // translation group happens on the READ (T44.1c), never on the write.
      expect((await persisted(en.id)).rows).toEqual([{ userId: user.id, value: 1 }]);
      expect((await persisted(fa.id)).rows).toEqual([{ userId: user.id, value: 1 }]);

      // A document that exists only in `fa` is a 404 at the default locale —
      // never a cross-locale swap onto whatever else answers to the slug.
      const wrongLocale = await react(type.key, "s10-fa-only", {
        cookie: user.cookie,
        body: { value: 1 },
      });
      expectError(wrongLocale, 404, "NOT_FOUND");
      const rightLocale = await react(type.key, "s10-fa-only", {
        cookie: user.cookie,
        body: { value: 1 },
        query: "?locale=fa",
      });
      expect(rightLocale.statusCode).toBe(200);
      expect((await persisted(faOnly.id)).rows).toHaveLength(1);

      // An unknown locale degrades to the default rather than 500ing.
      const unknown = await react(type.key, "s10", {
        cookie: user.cookie,
        body: { value: 1 },
        query: "?locale=zz",
      });
      expect(unknown.statusCode).toBe(200);
    });

    it("S11 — a draft, an unknown slug and an unknown type are one answer", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      await makeEntry(type.id, "s11-draft", { status: "DRAFT" });
      const user = await asUser(app);

      const draft = await react(type.key, "s11-draft", { cookie: user.cookie, body: { value: 1 } });
      const unknownSlug = await react(type.key, `nope-${uid()}`, {
        cookie: user.cookie,
        body: { value: 1 },
      });
      const unknownType = await react(`nope-${uid()}`, "s11-draft", {
        cookie: user.cookie,
        body: { value: 1 },
      });

      for (const res of [draft, unknownSlug, unknownType]) expectError(res, 404, "NOT_FOUND");
      expect(unknownSlug.body).toBe(draft.body);
      expect(unknownType.body).toBe(draft.body);
    });

    it("S12 — the response carries counts and nothing about who cast them", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      await makeEntry(type.id, "s12");
      const user = await asUser(app);

      const res = await react(type.key, "s12", { cookie: user.cookie, body: { value: 1 } });
      const payload = body<ReactionBody>(res);
      // The KEY SET, not a search for a string: a leaked `userId` alongside the
      // counts is invisible to a `toContain` over the body of a small object.
      expect(Object.keys(payload).sort()).toEqual(["dislikeCount", "likeCount", "myReaction"]);
      expectNoPii(payload);
      expect(res.body).not.toContain(user.id);
      expect(res.body).not.toContain(user.email);

      // A write is never cacheable, whatever the router's default is.
      expect(String(res.headers["cache-control"])).toContain("no-store");
    });

    it("S13 — a signed-in read carries `mine`, an anonymous one does not, and the directives differ", async () => {
      const type = await makeType({ reactions: true, negativeReactions: true });
      await makeEntry(type.id, "s13");
      const user = await asUser(app);
      await react(type.key, "s13", { cookie: user.cookie, body: { value: 1 } });

      const read = (cookie?: string) =>
        app.inject({
          method: "GET",
          url: `/content/${type.key}/s13`,
          remoteAddress: testAddress,
          ...(cookie ? { headers: { cookie } } : {}),
        });

      const anon = await read();
      const anonEngagement = body<{
        engagement: { reactions: { mine: number | null; up: { thisLocale: number } } };
      }>(anon).engagement;
      expect(anonEngagement.reactions.mine).toBeNull();
      expect(anonEngagement.reactions.up.thisLocale).toBe(1);
      expect(anon.headers["cache-control"]).toBe("public, max-age=60");

      const mine = await read(user.cookie);
      const myEngagement = body<{ engagement: { reactions: { mine: number | null } } }>(
        mine,
      ).engagement;
      // `null` and `0` are different answers — "we do not know you" against
      // "you have not reacted" — and a toggle needs both.
      expect(myEngagement.reactions.mine).toBe(1);
      expect(String(mine.headers["cache-control"])).toContain("private");
      expect(String(mine.headers["cache-control"])).toContain("no-store");

      // 🔴 #928's matching half, asserted on the ANONYMOUS copy — the one a
      // shared cache actually stores. The personalised body is `no-store` and
      // is never stored, so varying only that branch would look like a repair
      // and change nothing.
      const anonVary = String(anon.headers["vary"]).toLowerCase();
      expect(anonVary).toContain("cookie");
      expect(anonVary).toContain("accept-language");
    });
  });

  describe("GET /content/{typeKey}/filters — what this list can be filtered by", () => {
    it("S1 — two surfaces, two documents", async () => {
      const type = await makeType({ reactions: false, negativeReactions: false });

      const byDefault = await filters(type.key);
      expect(byDefault.statusCode).toBe(200);
      const defaulted = body<FilterDoc>(byDefault);
      expect(defaulted.surface).toBe("content_list");
      expect(defaulted.resource).toBe(type.key);
      expect(defaulted.filters.map((f) => f.key)).toEqual([...CONTENT_FILTERS]);

      // The catalogue is a DIFFERENT surface, and asking for it is how a
      // storefront gets the shop's filters — `product` is not the default even
      // for the product type.
      const catalogue = await filters("product", "?surface=catalog_list");
      expect(catalogue.statusCode).toBe(200);
      const shop = body<FilterDoc>(catalogue);
      expect(shop.surface).toBe("catalog_list");
      expect(shop.resource).toBe("product");
      expect(shop.filters.map((f) => f.key).sort()).toEqual([...CATALOGUE_FILTERS]);
    });

    it("S2 — the envelope is M35 T35.3's, key for key", async () => {
      const res = await filters("product", "?surface=catalog_list");
      const doc = body<FilterDoc>(res);

      // A client reads one shape for a resource's fields and for a list's
      // filters. Asserting the key SET rather than the presence of a few keys
      // is what makes an added field a decision rather than a surprise.
      expect(Object.keys(doc).sort()).toEqual(["filters", "resource", "surface"]);
      expect(doc.filters.length).toBeGreaterThan(0);
      for (const filter of doc.filters) {
        expect(Object.keys(filter).sort(), `descriptor for ${filter.key}`).toEqual([
          "index",
          "key",
          "label",
          "public",
          "valueSchema",
        ]);
        expect(filter.label.trim().length).toBeGreaterThan(0);
        expect(filter.valueSchema).toBeTypeOf("object");
        // Every filter says how it is served: an index by name, or a bound.
        const index = filter.index as { indexed: boolean; name?: string; maxRows?: number };
        if (index.indexed) expect(index.name).toBeTruthy();
        else expect(index.maxRows).toBeGreaterThan(0);
      }
    });

    it("S3 — every filter the public document names declares itself public", async () => {
      for (const [typeKey, query, expected] of [
        ["product", "?surface=catalog_list", [...CATALOGUE_FILTERS]],
        ["product", "", [...CONTENT_FILTERS]],
      ] as const) {
        const doc = body<FilterDoc>(await filters(typeKey, query));
        // Per name, not a spot check: `every` over an empty list is true, and
        // the pinned set is what stops the list being empty or extended.
        expect(doc.filters.map((f) => f.key).sort()).toEqual([...expected].sort());
        for (const filter of doc.filters) {
          expect(filter.public, `${filter.key} reached a public caller`).toBe(true);
        }
      }
    });

    it("S4 — a filter that does not belong to this surface or this type is ABSENT, per name", async () => {
      const other = await makeType({ reactions: false, negativeReactions: false });

      // The catalogue's ten are declared for `catalog_list` and for the
      // `product` type. Both refusals are enumerated, because one leaking is
      // the whole failure and a spot check would pass while eight others did.
      const wrongSurface = body<FilterDoc>(await filters("product", "")).filters.map((f) => f.key);
      const wrongType = body<FilterDoc>(
        await filters(other.key, "?surface=catalog_list"),
      ).filters.map((f) => f.key);

      for (const name of CATALOGUE_FILTERS) {
        expect(wrongSurface, `${name} leaked onto the content list`).not.toContain(name);
        expect(wrongType, `${name} leaked onto a non-product type`).not.toContain(name);
      }
      // An empty document rather than a refusal: the surface is one this caller
      // may ask about, and this type simply contributes nothing to it.
      expect(wrongType).toEqual([]);
    });

    it("S5 — a surface a public caller may not ask about is REFUSED, indistinguishably from one that does not exist", async () => {
      const panel = await filters("product", "?surface=admin_entries");
      const nonsense = await filters("product", "?surface=not-a-surface");

      expectError(panel, 400, "BAD_REQUEST");
      expectError(nonsense, 400, "BAD_REQUEST");

      // AC 8. An empty list would answer 200 and confirm the surface exists; so
      // would a refusal whose SHAPE differed from the one an invented surface
      // gets. Compared with the echoed name normalised away, because the
      // message quotes what the caller sent. That identity must survive the
      // fix for #962, which corrects the message this refusal borrows.
      const shapeOf = (res: LightMyRequestResponse, surface: string) =>
        res.body.split(surface).join("<surface>");
      expect(shapeOf(panel, "admin_entries")).toBe(shapeOf(nonsense, "not-a-surface"));
    });

    it("S6 — the route enumerates no filter: the registry is the only source", async () => {
      // AC 9, and the only way to assert "with no route change" without
      // changing the route: the nine reach the document, and the route file
      // does not mention one of them. A hard-coded list in the route would
      // still serve them and would still pass every assertion above.
      const served = body<FilterDoc>(await filters("product", "?surface=catalog_list")).filters.map(
        (f) => f.key,
      );
      expect(served.sort()).toEqual([...CATALOGUE_FILTERS]);

      const routeSource = readFileSync(
        join(import.meta.dirname, "../../../src/routes/content/content.routes.ts"),
        "utf8",
      );
      const controllerSource = readFileSync(
        join(import.meta.dirname, "../../../src/controllers/content/content-public.controller.ts"),
        "utf8",
      );
      for (const name of CATALOGUE_FILTERS) {
        expect(routeSource, `the route names the filter ${name}`).not.toContain(`"${name}"`);
        expect(controllerSource, `the controller names the filter ${name}`).not.toContain(
          `"${name}"`,
        );
      }
    });

    it("S7 — the querystring is closed, and an empty surface is the default rather than an error", async () => {
      const unknownField = await filters("product", "?bogus=1");
      expectValidationError(unknownField, "bogus");

      // `?surface=` is an empty string, which `resolveSurface` treats as "not
      // asked" rather than as an invalid surface. Written down because it is a
      // decision a reader would otherwise have to find in a truthiness check.
      const empty = body<FilterDoc>(await filters("product", "?surface="));
      expect(empty.surface).toBe("content_list");
    });

    it("S8 — the protocol locale is accepted and answered, and does not change the document", async () => {
      const en = await filters("product", "?surface=catalog_list");
      const fa = await filters("product", "?surface=catalog_list&locale=fa");

      expect(fa.statusCode).toBe(200);
      expect(fa.headers["content-language"]).toBe("fa");
      // Labels are not translated today — the document is the same in both
      // locales, and a client rendering a Persian panel gets English labels.
      // Asserted as it behaves so the day they are translated is a decision.
      expect(body<FilterDoc>(fa)).toEqual(body<FilterDoc>(en));
    });

    it("S9 — an unknown content type is answered, and the key it echoes is bounded (#961)", async () => {
      const invented = `no-such-type-${uid()}`;
      const res = await filters(invented);

      // Answering is the DELIBERATE half and it is now written into the route's
      // own description: this endpoint describes a SURFACE, and staying silent
      // about which content types exist is what stops it being an enumeration
      // oracle for the type list. 🔴 What was wrong was the `404` beside it —
      // declared in the response schema with no code path that could produce
      // one, because the handler never resolves the type. A client built a
      // branch it could never exercise. The 404 is gone.
      expect(res.statusCode).toBe(200);
      expect(body<FilterDoc>(res).resource).toBe(invented);
      expect(body<FilterDoc>(res).filters.map((f) => f.key)).toEqual([...CONTENT_FILTERS]);
      expectNoPii(body(res));

      // The other half of #961: `resource` is the caller's own input reflected
      // into a cached document, so the input carries the content type key's own
      // bound rather than `minLength: 1`. A key that could never name a type is
      // a 400, which this route already declared.
      expectValidationError(await filters("Not A Key"), "typeKey");
      expectValidationError(await filters("x".repeat(121)), "typeKey");

      // 🔴 And the absence itself, asserted where a client would read it. An
      // unemittable status cannot be observed by calling the endpoint — that is
      // the whole difficulty of #961's family — so the assertion is against the
      // generated contract, which is the artefact the declaration exists for.
      const spec = JSON.parse(
        readFileSync(join(import.meta.dirname, "../../../docs/endpoints/openapi.json"), "utf8"),
      ) as { paths: Record<string, { get: { responses: Record<string, unknown> } }> };
      const declared = Object.keys(spec.paths["/content/{typeKey}/filters"]!.get.responses);
      // 429 is declared on every operation that has a rate-limit tier (#91).
      expect(declared.sort()).toEqual(["200", "400", "429"]);
    });

    it("S10 — an entry whose slug is `filters` is shadowed, which is why the name is reserved (#959)", async () => {
      const type = await makeType({ reactions: false, negativeReactions: false });
      // Written straight to the database, because the admin writer now refuses
      // this slug — `test/endpoint/admin/entries.test.ts` S6b owns that refusal.
      // The shadowing itself is unchanged and cannot be fixed in the router:
      // Fastify preferring the static segment is what makes this route
      // reachable at all. So the rule lives at the write, and this scenario is
      // the reason it has to.
      const entry = await makeEntry(type.id, "filters");

      const res = await filters(type.key);
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(entry.id);
      expect(body<FilterDoc>(res).surface).toBe("content_list");

      // The entry is still readable by its url-key, which is what makes this a
      // routing defect rather than a lost document.
      const byUrl = await app.inject({
        method: "GET",
        url: `/content/${type.key}/by-url/${entry.urlEncode}`,
        remoteAddress: testAddress,
      });
      expect(byUrl.statusCode).toBe(200);
      expect(byUrl.body).toContain(entry.id);
    });

    it("S11 — the document is public, tokenless and cacheable", async () => {
      const res = await filters("product", "?surface=catalog_list");
      expect(res.statusCode).toBe(200);
      expect(res.headers["cache-control"]).toBe("public, max-age=60");
      expect(res.headers["set-cookie"]).toBeUndefined();
      expectNoPii(body(res));

      // A signed-in caller gets the same filters and the private directive,
      // because the router varies its directive on the credential rather than
      // on whether this particular body used it.
      const user = await asUser(app);
      const asSignedIn = await app.inject({
        method: "GET",
        url: `/content/product/filters?surface=catalog_list`,
        remoteAddress: testAddress,
        headers: { cookie: user.cookie },
      });
      expect(body<FilterDoc>(asSignedIn)).toEqual(body<FilterDoc>(res));
      expect(String(asSignedIn.headers["cache-control"])).toContain("no-store");
    });
  });
});
