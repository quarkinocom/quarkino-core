import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

import { buildApp } from "../../../src/app.js";
import { prisma, resetDatabase } from "../../helpers/db.js";
import { asUser } from "../../helpers/actors.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { expectGone, expectPersisted, expectRowCount } from "../../helpers/round-trip.js";
import { MAX_SAVED_SEARCHES_PER_USER } from "../../../src/services/content/saved-search.service.js";

/**
 * A visitor's saved searches — endpoint QA (M30 T30.202, issue #800).
 *
 * ## What this file adds to `test/integration/saved-searches.test.ts`
 *
 * The feature already has a suite, written with it (M66 T66.4), and it is a
 * good one: it moves the world between the save and the run, which is the only
 * way AC1 gets examined at all. It is referenced from the scenario documents
 * rather than copied, per the audit rule — two tests of one rule disagree the
 * day the rule changes.
 *
 * What it does not do is exercise the endpoints AS endpoints: no envelope is
 * asserted, no `details.fields`, no 401 on the two routes that take an id, no
 * absence check over the body, and — the one that matters — **every scenario in
 * it saves `filters: {}`**. Nine tests pass over a feature that cannot filter
 * (#933), because none of them ever stores a predicate.
 *
 * 🔴 That is the shape worth carrying out of this bundle: a suite can be
 * thorough about the mechanism around a value and never once supply the value.
 */

const TYPE = "journal";
const OTHER_TYPE = "note";

