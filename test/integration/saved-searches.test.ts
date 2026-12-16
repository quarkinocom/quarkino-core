import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { asUser } from "../helpers/actors.js";
import { MAX_SAVED_SEARCHES_PER_USER } from "../../src/services/content/saved-search.service.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * A visitor's kept searches (M66 T66.4, #433).
 *
 * 🔴 The AC that can leak is AC 3 — re-authorisation at execution — and it is
 * invisible in ordinary testing, because a test saves and runs a query within
 * the same second and the world has not moved. So these tests move it: they
 * unpublish, gate and retire things BETWEEN the save and the run, which is the
 * only way the claim gets examined at all.
 */

describe("saved searches", () => {
  let app: FastifyInstance;
  let typeKey: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  let seq = 0;
  const makeEntry = async (title: string, status: "PUBLISHED" | "DRAFT" = "PUBLISHED") => {
    seq += 1;
    return prisma.entry.create({
      data: {
        contentType: { connect: { key: typeKey } },
        title,
        slug: `e-${seq}`,
        urlEncode: `e-${seq}`,
        locale: "en",
        status,
        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
        data: {},
      },
    });
  };

  beforeEach(async () => {
    await resetDatabase();
    seq = 0;
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    typeKey = type.key;
  });

  const save = (cookie: string, body: unknown) =>
    app.inject({
      method: "POST",
      url: "/me/saved-searches",
      headers: { cookie },
      payload: body as Record<string, unknown>,
    });

  const list = (cookie: string) =>
    app.inject({ method: "GET", url: "/me/saved-searches", headers: { cookie } });

  const run = (cookie: string, id: string) =>
    app.inject({ method: "GET", url: `/me/saved-searches/${id}/run`, headers: { cookie } });

  const forget = (cookie: string, id: string) =>
    app.inject({ method: "DELETE", url: `/me/saved-searches/${id}`, headers: { cookie } });

  const aSearch = { name: "Recent articles", typeKey: "article", filters: {} };

  describe("🔒 AC 7 — an account is required", () => {
    it("refuses an anonymous visitor at every route", async () => {
      // D66.3a, and both reasons are in the model's doc comment: a durable
      // identifier for somebody not signed in is a tracking surface, and a
      // guest's saved list vanishes with their cookies, which reads as broken.
      expect(
        (await app.inject({ method: "POST", url: "/me/saved-searches", payload: aSearch }))
          .statusCode,
      ).toBe(401);
      expect((await app.inject({ method: "GET", url: "/me/saved-searches" })).statusCode).toBe(401);
    });
  });

  describe("AC 1 — keep one, and open it again", () => {
    it("saves and re-opens", async () => {
      const { cookie } = await asUser(app);
      await makeEntry("Something");

      const saved = await save(cookie, aSearch);
      expect(saved.statusCode).toBe(200);
      const id = saved.json().data.id;

      expect((await list(cookie)).json().data).toHaveLength(1);
      const ran = await run(cookie, id);
      expect(ran.statusCode).toBe(200);
      expect(ran.json().entries).toHaveLength(1);
    });

    it("saving the same name twice updates rather than collecting two", async () => {
      const { cookie } = await asUser(app);
      await save(cookie, aSearch);
      await save(cookie, { ...aSearch, filters: {} });
      expect((await list(cookie)).json().data).toHaveLength(1);
    });

    it("forgets one", async () => {
      const { cookie } = await asUser(app);
      const id = (await save(cookie, aSearch)).json().data.id;
      expect((await forget(cookie, id)).statusCode).toBe(204);
      expect((await list(cookie)).json().data).toHaveLength(0);
    });
  });

  describe("🔴 AC 3 — re-authorised at execution, with the world moved in between", () => {
    it("returns what the viewer may see NOW, not what existed when it was saved", async () => {
      const { cookie } = await asUser(app);
      const kept = await makeEntry("Still here");
      const going = await makeEntry("Will be unpublished");

      const id = (await save(cookie, aSearch)).json().data.id;
      expect((await run(cookie, id)).json().entries).toHaveLength(2);

      // The world moves. No permission snapshot and no cached result set means
      // this is the only thing that decides the answer.
      await prisma.entry.update({ where: { id: going.id }, data: { status: "DRAFT" } });

      const after = (await run(cookie, id)).json();
      expect(after.entries).toHaveLength(1);
      expect(after.entries[0].id).toBe(kept.id);
    });

    it("narrows rather than widens when content disappears entirely", async () => {
      const { cookie } = await asUser(app);
      await makeEntry("Only one");
      const id = (await save(cookie, aSearch)).json().data.id;

      await prisma.entry.deleteMany({});
      const after = await run(cookie, id);
      // An empty result, not an error and certainly not everything. The risk is
      // asymmetric: too little is a disappointment, too much is a disclosure.
      expect(after.statusCode).toBe(200);
      expect(after.json().entries).toHaveLength(0);
    });
  });

  describe("🔴 AC 4 & 5 — validated against TODAY's vocabulary", () => {
    it("refuses a filter that is not in the registry, naming it", async () => {
      const { cookie } = await asUser(app);
      const bad = await save(cookie, { ...aSearch, filters: { notAFilter: "x" } });
      // Refused at save, so a search cannot be kept in a state that will not
      // run — and the message names the filter rather than failing opaquely.
      expect(bad.statusCode).toBe(400);
      expect(JSON.stringify(bad.json())).toContain("notAFilter");
    });

    it("🔴 refuses at RUN time too, rather than dropping the clause", async () => {
      const { cookie } = await asUser(app);
      await makeEntry("A");
      await makeEntry("B");
      const id = (await save(cookie, aSearch)).json().data.id;

      // A filter that was legal when it was saved and is not a filter today.
      // Writing it straight to the row is how the world moves without asking.
      await prisma.savedSearch.update({
        where: { id },
        data: { filters: { retiredFilter: "value" } },
      });

      const after = await run(cookie, id);
      // 🔴 The whole point: dropping an unknown clause would return BOTH
      // entries — the query silently widening to everything, which is the one
      // failure mode this must not have.
      expect(after.statusCode).toBe(400);
      expect(JSON.stringify(after.json())).toContain("retiredFilter");
    });
  });

  describe("🔒 AC 6 — nobody else's", () => {
    it("cannot be read, run, or forgotten by another visitor", async () => {
      const owner = await asUser(app);
      const stranger = await asUser(app);
      const id = (await save(owner.cookie, aSearch)).json().data.id;

      // 404 rather than 403: "this exists but is not yours" is an enumeration
      // oracle, and the narrowing is in the WHERE rather than a check after.
      expect((await run(stranger.cookie, id)).statusCode).toBe(404);
      expect((await forget(stranger.cookie, id)).statusCode).toBe(404);
      expect((await list(stranger.cookie)).json().data).toHaveLength(0);
      // …and the owner still has it, so the stranger's delete really was a
      // refusal rather than a silent success.
      expect((await list(owner.cookie)).json().data).toHaveLength(1);
    });
  });

  describe("🔴 a saved search is never run as the panel", () => {
    it("passes admin: false, asserted structurally because nothing else can", () => {
      // 🔴 Found by a sabotage that PASSED. Flipping the runner to
      // `admin: true` changed no test — because EVERY filter in the registry is
      // currently `public: true`, so the admin audience grants nothing extra
      // and the two are behaviourally identical today.
      //
      // That is exactly why this check is structural rather than behavioural.
      // The moment somebody adds the first non-public filter, `admin: true`
      // here would let a stored question reach a filter its author was never
      // offered — and there would be no failing test, because the test that
      // would have caught it could not have been written before the filter
      // existed. A grep is the only guard that works in the meantime.
      const source = readFileSync(
        new URL("../../src/controllers/content/saved-search.controller.ts", import.meta.url)
          .pathname,
        "utf8",
      );
      // Comments stripped first — the doc comment above the call says "never
      // `admin: true`", and a scan that read it would fail on correct code.
      // The same trap M65's one-canonical-implementation scan hit.
      const code = stripComments(source);
      expect(code).toContain("admin: false");
      expect(code).not.toMatch(/admin:\s*true/);
    });
  });

  describe("AC 8 — a declared limit", () => {
    it("refuses past the limit, and says what the limit is", async () => {
      const { cookie } = await asUser(app);
      for (let i = 0; i < MAX_SAVED_SEARCHES_PER_USER; i += 1) {
        expect((await save(cookie, { ...aSearch, name: `Search ${i}` })).statusCode).toBe(200);
      }
      const overflow = await save(cookie, { ...aSearch, name: "One too many" });
      // An unbounded list of stored queries per user is a table that grows with
      // however patient somebody is.
      expect(overflow.statusCode).toBe(409);
      expect(JSON.stringify(overflow.json())).toContain(String(MAX_SAVED_SEARCHES_PER_USER));

      // Updating one that already exists is still allowed at the limit — the
      // ceiling is on how many are kept, not on editing them.
      expect((await save(cookie, { ...aSearch, name: "Search 0" })).statusCode).toBe(200);
    });

    it("publishes the limit so a client can show it before the refusal", async () => {
      const { cookie } = await asUser(app);
      expect((await list(cookie)).json().limit).toBe(MAX_SAVED_SEARCHES_PER_USER);
    });
  });

  describe("AC 9 — structured, never a query string", () => {
    it("refuses a filters value that is not an object", async () => {
      const { cookie } = await asUser(app);
      // A stored query string is a stored parser: re-interpreted by whatever
      // the code does today, which is how a saved search silently starts
      // meaning something else.
      expect((await save(cookie, { ...aSearch, filters: "price<100" })).statusCode).toBe(400);
    });

    it("refuses a name that is empty or absurd", async () => {
      const { cookie } = await asUser(app);
      expect((await save(cookie, { ...aSearch, name: "" })).statusCode).toBe(400);
      expect((await save(cookie, { ...aSearch, name: "x".repeat(500) })).statusCode).toBe(400);
    });
  });
});
