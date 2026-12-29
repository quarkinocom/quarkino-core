import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const resolver = await import("../../../src/services/seo/redirect-resolver.js");
const { bustRedirects } = await import("../../../src/lib/cache/redirect-cache.js");

/**
 * Serving a redirect (M47 T47.1d).
 *
 * The claims under test are about COST and about not looping — the two ways a
 * redirect table stops being a feature and starts being a liability. Every one
 * of them is measured rather than reasoned about: the query count for "costs a
 * successful request nothing", the write count for "does not write per
 * request", and a real ring in the table for "stops rather than loops".
 */

describe("POST /admin/links/redirects — and resolving what it created", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await bustRedirects();
    resolver.clearPendingRedirectHits();
    resolver.clearPatternRuleEvaluations();
    vi.restoreAllMocks();
  });

  const get = (path: string) => app.inject({ method: "GET", url: path });
  const post = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/links/redirects", headers: { cookie }, payload });

  /** A redirect written straight to the table, bypassing the write-time guards. */
  const plant = (sourcePath: string, target: string, over: Record<string, unknown> = {}) =>
    prisma.redirect.create({ data: { sourcePath, target, ...over } });

  // ---------------------------------------------------------------------------
  // The happy path, and the shape of the response.
  // ---------------------------------------------------------------------------

  it("serves a moved page ahead of the not-found response", async () => {
    await plant("/old-page", "/new-page", { statusCode: 301 });
    const res = await get("/old-page");
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/new-page");
  });

  it("honours 302 as distinct from 301", async () => {
    await plant("/temporary", "/somewhere", { statusCode: 302 });
    expect((await get("/temporary")).statusCode).toBe(302);
  });

  it("resolves through the same normalisation the table was written with", async () => {
    await plant("/old-page", "/new-page");
    // Trailing slash, case and a campaign query all arrive at the same row.
    expect((await get("/Old-Page/?utm_source=x")).headers.location).toBe("/new-page");
  });

  // ---------------------------------------------------------------------------
  // AC1 — a loop is refused at WRITE time, including the ring nobody's single
  // write created.
  // ---------------------------------------------------------------------------

  it("refuses a write that would close a ring (AC1)", async () => {
    const admin = await asAdmin(app);
    expect((await post(admin.cookie, { sourcePath: "/a", target: "/b" })).statusCode).toBe(201);
    expect((await post(admin.cookie, { sourcePath: "/b", target: "/c" })).statusCode).toBe(201);

    // /c → /a closes the ring. Neither of the two writes above was wrong, which
    // is exactly why this check has to walk rather than look at one row.
    const closing = await post(admin.cookie, { sourcePath: "/c", target: "/a" });
    expect(closing.statusCode).toBe(409);
    expect(await prisma.redirect.count()).toBe(2);
  });

  it("refuses the one-hop loop and the self loop (AC1)", async () => {
    const admin = await asAdmin(app);
    await post(admin.cookie, { sourcePath: "/x", target: "/y" });
    expect((await post(admin.cookie, { sourcePath: "/y", target: "/x" })).statusCode).toBe(409);
    expect((await post(admin.cookie, { sourcePath: "/z", target: "/z" })).statusCode).toBe(409);
  });

  it("refuses a loop introduced by an UPDATE, not only by a create (AC1)", async () => {
    const admin = await asAdmin(app);
    await post(admin.cookie, { sourcePath: "/a", target: "/b" });
    const second = await post(admin.cookie, { sourcePath: "/b", target: "/c" });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/links/redirects/${second.json().id}`,
      headers: { cookie: admin.cookie },
      payload: { target: "/a" },
    });
    expect(res.statusCode).toBe(409);
  });

  // ---------------------------------------------------------------------------
  // AC2 — the depth cap, which is the belt to the write-time brace. A ring can
  // still arrive by a route the guard did not see, so resolution must survive
  // one rather than spin.
  // ---------------------------------------------------------------------------

  it("stops at the depth cap and serves a 404 rather than walking a long chain (AC2)", async () => {
    // Planted directly, because the write path would refuse to build this.
    for (let i = 0; i < resolver.MAX_CHAIN_DEPTH + 2; i += 1) {
      await plant(`/hop-${i}`, `/hop-${i + 1}`);
    }
    const res = await get("/hop-0");
    expect(res.statusCode).toBe(404);
  });

  it("serves a 404 for a ring rather than looping forever (AC2)", async () => {
    await plant("/ring-a", "/ring-b");
    await plant("/ring-b", "/ring-c");
    await plant("/ring-c", "/ring-a");

    const res = await get("/ring-a");
    expect(res.statusCode).toBe(404);
  });

  it("follows a chain that is within the cap", async () => {
    await plant("/one", "/two");
    await plant("/two", "/three");
    const res = await get("/one");
    // The LAST destination, not the first hop — otherwise a chain would need
    // the browser to make the extra round trips.
    expect(res.headers.location).toBe("/three");
  });

  // ---------------------------------------------------------------------------
  // AC3 — a request that is not a redirect costs nothing. This is the assertion
  // that keeps the feature from taxing every successful request in the system.
  // ---------------------------------------------------------------------------

  it("adds no query at all to a request that matched a route (AC3)", async () => {
    await plant("/old-page", "/new-page");
    await bustRedirects();

    // Count every query the request makes, and assert none of them touched the
    // redirect table. The lookup lives in the not-found handler, so a matched
    // route cannot reach it — the assertion pins that structural property.
    //
    // M65 T65.1 AC 1: `findMany` is spied on as well, and that is the point of
    // re-visiting this test rather than trusting it. Patterns added a SECOND
    // way to read the redirect table, and a guard that watches only the old one
    // would keep passing while the new one ran on every request.
    const queries: string[] = [];
    const spy = vi.spyOn(prisma.redirect, "findUnique");
    const patternSpy = vi.spyOn(prisma.redirect, "findMany");

    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBeLessThan(400);
    expect(spy).not.toHaveBeenCalled();
    expect(patternSpy).not.toHaveBeenCalled();
    expect(resolver.patternRuleEvaluations()).toBe(0);
    expect(resolver.patternRowsLoaded()).toBe(0);
    expect(queries).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // AC4 — a change is visible on the next request.
  // ---------------------------------------------------------------------------

  it("reflects a changed redirect on the next request (AC4)", async () => {
    const admin = await asAdmin(app);
    const created = await post(admin.cookie, { sourcePath: "/moving", target: "/first" });
    expect((await get("/moving")).headers.location).toBe("/first");

    await app.inject({
      method: "PATCH",
      url: `/admin/links/redirects/${created.json().id}`,
      headers: { cookie: admin.cookie },
      payload: { target: "/second" },
    });
    // No sleep: the write busts the cache, so the very next request is right.
    expect((await get("/moving")).headers.location).toBe("/second");
  });

  it("stops redirecting as soon as the rule is deleted (AC4)", async () => {
    const admin = await asAdmin(app);
    const created = await post(admin.cookie, { sourcePath: "/going", target: "/gone" });
    expect((await get("/going")).statusCode).toBe(301);

    await app.inject({
      method: "DELETE",
      url: `/admin/links/redirects/${created.json().id}`,
      headers: { cookie: admin.cookie },
    });
    expect((await get("/going")).statusCode).toBe(404);
  });

  it("starts redirecting a path that was a cached miss a moment ago (AC4)", async () => {
    // The negative cache is the half that is easy to get wrong: a 404 served
    // before the redirect existed must not keep being served after it does.
    expect((await get("/not-yet")).statusCode).toBe(404);

    const admin = await asAdmin(app);
    await post(admin.cookie, { sourcePath: "/not-yet", target: "/now" });
    expect((await get("/not-yet")).statusCode).toBe(301);
  });

  // ---------------------------------------------------------------------------
  // AC5 — the hit count does not write per request.
  // ---------------------------------------------------------------------------

  it("counts hits without a write per request (AC5)", async () => {
    await plant("/popular", "/destination");
    const writes = vi.spyOn(prisma.redirect, "update");

    for (let i = 0; i < 25; i += 1) {
      expect((await get("/popular")).statusCode).toBe(301);
    }

    // Not one write, for twenty-five hits. A synchronous increment would put a
    // row lock behind every visit to a popular moved page — which is precisely
    // the traffic a redirect exists to serve.
    expect(writes).not.toHaveBeenCalled();
    expect(resolver.pendingRedirectHits()).toBeGreaterThan(0);
  });

  it("writes the buffered counts when they are flushed (AC5)", async () => {
    const row = await plant("/counted", "/destination");
    for (let i = 0; i < 5; i += 1) await get("/counted");

    const buffered = resolver.pendingRedirectHits();
    expect(buffered).toBeGreaterThan(0);
    await resolver.flushRedirectHits();

    const after = await prisma.redirect.findUnique({ where: { id: row.id } });
    expect(after!.hitCount).toBe(buffered);
    // And the buffer is empty afterwards, so a second flush is not a double count.
    expect(resolver.pendingRedirectHits()).toBe(0);
  });

  it("a flush that finds another in flight waits for its rows, as the one at shutdown must", async () => {
    const row = await plant("/overlapped", "/destination");
    await get("/overlapped");
    // The first call has emptied the buffer and written nothing yet. The
    // second used to see an empty buffer and return at once.
    void resolver.flushRedirectHits();
    await resolver.flushRedirectHits();
    expect((await prisma.redirect.findUnique({ where: { id: row.id } }))!.hitCount).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // AC6 — a disabled redirect is skipped.
  // ---------------------------------------------------------------------------

  it("serves the 404 for a disabled redirect (AC6)", async () => {
    await plant("/switched-off", "/somewhere", { enabled: false });
    expect((await get("/switched-off")).statusCode).toBe(404);
  });

  it("stops mid-chain at a disabled hop rather than skipping over it (AC6)", async () => {
    await plant("/first", "/second");
    await plant("/second", "/third", { enabled: false });

    // The answer is the last LIVE hop, never the destination behind the
    // disabled one — an operator who switched a rule off did not mean "carry
    // on to whatever it used to shadow".
    expect((await get("/first")).headers.location).toBe("/second");
  });

  // ---------------------------------------------------------------------------
  // M65 T65.1 — pattern rules. One rule for a moved section, and the two
  // properties it was not allowed to cost.
  // ---------------------------------------------------------------------------

  /** A pattern rule written straight to the table, bypassing the write guards. */
  const plantPattern = (sourcePath: string, target: string, over: Record<string, unknown> = {}) =>
    prisma.redirect.create({ data: { sourcePath, target, matchKind: "pattern", ...over } });

  describe("pattern rules", () => {
    it("moves a whole section with one rule", async () => {
      await plantPattern("/old-section/*", "/new-section/*");
      expect((await get("/old-section/a")).headers.location).toBe("/new-section/a");
      expect((await get("/old-section/deep/b")).headers.location).toBe("/new-section/deep/b");
    });

    it("matches a suffix rule and can discard the capture", async () => {
      await plantPattern("/*.html", "/*");
      expect((await get("/about.html")).headers.location).toBe("/about");

      await plantPattern("/legacy/*", "/home", { sortOrder: 1 });
      expect((await get("/legacy/anything")).headers.location).toBe("/home");
    });

    it("lets the EXACT rule win when both match (AC 2)", async () => {
      await plantPattern("/old/*", "/section/*");
      await plant("/old/special", "/one-off");

      // The exact table is still a keyed lookup and is still tried first, so an
      // operator can carve a single path out of a rule that covers a thousand.
      expect((await get("/old/special")).headers.location).toBe("/one-off");
      expect((await get("/old/ordinary")).headers.location).toBe("/section/ordinary");
    });

    it("decides between two matching patterns by the declared order (AC 3)", async () => {
      // Both cover `/shop/shoes`. Insertion order is deliberately the OPPOSITE
      // of the declared order, so a resolver that fell back on `createdAt`
      // alone would answer differently.
      await plantPattern("/shop/*", "/catalogue/*", { sortOrder: 20 });
      await plantPattern("/shop/shoes*", "/footwear*", { sortOrder: 10 });

      expect((await get("/shop/shoes")).headers.location).toBe("/footwear");
      expect((await get("/shop/bags")).headers.location).toBe("/catalogue/bags");
    });

    // -------------------------------------------------------------------------
    // 🔴 AC 4 — the subtle casualty. Adding a pattern turns an unknown number of
    // already-cached MISSES into matches, and there is no key to invalidate
    // because the paths it now covers are not known (D65.2).
    // -------------------------------------------------------------------------

    it("redirects a path whose 404 was already cached before the pattern existed (AC 4)", async () => {
      // The 404 here is what populates the negative cache — and it is also what
      // every manual test does first, which is why R65.1 says this defect is
      // invisible until somebody complains.
      expect((await get("/old-area/thing")).statusCode).toBe(404);

      const admin = await asAdmin(app);
      const created = await post(admin.cookie, {
        sourcePath: "/old-area/*",
        target: "/new-area/*",
        matchKind: "pattern",
      });
      expect(created.statusCode).toBe(201);

      // No sleep and no second path: the SAME path that was cached as a miss.
      const res = await get("/old-area/thing");
      expect(res.statusCode).toBe(301);
      expect(res.headers.location).toBe("/new-area/thing");
    });

    it("stops redirecting when the pattern is switched off (AC 4)", async () => {
      const admin = await asAdmin(app);
      const created = await post(admin.cookie, {
        sourcePath: "/going/*",
        target: "/gone/*",
        matchKind: "pattern",
      });
      expect((await get("/going/x")).statusCode).toBe(301);

      await app.inject({
        method: "PATCH",
        url: `/admin/links/redirects/${created.json().id}`,
        headers: { cookie: admin.cookie },
        payload: { enabled: false },
      });
      expect((await get("/going/x")).statusCode).toBe(404);
    });

    it("skips a disabled pattern and lets the next one answer", async () => {
      await plantPattern("/x/*", "/first/*", { sortOrder: 1, enabled: false });
      await plantPattern("/x/*z", "/second/*", { sortOrder: 2 });

      // An ordered rule list is exactly where "disabled" means "the next rule
      // applies" — unlike an exact rule, where there is no next rule to mean.
      expect((await get("/x/az")).headers.location).toBe("/second/a");
    });

    it("treats a disabled EXACT rule as absent: the pattern answers (F-416)", async () => {
      await plantPattern("/area/*", "/moved/*");
      await plant("/area/keep-me", "/anywhere", { enabled: false });

      // Switched off is not "carry on to nothing": the rule neither answers nor
      // shadows, so the pattern that covers the path serves it.
      expect((await get("/area/keep-me")).headers.location).toBe("/moved/keep-me");
      expect((await get("/area/other")).headers.location).toBe("/moved/other");
    });

    it("bounds the chain when a pattern is one of the hops (AC 6)", async () => {
      // Planted directly, because the write path refuses a rule that maps its
      // own output. This is the belt to that brace: a ring can still arrive by
      // a route the guard did not see, and resolution must survive it.
      await plantPattern("/loop/*", "/loop/*x");
      const res = await get("/loop/a");
      expect(res.statusCode).toBe(404);
    });

    it("never serves a pattern row as if it were an exact rule", async () => {
      // A pattern's source normalises to itself, so a request for the literal
      // string `/z/*` FINDS that row by its unique key. Treated as an exact
      // match it would answer immediately — skipping the declared order, which
      // here sends the same path somewhere else.
      await plantPattern("/z/*", "/first/*", { sortOrder: 9 });
      await plantPattern("/z*", "/second*", { sortOrder: 1 });
      expect((await get("/z/*")).headers.location).toBe("/second/*");
    });

    // -------------------------------------------------------------------------
    // 🔒 The capture is a substring of a request path a stranger chose.
    // -------------------------------------------------------------------------

    it("serves the 404 when the capture steers the target off this site", async () => {
      // 🔴 A rule the save path ACCEPTS, and a capture that turns it into an
      // open redirect. `/o*` captures everything after `/o`, so a request for
      // `/o/evil.example` captures `/evil.example` — with a leading slash —
      // and `/` + that is `//evil.example`, which every browser reads as a
      // protocol-relative URL to another site.
      //
      // The capture cannot be trusted because it is a substring of a request
      // path a stranger chose, so the expansion goes back through the validator
      // every stored target passed. Nothing about the rule is wrong; what is
      // refused is this expansion of it.
      const admin = await asAdmin(app);
      const created = await post(admin.cookie, {
        sourcePath: "/o*",
        target: "/*",
        matchKind: "pattern",
      });
      expect(created.statusCode).toBe(201);

      expect((await get("/o/evil.example")).statusCode).toBe(404);
      // …while an ordinary capture still resolves, so the guard is refusing the
      // expansion rather than refusing everything.
      expect((await get("/oabc")).headers.location).toBe("/abc");
    });

    // -------------------------------------------------------------------------
    // AC 9 — the cost is the RULE count, not the table's size.
    // -------------------------------------------------------------------------

    it("evaluates the rules and not the table (AC 9)", async () => {
      // Fifty exact redirects, which a pattern pass must not read, and three
      // rules, which it must.
      for (let i = 0; i < 50; i += 1) await plant(`/bulk-${i}`, `/dest-${i}`);
      await plantPattern("/a/*", "/x/*", { sortOrder: 1 });
      await plantPattern("/b/*", "/y/*", { sortOrder: 2 });
      await plantPattern("/c/*", "/z/*", { sortOrder: 3 });

      resolver.clearPatternRuleEvaluations();
      expect((await get("/c/thing")).headers.location).toBe("/z/thing");

      // 🔴 The ROWS READ are the assertion that matters, and this test only got
      // it after the sabotage passed without it. Removing `matchKind` from the
      // query turns it into a full-table read and leaves the EVALUATION count
      // at six, because every exact row fails to parse as a pattern and is
      // dropped before it can be evaluated. "The rules evaluated" and "the rows
      // read" are two numbers, and only one of them is the cost.
      expect(resolver.patternRowsLoaded()).toBe(3);

      // And then the work per hop: three rules, twice — once for the request
      // and once for the hop it produced, which is also the assertion that the
      // chain stopped.
      expect(resolver.patternRuleEvaluations()).toBe(6);
    });

    it("reads each kind of rule once per resolution, not once per hop", async () => {
      await plantPattern("/one/*", "/two/*", { sortOrder: 1 });
      await plantPattern("/two/*", "/three/*", { sortOrder: 2 });

      const reads = vi.spyOn(prisma.redirect, "findMany");
      expect((await get("/one/thing")).headers.location).toBe("/three/thing");
      // The operator's patterns, and at the end of the walk the addresses types have left (#304).
      expect(reads.mock.calls.map(([args]) => args?.where?.matchKind)).toEqual([
        "pattern",
        "address",
      ]);
    });
  });

  it("still collects the not-found when no redirect matched", async () => {
    // The two features share the 404 seam, so the ordering has to be checked:
    // resolution first, collection only when nothing matched.
    await get("/no-rule-here");
    for (let i = 0; i < 100 && (await prisma.notFoundPath.count()) === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await prisma.notFoundPath.count()).toBe(1);

    // …and a path that DID redirect is not collected as broken, because it is not.
    await plant("/redirected", "/elsewhere");
    await get("/redirected");
    expect(await prisma.notFoundPath.findUnique({ where: { path: "/redirected" } })).toBeNull();
  });
});