describe("saved searches", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    const category = await prisma.contentFieldDefinition.create({
      data: { key: "category", label: "Category", type: "TEXT" },
    });
    const journal = await prisma.contentType.create({
      data: {
        key: TYPE,
        name: "Journal",
        kind: "COLLECTION",
        isRoutable: true,
        fields: { create: [{ fieldId: category.id, sortOrder: 0 }] },
      },
    });
    await prisma.contentType.create({
      data: { key: OTHER_TYPE, name: "Note", kind: "COLLECTION", isRoutable: true },
    });
    await publish(journal.id, "bag-1", "bags");
    await publish(journal.id, "bag-2", "bags");
    await publish(journal.id, "shoe-1", "shoes");
  });

  const publish = (contentTypeId: string, slug: string, category: string, published = true) =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        urlEncode: slug,
        locale: "en",
        status: published ? "PUBLISHED" : "DRAFT",
        publishedAt: published ? new Date() : null,
        data: { category },
      },
    });

  const typeId = async (key: string) =>
    (await prisma.contentType.findUniqueOrThrow({ where: { key } })).id;

  // --- the four routes, once ------------------------------------------------

  const list = (cookie?: string) =>
    app.inject({ method: "GET", url: "/me/saved-searches", ...headers(cookie) });

  const save = (cookie: string | undefined, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/me/saved-searches",
      ...headers(cookie),
      payload: payload as Record<string, unknown>,
    });

  const run = (cookie: string | undefined, id: string, query = "") =>
    app.inject({ method: "GET", url: `/me/saved-searches/${id}/run${query}`, ...headers(cookie) });

  const forget = (cookie: string | undefined, id: string) =>
    app.inject({ method: "DELETE", url: `/me/saved-searches/${id}`, ...headers(cookie) });

  const headers = (cookie?: string) => (cookie ? { headers: { cookie } } : {});

  const A_SEARCH = { name: "Everything in the journal", typeKey: TYPE, filters: {} };

  /** Save one and return its id, failing loudly rather than reading `.id` of undefined. */
  const saveOk = async (cookie: string, payload: unknown = A_SEARCH): Promise<string> => {
    const res = await save(cookie, payload);
    expect(res.statusCode, `save failed: ${res.body.slice(0, 200)}`).toBe(200);
    return res.json().data.id as string;
  };

  /** A row written straight to the table — a search kept before the world moved. */
  const keptEarlier = async (userId: string, name: string, filters: unknown) =>
    prisma.savedSearch.create({
      data: { userId, name, typeKey: TYPE, filters: filters as object },
    });

  const codeOf = (res: LightMyRequestResponse) => res.json().error.code as string;

  // =========================================================================

  describe("GET /me/saved-searches/ — the questions this visitor kept", () => {
    it("S1 200 — returns them newest first, with the limit a client needs before it refuses", async () => {
      const { cookie } = await asUser(app);
      await saveOk(cookie, { ...A_SEARCH, name: "Older" });
      await saveOk(cookie, { ...A_SEARCH, name: "Newer" });

      const res = await list(cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data.map((s: { name: string }) => s.name)).toEqual(["Newer", "Older"]);
      // Published so a client can say "24 of 25" rather than discovering the
      // ceiling by being refused at it.
      expect(body.limit).toBe(MAX_SAVED_SEARCHES_PER_USER);
      expect(Object.keys(body.data[0]).sort()).toEqual([
        "createdAt",
        "filters",
        "id",
        "name",
        "typeKey",
        "updatedAt",
      ]);
    });

    it("S2 200 — nothing kept is an empty list and the limit, not a 404", async () => {
      const { cookie } = await asUser(app);
      expect((await list(cookie)).json()).toEqual({
        data: [],
        limit: MAX_SAVED_SEARCHES_PER_USER,
      });
    });

    it("S3 401 — no session, and a garbage session", async () => {
      expectError(await list(), 401, "UNAUTHORIZED");
      expectError(await list("access_token=not-a-token"), 401, "UNAUTHORIZED");
    });

    it("S4 200 — one visitor's list never contains another's, with two real accounts", async () => {
      const mine = await asUser(app);
      const theirs = await asUser(app);
      await saveOk(theirs.cookie, { ...A_SEARCH, name: "SOMEBODY-ELSES-QUESTION" });
      await saveOk(mine.cookie, { ...A_SEARCH, name: "Mine" });

      const res = await list(mine.cookie);
      expect(res.json().data).toHaveLength(1);
      // Over the whole serialised body: a name is free text, so a leak would
      // arrive as a value rather than as a key an equality check would notice.
      expect(res.body).not.toContain("SOMEBODY-ELSES-QUESTION");
    });

    it("S5 200 — the row's owner is not in the body, and the response schema is what holds that", async () => {
      const { cookie, id: userId } = await asUser(app);
      await saveOk(cookie);

      const res = await list(cookie);
      // 🔴 The service returns the Prisma row whole — `userId` included — and
      // the only thing removing it is `savedSearchListSchema` declaring the six
      // properties it declares. This assertion tests the SCHEMA, not the
      // mapper, and the sabotage that reddens it is a schema sabotage. On a
      // response declaring `additionalProperties: true` the identical
      // assertion would be testing the mapper instead; nothing in the test
      // says which one you have written.
      expect(res.body).not.toContain(userId);
      expect(res.body).not.toContain("userId");
      expectNoPii(res.json());
    });

    it("S6 200 — the whole ceiling fits in one response; there is no page two", async () => {
      const { cookie, id: userId } = await asUser(app);
      await prisma.savedSearch.createMany({
        data: Array.from({ length: MAX_SAVED_SEARCHES_PER_USER }, (_, i) => ({
          userId,
          name: `Kept ${i}`,
          typeKey: TYPE,
          filters: {},
        })),
      });
      // The limit is what makes this list finite rather than a cursor, which is
      // why it is exempt from the pagination contract — being offered page two
      // of your own twenty-five searches is worse than being shown them.
      expect((await list(cookie)).json().data).toHaveLength(MAX_SAVED_SEARCHES_PER_USER);
    });
  });

  // =========================================================================

  describe("POST /me/saved-searches/ — keep a question", () => {
    it("S1 200 — keeps one, and the row carries the caller as its owner", async () => {
      const { cookie, id: userId } = await asUser(app);
      const res = await save(cookie, A_SEARCH);

      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "savedSearch",
        { id: res.json().data.id },
        {
          userId,
          name: A_SEARCH.name,
          typeKey: TYPE,
          filters: {},
        },
      );
    });

    it("S2 200 — a second, different question against a different type", async () => {
      const { cookie } = await asUser(app);
      await saveOk(cookie, A_SEARCH);
      await saveOk(cookie, { name: "Notes", typeKey: OTHER_TYPE, filters: {} });

      expect((await list(cookie)).json().data.map((s: { typeKey: string }) => s.typeKey)).toEqual([
        OTHER_TYPE,
        TYPE,
      ]);
    });

    it("S3 200 — the same name twice updates the one row rather than collecting two", async () => {
      const { cookie, id: userId } = await asUser(app);
      const first = await saveOk(cookie, A_SEARCH);
      const second = await saveOk(cookie, { ...A_SEARCH, typeKey: OTHER_TYPE });

      expect(second).toBe(first);
      await expectRowCount("savedSearch", { userId }, 1);
      await expectPersisted("savedSearch", { id: first }, { typeKey: OTHER_TYPE });
    });

    it("S4 200 — the name is trimmed, and the trimmed name is what identity means", async () => {
      const { cookie, id: userId } = await asUser(app);
      const padded = await saveOk(cookie, { ...A_SEARCH, name: "  Recent bags  " });
      await expectPersisted("savedSearch", { id: padded }, { name: "Recent bags" });

      // Saving the untrimmed form again must not create a second row: the
      // uniqueness key is (userId, trimmed name), and a client that pads its
      // input would otherwise fill the visitor's ceiling with duplicates.
      const again = await saveOk(cookie, { ...A_SEARCH, name: "Recent bags" });
      expect(again).toBe(padded);
      await expectRowCount("savedSearch", { userId }, 1);
    });

    it("S5 400 — a name of nothing but spaces passes the schema and the service refuses it", async () => {
      const { cookie } = await asUser(app);
      // 🔴 `minLength: 1` sees three characters here. The emptiness only exists
      // after the trim, so the refusal has to come from the service — and it
      // is a keyed domain error rather than a schema one, which is why this
      // scenario asserts the code rather than `details.fields`.
      expectError(await save(cookie, { ...A_SEARCH, name: "   " }), 400, "BAD_REQUEST");
    });

    it("S6 400 — the malformed shapes, each naming the field it refused", async () => {
      const { cookie } = await asUser(app);
      expectValidationError(await save(cookie, { ...A_SEARCH, name: "" }), "name");
      expectValidationError(await save(cookie, { ...A_SEARCH, name: "x".repeat(81) }), "name");
      expectValidationError(await save(cookie, { name: "No type", filters: {} }), "typeKey");
      expectValidationError(await save(cookie, { name: "No filters", typeKey: TYPE }), "filters");
    });

    it("S7 400 — a raw query string where the structured filters belong", async () => {
      const { cookie } = await asUser(app);
      // AC5. A stored query string is a stored parser: re-interpreted by
      // whatever the code does the day it is read, which is how a saved search
      // silently starts meaning something else.
      expectValidationError(await save(cookie, { ...A_SEARCH, filters: "price<100" }), "filters");
      expectValidationError(await save(cookie, { ...A_SEARCH, filters: [] }), "filters");
    });

    it("S8 400 — an undeclared property is refused rather than stored and forgotten", async () => {
      const { cookie } = await asUser(app);
      expectError(
        await save(cookie, { ...A_SEARCH, schedule: "daily" }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("S9 404 — a content type that does not exist", async () => {
      const { cookie } = await asUser(app);
      expectError(await save(cookie, { ...A_SEARCH, typeKey: "no-such-type" }), 404, "NOT_FOUND");
    });

    it("S10 400 — a filter that is not in today's registry, named in the refusal", async () => {
      const { cookie } = await asUser(app);
      const res = await save(cookie, { ...A_SEARCH, filters: { retiredFilter: "x" } });
      expectError(res, 400, "BAD_REQUEST");
      // Named, so the visitor can act on it. An opaque 400 on a stored question
      // leaves them with a search they cannot repair.
      expect(res.body).toContain("retiredFilter");
    });

    it("S11 409 — past the ceiling, which says what the ceiling is; editing at it still works", async () => {
      const { cookie, id: userId } = await asUser(app);
      await prisma.savedSearch.createMany({
        data: Array.from({ length: MAX_SAVED_SEARCHES_PER_USER }, (_, i) => ({
          userId,
          name: `Kept ${i}`,
          typeKey: TYPE,
          filters: {},
        })),
      });

      const overflow = await save(cookie, { ...A_SEARCH, name: "One too many" });
      expectError(overflow, 409, "CONFLICT");
      expect(overflow.body).toContain(String(MAX_SAVED_SEARCHES_PER_USER));

      // The ceiling is on how many are KEPT, not on editing them. A visitor at
      // the limit who cannot fix a search they already have is stuck with it.
      expect((await save(cookie, { ...A_SEARCH, name: "Kept 0" })).statusCode).toBe(200);
      await expectRowCount("savedSearch", { userId }, MAX_SAVED_SEARCHES_PER_USER);
    });

    it("S12 200 — two visitors may keep the same name; uniqueness is per account", async () => {
      const mine = await asUser(app);
      const theirs = await asUser(app);
      const a = await saveOk(mine.cookie, { ...A_SEARCH, name: "Bags" });
      const b = await saveOk(theirs.cookie, { ...A_SEARCH, name: "Bags" });

      // Two rows, not an upsert across accounts — the unique key is
      // (userId, name), and getting that wrong would let one visitor overwrite
      // another's saved search by guessing its name.
      expect(b).not.toBe(a);
      await expectPersisted("savedSearch", { id: a }, { userId: mine.id });
      await expectPersisted("savedSearch", { id: b }, { userId: theirs.id });
    });

    it("S13 401 — no session, whatever the body says", async () => {
      // The guard runs in `onRequest`, ahead of schema validation (#78), so a
      // malformed body from an anonymous caller is still a 401 — and carries no
      // `details.fields`, which would tell an anonymous caller what the schema
      // wants.
      const res = await save(undefined, { nonsense: true });
      expectError(res, 401, "UNAUTHORIZED");
      expect(res.json().error.details?.fields).toBeUndefined();
      expectError(await save("access_token=not-a-token", A_SEARCH), 401, "UNAUTHORIZED");
      await expectRowCount("savedSearch", {}, 0);
    });

    it("S14 200 — the response carries the six declared fields and not the owner", async () => {
      const { cookie, id: userId } = await asUser(app);
      const res = await save(cookie, A_SEARCH);
      expect(Object.keys(res.json().data).sort()).toEqual([
        "createdAt",
        "filters",
        "id",
        "name",
        "typeKey",
        "updatedAt",
      ]);
      expect(res.body).not.toContain(userId);
    });

    it("S15 200 — a field predicate is kept and read back (#933 AC1)", async () => {
      // `saveSearch` compiled the filters without ever establishing the field
      // allow-list — it lived in module state that only the public list path
      // entered — so the set was empty and every field key came back
      // "unknown". This is what the endpoint is for, and it was the first
      // thing to go green.
      const { cookie } = await asUser(app);
      const tree = { field: "category", op: "eq", value: "bags" };
      const id = await saveOk(cookie, { ...A_SEARCH, filters: { fields: tree } });
      await expectPersisted("savedSearch", { id }, { filters: { fields: tree } });
    });
  });

  // =========================================================================

  describe("DELETE /me/saved-searches/{id} — forget one", () => {
    it("S1 204 — the row is gone for good and the list no longer shows it", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);

      const res = await forget(cookie, id);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      await expectGone("savedSearch", { id });
      expect((await list(cookie)).json().data).toHaveLength(0);
    });

    it("S2 404 — forgetting it twice; the second is refused, not silently accepted", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expect((await forget(cookie, id)).statusCode).toBe(204);
      expectError(await forget(cookie, id), 404, "NOT_FOUND");
    });

    it("S3 404 — an id that never existed, in the standard envelope", async () => {
      const { cookie } = await asUser(app);
      expectError(await forget(cookie, "cmtaaaaaaaaaaaaaaaaaaaaaa"), 404, "NOT_FOUND");
      // Not a 500: the id is a free-form string, and a shape the database has
      // never seen must be an answer rather than a crash.
      expectError(await forget(cookie, "../../etc/passwd"), 404, "NOT_FOUND");
    });

    it("S4 404 — another visitor's id, indistinguishable from one that does not exist", async () => {
      const mine = await asUser(app);
      const theirs = await asUser(app);
      const theirId = await saveOk(theirs.cookie);

      const stranger = await forget(mine.cookie, theirId);
      const absent = await forget(mine.cookie, "cmtaaaaaaaaaaaaaaaaaaaaaa");
      // 🔒 The narrowing is in the WHERE rather than a check afterwards, so
      // "this exists but is not yours" is not a sentence this endpoint can say.
      // Both halves have to match: a 404 whose CODE or message differed would
      // still be an enumeration oracle.
      expect([stranger.statusCode, codeOf(stranger)]).toEqual([absent.statusCode, codeOf(absent)]);
      expect(stranger.json().error.message).toBe(absent.json().error.message);
      // …and the refusal really was a refusal.
      await expectPersisted("savedSearch", { id: theirId }, { userId: theirs.id });
    });

    it("S5 401 — no session, and a garbage session", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expectError(await forget(undefined, id), 401, "UNAUTHORIZED");
      expectError(await forget("access_token=not-a-token", id), 401, "UNAUTHORIZED");
      await expectPersisted("savedSearch", { id }, {});
    });
  });

  // =========================================================================

  describe("GET /me/saved-searches/{id}/run — answer it, now", () => {
    it("S1 200 — the kept question against today's content", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);

      const res = await run(cookie, id);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(3);
      expect(body.page).toBe(1);
      expect(body.entries.map((e: { slug: string }) => e.slug).sort()).toEqual([
        "bag-1",
        "bag-2",
        "shoe-1",
      ]);
      expectNoPii(body);
    });

    it("S2 200 — it pages, and page two is a different slice of the same question", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);

      const first = (await run(cookie, id, "?page=1&pageSize=2")).json();
      const second = (await run(cookie, id, "?page=2&pageSize=2")).json();
      expect(first.entries).toHaveLength(2);
      expect(second.entries).toHaveLength(1);
      expect(second.total).toBe(3);
      const slugs = [...first.entries, ...second.entries].map((e: { slug: string }) => e.slug);
      expect(new Set(slugs).size).toBe(3);
    });

    it("S3 200 — a page past the end is empty, and still says how many there are", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      const res = (await run(cookie, id, "?page=99&pageSize=20")).json();
      expect(res.entries).toEqual([]);
      expect(res.total).toBe(3);
    });

    it("S4 400 — the paging bounds", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expectValidationError(await run(cookie, id, "?page=0"), "page");
      expectValidationError(await run(cookie, id, "?pageSize=101"), "pageSize");
    });

    it("S5 400 — there is no second vocabulary at the moment of running", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      // 🔴 The narrowing lives INSIDE the saved search. A query parameter that
      // could filter here would be a way to modify a stored question as it
      // runs, which is exactly what "re-authorised at execution" must not
      // become — so the querystring is closed and an extra key is refused.
      expectError(await run(cookie, id, "?filter=%7B%7D"), 400, "REQUEST_VALIDATION");
    });

    it("S6 200 — 🔴 an entry unpublished BETWEEN the save and the run is gone from the answer", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expect((await run(cookie, id)).json().total).toBe(3);

      await prisma.entry.updateMany({ where: { slug: "shoe-1" }, data: { status: "DRAFT" } });

      const after = (await run(cookie, id)).json();
      expect(after.total).toBe(2);
      expect(after.entries.map((e: { slug: string }) => e.slug)).not.toContain("shoe-1");
    });

    it("S7 200 — 🔴 an entry published AFTER the save appears; there is no cached result set", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expect((await run(cookie, id)).json().total).toBe(3);

      // The direction a snapshot would also get right is the one above: a cache
      // rebuilt on every read looks identical to no cache when things only ever
      // disappear. Something ARRIVING is what tells them apart.
      await publish(await typeId(TYPE), "bag-3", "bags");

      const after = (await run(cookie, id)).json();
      expect(after.total).toBe(4);
      expect(after.entries.map((e: { slug: string }) => e.slug)).toContain("bag-3");
    });

    it("S8 404 — 🔴 the content type is retired between the save and the run", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);

      await prisma.entry.deleteMany({ where: { contentTypeId: await typeId(TYPE) } });
      await prisma.contentType.delete({ where: { key: TYPE } });

      // A stored question about something that no longer exists is a 404 in the
      // standard envelope, never a 500 — the row survives its subject.
      expectError(await run(cookie, id), 404, "NOT_FOUND");
    });

    it("S14 400 — 🔴 AC4: a field the type has since DROPPED is refused by name, not widened", async () => {
      // The case the allow-list repair creates. A predicate on `category` is
      // legal at save; if an operator later removes that field from the type,
      // the key genuinely leaves the vocabulary and the run must say which one
      // went — never drop the clause.
      //
      // Dropping is the failure this whole surface is built against: a search
      // saved as "bags only" that quietly starts answering everything looks
      // like it worked. The refusal names the field, so the visitor can see
      // what changed.
      const { cookie, id: userId } = await asUser(app);
      const stale = await keptEarlier(userId, "Saved while category existed", {
        fields: { field: "category", op: "eq", value: "bags" },
      });

      // Before: it runs and narrows.
      const before = (await run(cookie, stale.id)).json();
      expect(before.total).toBe(2);

      // The operator retires the field from the type.
      await prisma.contentTypeField.deleteMany({
        where: { contentTypeId: await typeId(TYPE) },
      });

      const after = await run(cookie, stale.id);
      expectError(after, 400, "BAD_REQUEST");
      expect(after.body, "the refusal must name the field that went away").toContain("category");
      // 🔴 And it is a refusal rather than a widening: three entries exist.
      expect(after.body).not.toContain("bag-1");
    });

    it("S16 400 — 🔒 AC6: a saved search cannot name another type's field", async () => {
      // The security question hiding inside the defect. While the allow-list
      // was the empty set, EVERY key was refused, so this looked safe and was
      // simply broken — a set that refuses everything is indistinguishable
      // from a set that refuses the right things.
      //
      // Now the set is real, so it has to be the right one: derived from THIS
      // type's declared fields, per content type.
      const { cookie, id: userId } = await asUser(app);
      const secret = await prisma.contentFieldDefinition.create({
        data: { key: "internal_note", label: "Internal note", type: "TEXT" },
      });
      await prisma.contentTypeField.create({
        data: { contentTypeId: await typeId(OTHER_TYPE), fieldId: secret.id, sortOrder: 0 },
      });

      // Saved against `journal`, naming a field only `note` declares.
      const crossed = await keptEarlier(userId, "Somebody else's field", {
        fields: { field: "internal_note", op: "eq", value: "x" },
      });
      const res = await run(cookie, crossed.id);
      expectError(res, 400, "BAD_REQUEST");
      expect(res.body).toContain("internal_note");

      // And the save-time guard refuses it too, so it cannot be stored in that
      // state through the API in the first place.
      const saved = await save(cookie, {
        name: "Try it at the door",
        typeKey: TYPE,
        filters: { fields: { field: "internal_note", op: "eq", value: "x" } },
      });
      expectError(saved, 400, "BAD_REQUEST");
    });

    it("S9 400 — 🔴 a filter retired since the save REFUSES, naming it, rather than widening", async () => {
      const { cookie, id: userId } = await asUser(app);
      const stale = await keptEarlier(userId, "Saved in March", { retiredFilter: "value" });

      const res = await run(cookie, stale.id);
      expectError(res, 400, "BAD_REQUEST");
      expect(res.body).toContain("retiredFilter");
      // 🔴 The assertion that makes this scenario about widening rather than
      // about a 400: dropping the clause would have answered 200 with all three
      // entries — the query silently returning more than it was saved to. The
      // comparison is with the same search minus the stale key.
      const clean = await keptEarlier(userId, "The same question, repaired", {});
      expect((await run(cookie, clean.id)).json().total).toBe(3);
      expect(res.body).not.toContain("bag-1");
    });

    it("S10 400 — 🔴 a real filter that does not belong to this surface, named with its surface", async () => {
      const { cookie, id: userId } = await asUser(app);
      // `price_min` is a genuine registry filter — it declares
      // `surfaces: ["catalog_list"]`, so on a content list it is exactly the
      // shape AC2 describes: a filter that is not available here any more. The
      // refusal names the key AND the surface, which is what lets a visitor
      // understand a search that used to work.
      const stale = await keptEarlier(userId, "A catalogue question", { price_min: 100 });
      const res = await run(cookie, stale.id);
      expectError(res, 400, "BAD_REQUEST");
      expect(res.body).toContain("price_min");
    });

    it("S11 404 — another visitor's search, indistinguishable from one that does not exist", async () => {
      const mine = await asUser(app);
      const theirs = await asUser(app);
      const theirId = await saveOk(theirs.cookie);

      const stranger = await run(mine.cookie, theirId);
      const absent = await run(mine.cookie, "cmtaaaaaaaaaaaaaaaaaaaaaa");
      expect([stranger.statusCode, codeOf(stranger)]).toEqual([absent.statusCode, codeOf(absent)]);
      // Nothing of the answer leaks either: a 404 that still counted the rows
      // would tell a stranger how much the search returns.
      expect(stranger.body).not.toContain("bag-1");
    });

    it("S12 401 — no session, and a garbage session", async () => {
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie);
      expectError(await run(undefined, id), 401, "UNAUTHORIZED");
      expectError(await run("access_token=not-a-token", id), 401, "UNAUTHORIZED");
    });

    it("S13 200 — 🔴 a stored predicate NARROWS the answer (#933 AC2)", async () => {
      // The reason this bundle exists, and it took TWO repairs. The compile
      // refused with 400 "Unknown filter field" because the allow-list was
      // module state nobody here entered; behind that, the controller
      // forwarded `filters.fields` only when it was a STRING, so a structured
      // tree — the form the body schema documents — was replaced by
      // `undefined` and the run returned everything.
      //
      // 🔴 Fixing only the first turns a refusal into a SILENT WIDENING, which
      // is strictly worse than the 400: an operator sees a list and no reason
      // to doubt it. That is what this scenario is really guarding, which is
      // why it asserts the rows and not the status.
      const { cookie } = await asUser(app);
      const id = await saveOk(cookie, {
        ...A_SEARCH,
        filters: { fields: { field: "category", op: "eq", value: "bags" } },
      });
      const res = (await run(cookie, id)).json();
      expect(res.total).toBe(2);
      expect(res.entries.map((e: { slug: string }) => e.slug).sort()).toEqual(["bag-1", "bag-2"]);
    });
  });
});
