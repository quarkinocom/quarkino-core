import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  EVIL_HOST,
  OPEN_REDIRECT_EVASIONS,
  VALID_INTERNAL_TARGETS,
} from "../../fixtures/open-redirect-corpus.js";

// The corpus drives ~35 requests in a single test and the app-wide limiter is
// 100/minute per address, so a suite about REDIRECT validation would otherwise
// start failing on 429s that say nothing about redirects. Raised before the app
// is built; the limiter itself is tested where it belongs.
process.env.RATE_LIMIT_MAX = "100000";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asGuest, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted } = await import("../../helpers/round-trip.js");
const redirectService = await import("../../../src/services/seo/redirect.service.js");
const { NO_CAPABILITIES } = await import("../../../src/services/authz/capabilities.js");
const notFound = await import("../../../src/services/seo/not-found.service.js");
const { REDIRECT_ALLOWED_HOSTS_KEY } = await import("../../../src/services/seo/redirect-target.js");

/**
 * Redirects, through the API (M47 T47.1b).
 *
 * The unit test at `test/unit/redirect-target.test.ts` proves the validator.
 * This proves the ROUTE cannot get past it — which is a separate claim, and the
 * one that matters: a validator nothing calls is a validator that does nothing.
 */

describe("admin redirects", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  const get = (path: string, cookie?: string) =>
    app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
  const post = (path: string, cookie: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: "POST", url: path, headers: { cookie }, payload });
  const patch = (path: string, cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: path, headers: { cookie }, payload });
  const del = (path: string, cookie: string) =>
    app.inject({ method: "DELETE", url: path, headers: { cookie } });

  async function allowHost(host: string) {
    await prisma.setting.create({
      data: {
        key: REDIRECT_ALLOWED_HOSTS_KEY,
        group: "seo",
        label: "Redirect allow-list",
        type: "TEXTAREA",
        value: host,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // AC1 — the evasion corpus, driven through the ROUTE. This is the assertion
  // the whole task exists for: an open redirector will be found and used.
  // ---------------------------------------------------------------------------

  it("refuses every evasion in the corpus at save (AC1)", async () => {
    const admin = await asAdmin(app);
    expect(OPEN_REDIRECT_EVASIONS.length).toBeGreaterThan(30);

    const accepted: string[] = [];
    for (const { target, why } of OPEN_REDIRECT_EVASIONS) {
      const res = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old",
        target,
      });
      if (res.statusCode < 400) accepted.push(`${why}: ${target}`);
    }
    expect(accepted).toEqual([]);
    // Nothing was written, either — a refusal that still persists a row would
    // be worse than no refusal, because it would look safe.
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("keeps refusing the corpus even with an allow-list configured (AC1)", async () => {
    // An allow-list is not a bypass: `evil.example` is not on it, and no
    // encoding of it becomes on it.
    await allowHost("partner.example");
    const admin = await asAdmin(app);
    for (const { target, why } of OPEN_REDIRECT_EVASIONS) {
      const res = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old",
        target,
      });
      expect(res.statusCode, `${why}: ${target}`).toBeGreaterThanOrEqual(400);
    }
  });

  // ---------------------------------------------------------------------------
  // AC2 / AC3 — what IS accepted.
  // ---------------------------------------------------------------------------

  it.each(VALID_INTERNAL_TARGETS)("accepts the same-origin target %s (AC2)", async (target) => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: `/old-${encodeURIComponent(target)}`,
      target,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().targetKind).toBe("internal");
  });

  it("accepts an allow-listed external host, and refuses the same host once it is off the list (AC3)", async () => {
    const admin = await asAdmin(app);

    const before = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/offer",
      target: "https://partner.example/deal",
    });
    expect(before.statusCode).toBe(422);

    await allowHost("partner.example");
    const after = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/offer",
      target: "https://partner.example/deal",
    });
    expect(after.statusCode).toBe(201);
    expect(after.json().targetKind).toBe("external");
  });

  it("records the allow-listing decision where an auditor can find it (AC3)", async () => {
    // The allow-list is a SETTING, deliberately outside the `links` permission:
    // extending it is the actual open-redirect lever, so it is audited by the
    // settings surface rather than being a field on this form.
    await allowHost("partner.example");
    const admin = await asAdmin(app);
    const res = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/offer",
      target: "https://partner.example/deal",
    });
    expect(res.statusCode).toBe(201);

    const entry = await prisma.auditLog.findFirst({ where: { action: "redirect.create" } });
    expect(entry!.actorId).toBe(admin.id);
    expect(entry!.metadata).toMatchObject({ targetKind: "external" });
  });

  // ---------------------------------------------------------------------------
  // AC4 — 301 or 302, at three layers.
  // ---------------------------------------------------------------------------

  it("refuses a status code that is not 301 or 302 (AC4)", async () => {
    const admin = await asAdmin(app);
    for (const statusCode of [307, 308, 303, 200, 404, 0, -1]) {
      const res = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old",
        target: "/new",
        statusCode,
      });
      expect(res.statusCode, `status ${statusCode}`).toBeGreaterThanOrEqual(400);
    }
  });

  it("refuses a status code the database would also refuse (AC4)", async () => {
    // The CHECK constraint is the layer an out-of-band write meets. Proving it
    // exists matters: the schema and the service both live in this repository
    // and a migration could be run against the table by something that is not
    // this code.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO redirects (id, source_path, target, status_code, updated_at)
         VALUES ('r1', '/x', '/y', 307, NOW())`,
      ),
    ).rejects.toThrow();
  });

  it("accepts both 301 and 302 and stores what was asked for (AC4)", async () => {
    const admin = await asAdmin(app);
    const permanent = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/a",
      target: "/b",
      statusCode: 301,
    });
    const temporary = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/c",
      target: "/d",
      statusCode: 302,
    });
    expect(permanent.json().statusCode).toBe(301);
    expect(temporary.json().statusCode).toBe(302);
  });

  // ---------------------------------------------------------------------------
  // The source is normalised by the SAME rules as the collector, which is what
  // makes AC5 work at all.
  // ---------------------------------------------------------------------------

  it("normalises the source the way the collector does", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/Old/Page/?utm_source=x",
      target: "/new",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().sourcePath).toBe("/old/page");
  });

  it("refuses a source that is not a path", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: `https://${EVIL_HOST}/x`,
      target: "/new",
    });
    expect(res.statusCode).toBe(422);
  });

  it("refuses a second redirect from the same source", async () => {
    const admin = await asAdmin(app);
    await post("/admin/links/redirects", admin.cookie, { sourcePath: "/old", target: "/new" });
    const again = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/Old/",
      target: "/other",
    });
    expect(again.statusCode).toBe(409);
  });

  it("refuses a redirect that points at its own source", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/loop",
      target: "/loop",
    });
    expect(res.statusCode).toBe(409);
  });

  // ---------------------------------------------------------------------------
  // AC5 — one action from the collected 404.
  // ---------------------------------------------------------------------------

  it("turns a collected broken URL into a redirect and clears it from the queue (AC5)", async () => {
    const admin = await asAdmin(app);
    await notFound.recordNotFound({ url: "/moved-page", method: "GET" });
    const collected = await prisma.notFoundPath.findFirst();

    const res = await post(`/admin/links/not-found/${collected!.id}/redirect`, admin.cookie, {
      target: "/new-home",
      statusCode: 301,
    });
    expect(res.statusCode).toBe(201);
    // The source comes from the collected row, so the redirect matches the
    // traffic that was actually arriving.
    expect(res.json().sourcePath).toBe("/moved-page");

    const queue = await get("/admin/links/not-found", admin.cookie);
    expect(queue.json().total).toBe(0);
  });

  it("refuses to build a redirect from a collected URL that does not exist (AC5)", async () => {
    const admin = await asAdmin(app);
    const res = await post("/admin/links/not-found/nope/redirect", admin.cookie, {
      target: "/new",
    });
    expect(res.statusCode).toBe(404);
  });

  it("leaves the collected URL in the queue when the redirect is refused (AC5)", async () => {
    const admin = await asAdmin(app);
    await notFound.recordNotFound({ url: "/moved-page", method: "GET" });
    const collected = await prisma.notFoundPath.findFirst();

    const res = await post(`/admin/links/not-found/${collected!.id}/redirect`, admin.cookie, {
      target: `//${EVIL_HOST}`,
    });
    expect(res.statusCode).toBe(422);
    // The dismissal must not happen when the redirect did not: a path that
    // disappeared from the queue without being fixed is the worst outcome here.
    expect(JSON.parse((await get("/admin/links/not-found", admin.cookie)).body).total).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // AC6 — every change is audited with the actor.
  // ---------------------------------------------------------------------------

  it("audits creation, change and deletion with the actor (AC6)", async () => {
    const admin = await asAdmin(app);
    const created = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/old",
      target: "/new",
    });
    const id = created.json().id;

    await patch(`/admin/links/redirects/${id}`, admin.cookie, { target: "/newer" });
    await del(`/admin/links/redirects/${id}`, admin.cookie);

    const actions = (
      await prisma.auditLog.findMany({
        where: { targetType: "redirect" },
        orderBy: { createdAt: "asc" },
      })
    ).map((row) => ({ action: row.action, actorId: row.actorId }));
    expect(actions).toEqual([
      { action: "redirect.create", actorId: admin.id },
      { action: "redirect.update", actorId: admin.id },
      { action: "redirect.delete", actorId: admin.id },
    ]);
  });

  // ---------------------------------------------------------------------------
  // The rest of the surface.
  // ---------------------------------------------------------------------------

  it("refuses an evasion on UPDATE as firmly as on create", async () => {
    // The update path is the one people forget. It validates through the same
    // function, and this is what proves it.
    const admin = await asAdmin(app);
    const created = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/old",
      target: "/new",
    });
    const id = created.json().id;

    for (const { target, why } of OPEN_REDIRECT_EVASIONS.slice(0, 12)) {
      const res = await patch(`/admin/links/redirects/${id}`, admin.cookie, { target });
      expect(res.statusCode, why).toBeGreaterThanOrEqual(400);
    }
    expect((await prisma.redirect.findUnique({ where: { id } }))!.target).toBe("/new");
  });

  it("lists and filters redirects", async () => {
    const admin = await asAdmin(app);
    await post("/admin/links/redirects", admin.cookie, { sourcePath: "/a", target: "/x" });
    await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/b",
      target: "/y",
      enabled: false,
    });

    expect(JSON.parse((await get("/admin/links/redirects", admin.cookie)).body).total).toBe(2);
    const enabled = await get("/admin/links/redirects?enabled=true", admin.cookie);
    expect(enabled.json().total).toBe(1);
    const searched = await get("/admin/links/redirects?search=%2Fb", admin.cookie);
    expect(searched.json().total).toBe(1);
  });

  it("names who created a redirect, and nobody when the system did (#545)", async () => {
    const admin = await asAdmin(app);
    const created = await post("/admin/links/redirects", admin.cookie, {
      sourcePath: "/old",
      target: "/new",
    });
    expect(created.json().actor).toMatchObject({ id: admin.id, deleted: false });
    expect(created.json().actor.displayName).toBeTruthy();

    // A redirect the SYSTEM created has no actor, and says so rather than
    // attributing it to whoever happened to save the entry.
    await prisma.redirect.create({
      data: { sourcePath: "/auto", target: "/new-auto", provenance: "AUTOMATIC" },
    });
    const listed = await get("/admin/links/redirects?search=%2Fauto", admin.cookie);
    expect(listed.json().redirects[0].actor).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // M65 T65.1 — the pattern rule's refusals, at the ROUTE. The unit test proves
  // the rules; this proves an operator cannot get past them.
  // ---------------------------------------------------------------------------

  describe("pattern rules", () => {
    const create = (cookie: string, body: Record<string, unknown>) =>
      post("/admin/links/redirects", cookie, { matchKind: "pattern", ...body });

    it("creates a pattern rule and reports its kind and its order", async () => {
      const admin = await asAdmin(app);
      const res = await create(admin.cookie, {
        sourcePath: "/old-section/*",
        target: "/new-section/*",
        sortOrder: 5,
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ matchKind: "pattern", sortOrder: 5 });
    });

    it("defaults to an exact rule, so a client written before M65 is unchanged", async () => {
      const admin = await asAdmin(app);
      const res = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old",
        target: "/new",
      });
      expect(res.json()).toMatchObject({ matchKind: "exact", sortOrder: 0 });
    });

    it("refuses a rule that maps its own output, naming the target (AC 5)", async () => {
      const admin = await asAdmin(app);
      const res = await create(admin.cookie, { sourcePath: "/old/*", target: "/old/*-new" });
      expect(res.statusCode).toBe(409);
      expect(await prisma.redirect.count()).toBe(0);
    });

    it("refuses a regular expression and names the syntax (AC 7)", async () => {
      const admin = await asAdmin(app);
      const res = await create(admin.cookie, { sourcePath: "/old/(.*)", target: "/new/*" });
      expect(res.statusCode).toBe(422);
      // The refusal names the FIELD and the syntax, not "invalid pattern" —
      // an operator who typed a regular expression has to be told what this
      // field accepts, or the next thing they try is another one.
      expect(res.json().error.details.fields.sourcePath).toContain("not a regular expression");
    });

    it("refuses a $1 capture reference in the replacement (AC 8)", async () => {
      const admin = await asAdmin(app);
      const res = await create(admin.cookie, { sourcePath: "/old/*", target: "/new/$1" });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.target).toContain("$1");
    });

    it("refuses a wildcard in an EXACT rule's source", async () => {
      const admin = await asAdmin(app);
      const res = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old/*",
        target: "/new",
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.sourcePath).toContain("pattern");
    });

    it("refuses a wildcard inside an external target's host — twice over", async () => {
      const admin = await asAdmin(app);

      // The OUTER layer answers first: `https://shop.ok.example*` parses to the
      // hostname `shop.ok.example*`, which no ordinary allow-list contains.
      await allowHost(".ok.example");
      const outer = await create(admin.cookie, {
        sourcePath: "/old/*",
        target: "https://shop.ok.example*",
      });
      expect(outer.statusCode).toBe(422);
      expect(outer.json().error.details.fields.target).toContain("not on the allowed list");

      // 🔒 And the INNER one when it does not. The allow-list is operator-typed
      // text, so a starred entry is one paste away — and then the host allows a
      // target whose host the CAPTURE would finish writing. This is the guard
      // that pays for itself the day somebody widens the list.
      await prisma.setting.update({
        where: { key: REDIRECT_ALLOWED_HOSTS_KEY },
        data: { value: "shop.ok.example*" },
      });
      const inner = await create(admin.cookie, {
        sourcePath: "/old/*",
        target: "https://shop.ok.example*",
      });
      expect(inner.statusCode).toBe(422);
      expect(inner.json().error.details.fields.target).toContain("after the site name");
    });

    it("re-validates the pattern on an UPDATE, not only on a create", async () => {
      const admin = await asAdmin(app);
      const created = await create(admin.cookie, { sourcePath: "/old/*", target: "/new/*" });

      // The same defect arriving by the other door: a rule that was fine when
      // it was written, retargeted at something that maps onto itself.
      const res = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie, {
        target: "/old/*-again",
      });
      expect(res.statusCode).toBe(409);
    });

    it("refuses turning an exact redirect into a pattern with no wildcard", async () => {
      const admin = await asAdmin(app);
      const created = await post("/admin/links/redirects", admin.cookie, {
        sourcePath: "/old",
        target: "/new",
      });
      const res = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie, {
        matchKind: "pattern",
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.sourcePath).toContain("exact redirect");
    });

    it("filters the list by matching mode", async () => {
      const admin = await asAdmin(app);
      await create(admin.cookie, { sourcePath: "/a/*", target: "/x/*" });
      await post("/admin/links/redirects", admin.cookie, { sourcePath: "/b", target: "/y" });

      const patterns = await get("/admin/links/redirects?matchKind=pattern", admin.cookie);
      expect(patterns.json().total).toBe(1);
      expect(patterns.json().redirects[0].sourcePath).toBe("/a/*");
    });
  });

  it("refuses a guest and a customer on every redirect route", async () => {
    const customer = await asUser(app);
    expect((await get("/admin/links/redirects", asGuest().cookie)).statusCode).toBe(401);
    expect((await get("/admin/links/redirects", customer.cookie)).statusCode).toBe(403);
    expect(
      (await post("/admin/links/redirects", customer.cookie, { sourcePath: "/a", target: "/b" }))
        .statusCode,
    ).toBe(403);
  });

  // ===========================================================================
  // Per-endpoint scenarios (M30 T30.100).
  //
  // 🔴 The describes above are organised by acceptance criterion and neither
  // `admin redirects` nor `pattern rules` parses as an endpoint, so
  // `_meta/conventions.test.ts` read ZERO endpoints out of a 498-line file and
  // all six of its endpoints showed as untested. One of those gaps was real
  // rather than cosmetic: `GET /admin/links/redirects/{id}` was never called
  // once. The titles below name them.
  // ===========================================================================

  const operator = () => asAdminWithCapability(app, ["content:manage"]);

  const makeRedirect = async (cookie: string, body: Record<string, unknown> = {}) => {
    const res = await post("/admin/links/redirects", cookie, {
      sourcePath: "/old",
      target: "/new",
      ...body,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    return res;
  };

  describe("POST /admin/links/not-found/{id}/redirect — fix one from the queue", () => {
    it("🔴 #349: a dismissal that fails takes the rule back with it, and the retry is a 201", async () => {
      const admin = await operator();
      const row = await collect("/half-done");
      const fix = () =>
        post(`/admin/links/not-found/${row.id}/redirect`, admin.cookie!, { target: "/new" });

      await prisma.$executeRawUnsafe(`
        CREATE FUNCTION refuse_dismissal() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'the dismissal fails'; END $$ LANGUAGE plpgsql`);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER refuse_dismissal BEFORE UPDATE ON "not_found_paths"
        FOR EACH ROW EXECUTE FUNCTION refuse_dismissal()`);
      try {
        expect((await fix()).statusCode).toBe(500);
      } finally {
        await prisma.$executeRawUnsafe(`DROP TRIGGER refuse_dismissal ON "not_found_paths"`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION refuse_dismissal()`);
      }
      expect(await prisma.redirect.count()).toBe(0);

      const res = await fix();
      expect(res.statusCode, res.body).toBe(201);
      const stored = await prisma.notFoundPath.findUniqueOrThrow({ where: { id: row.id } });
      expect(stored.dismissedAt).not.toBeNull();
    });

    async function collect(url: string): Promise<{ id: string; path: string }> {
      await notFound.recordNotFound({ url, method: "GET" });
      const row = await prisma.notFoundPath.findFirstOrThrow();
      return { id: row.id, path: row.path };
    }

    it("S1 201 — the redirect is made and the collected path leaves the queue", async () => {
      const admin = await operator();
      const collected = await collect("/retired-page");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/new-home",
      });
      expect(res.statusCode).toBe(201);
      await expectPersisted("redirect", { sourcePath: collected.path }, { target: "/new-home" });
      await expectPersisted("notFoundPath", { id: collected.id }, {});
      const row = await prisma.notFoundPath.findUniqueOrThrow({ where: { id: collected.id } });
      expect(row.dismissedAt).not.toBeNull();
    });

    it("S2 201 🔴 — the dismissal is audited under the not-found path it removed (#1023)", async () => {
      const admin = await operator();
      const collected = await collect("/also-retired");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/somewhere-else",
      });
      expect((await get("/admin/links/not-found", admin.cookie)).json().total).toBe(0);

      // The metadata is right and ties the two halves together…
      const dismissals = await prisma.auditLog.findMany({
        where: { action: "not_found.dismiss" },
      });
      expect(dismissals).toHaveLength(1);
      expect(dismissals[0]!.metadata).toEqual({
        path: collected.path,
        resolvedByRedirect: res.json().id,
      });

      // …and, inverted by #1023, it is filed under the type its id names. It
      // went through the redirect service's local `audit` helper, which stamps
      // `Redirect` on every row, so this read `"redirect"` over a NotFoundPath
      // id: an auditor filtering dismissals the way `GET /admin/audit-logs`
      // offers missed the main one, and the id could not be followed.
      expect(dismissals[0]!.targetType).toBe("not_found_path");
      expect(dismissals[0]!.targetId).toBe(collected.id);

      // The filter every other dismissal answers to finds this one too — the
      // plain dismiss and the redirect's, side by side.
      const plain = await collect("/just-dismissed");
      await post(`/admin/links/not-found/${plain.id}/dismiss`, admin.cookie!);
      const filed = await prisma.auditLog.findMany({
        where: { targetType: "not_found_path", action: "not_found.dismiss" },
      });
      expect(filed.map((row) => row.targetId).sort()).toEqual([collected.id, plain.id].sort());

      // And the redirect's own row is still the redirect's.
      await expectPersisted(
        "auditLog",
        { action: "redirect.create", targetId: res.json().id },
        { targetType: "redirect" },
      );
    });

    it("S3 201 — the status code and the note come from the body, the source does not", async () => {
      const admin = await operator();
      const collected = await collect("/temporarily-moved");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/elsewhere",
        statusCode: 302,
        note: "seasonal",
      });
      expect(res.json().statusCode).toBe(302);
      expect(res.json().note).toBe("seasonal");
      expect(res.json().sourcePath).toBe(collected.path);
    });

    it("S4 422 — an evasion is refused AND the path stays in the queue", async () => {
      const admin = await operator();
      const collected = await collect("/still-broken");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: `https://${EVIL_HOST}/x`,
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      // A path that leaves the queue without being fixed is the worst outcome
      // here: the operator believes it is handled and nothing is redirecting.
      await expectPersisted("notFoundPath", { id: collected.id }, { dismissedAt: null });
      expect(await prisma.redirect.count()).toBe(0);
    });

    it("S5 409 🔴 — a source already taken is refused AND the path stays in the queue", async () => {
      // The likelier refusal in practice — two operators working the same queue
      // — and it arrives from the uniqueness check rather than from validation,
      // which is a different path through the same function.
      const admin = await operator();
      await makeRedirect(admin.cookie!, { sourcePath: "/taken", target: "/first" });
      const collected = await collect("/taken");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/second",
      });
      expectError(res, 409, "CONFLICT");
      await expectPersisted("notFoundPath", { id: collected.id }, { dismissedAt: null });
      await expectPersisted("redirect", { sourcePath: "/taken" }, { target: "/first" });
    });

    it("S6 — the source is the COLLECTOR's normalisation, proved by what it catches", async () => {
      // Asserting `sourcePath === collected.path` would pass just as well
      // against an implementation that copied the raw URL into both. What makes
      // the claim real is that a later request in a different shape is caught.
      const admin = await operator();
      const collected = await collect("/Marketing/Spring/");
      expect(collected.path).toBe("/marketing/spring");
      await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/campaigns/spring",
      });
      const followed = await get("/MARKETING/SPRING");
      expect(followed.statusCode).toBe(301);
      expect(followed.headers.location).toBe("/campaigns/spring");
    });

    it("S7 400 — the target is required and the source is not accepted as input", async () => {
      const admin = await operator();
      const collected = await collect("/needs-a-target");
      expectValidationError(
        await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {}),
        "target",
      );
      expectValidationError(
        await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
          sourcePath: "/somewhere-i-chose",
          target: "/new",
        }),
        "sourcePath",
      );
    });

    it("S8 404 — a collected id that never existed, and no redirect is made", async () => {
      const admin = await operator();
      expectError(
        await post("/admin/links/not-found/nope/redirect", admin.cookie!, { target: "/new" }),
        404,
        "NOT_FOUND",
      );
      expect(await prisma.redirect.count()).toBe(0);
    });

    it("S9 403 then 401 — and the 401 lands before the body is looked at", async () => {
      const _admin = await operator();
      const collected = await collect("/guarded-fix");
      const path = `/admin/links/not-found/${collected.id}/redirect`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await post(path, withoutIt.cookie!, { target: "/new" }), 403, "FORBIDDEN");
      const guest = expectError(
        await app.inject({ method: "POST", url: path, payload: { nonsense: true } }),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
    });

    it("S10 201 — the created body carries no credential field and no full address", async () => {
      const admin = await operator();
      const collected = await collect("/clean-body");
      const res = await post(`/admin/links/not-found/${collected.id}/redirect`, admin.cookie!, {
        target: "/new",
      });
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });
  });

  describe("GET /admin/links/redirects — every rule, newest first", () => {
    it("S2 200 — an instance with no redirects answers an empty page, not a 404", async () => {
      const admin = await operator();
      expect((await get("/admin/links/redirects", admin.cookie)).json()).toEqual({
        redirects: [],
        total: 0,
        page: 1,
        pageSize: 20,
      });
    });

    it("S3 200 — pages tile: two then one, and total stays three", async () => {
      const admin = await operator();
      for (const source of ["/a", "/b", "/c"]) {
        await makeRedirect(admin.cookie!, { sourcePath: source, target: "/z" });
      }
      const one = await get("/admin/links/redirects?page=1&pageSize=2", admin.cookie);
      const two = await get("/admin/links/redirects?page=2&pageSize=2", admin.cookie);
      expect(one.json().redirects).toHaveLength(2);
      expect(two.json().redirects).toHaveLength(1);
      expect([one.json().total, two.json().total]).toEqual([3, 3]);
      const seen = [...one.json().redirects, ...two.json().redirects].map(
        (row: { id: string }) => row.id,
      );
      expect(new Set(seen).size, "no row on both pages").toBe(3);
    });

    it("S6 200 — sorts by the order the resolver reads pattern rules in", async () => {
      // A pattern set is an ORDERED scan, so a list in insertion order shows
      // something the resolver does not do.
      const admin = await operator();
      for (const [source, sortOrder] of [
        ["/thirty/*", 30],
        ["/ten/*", 10],
        ["/twenty/*", 20],
      ] as const) {
        await makeRedirect(admin.cookie!, {
          sourcePath: source,
          target: "/landing",
          matchKind: "pattern",
          sortOrder,
        });
      }
      const res = await get("/admin/links/redirects?sort=sortOrder", admin.cookie);
      expect(res.json().redirects.map((row: { sortOrder: number }) => row.sortOrder)).toEqual([
        10, 20, 30,
      ]);
    });

    it("S7 200 — filters by the state a rule is parked in", async () => {
      const admin = await operator();
      await makeRedirect(admin.cookie!, { sourcePath: "/live", target: "/z" });
      const parked = await makeRedirect(admin.cookie!, {
        sourcePath: "/parked",
        target: "/z",
        enabled: false,
      });
      const off = await get("/admin/links/redirects?enabled=false", admin.cookie);
      expect(off.json().total).toBe(1);
      expect(off.json().redirects[0].id).toBe(parked.json().id);
    });

    it("S8 200 — the search is lower-cased, because the stored source is", async () => {
      const admin = await operator();
      await makeRedirect(admin.cookie!, { sourcePath: "/Marketing/Spring", target: "/z" });
      const res = await get("/admin/links/redirects?search=MARKETING", admin.cookie);
      expect(res.json().total).toBe(1);
      expect(res.json().redirects[0].sourcePath).toBe("/marketing/spring");
    });

    it("S9 400 — refuses the bounds, the enums and the unknown key", async () => {
      const admin = await operator();
      expectValidationError(await get("/admin/links/redirects?page=0", admin.cookie), "page");
      expectValidationError(
        await get("/admin/links/redirects?pageSize=101", admin.cookie),
        "pageSize",
      );
      expectValidationError(await get("/admin/links/redirects?sort=bogus", admin.cookie), "sort");
      expectValidationError(
        await get("/admin/links/redirects?provenance=OTHER", admin.cookie),
        "provenance",
      );
      expectValidationError(await get("/admin/links/redirects?nope=1", admin.cookie), "nope");
    });

    it("S11 200 — no credential field and no full address", async () => {
      const admin = await operator();
      await makeRedirect(admin.cookie!);
      const res = await get("/admin/links/redirects", admin.cookie);
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });

    it("S12 403 then 401 — the capability, then the session", async () => {
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await get("/admin/links/redirects", withoutIt.cookie), 403, "FORBIDDEN");
      const guest = expectError(
        await get("/admin/links/redirects", asGuest().cookie),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
    });
  });

  describe("POST /admin/links/redirects — the open-redirect surface", () => {
    it("S1 201 — the defaults are exact and 301, and the row says so", async () => {
      const admin = await operator();
      const res = await makeRedirect(admin.cookie!);
      expect([res.json().statusCode, res.json().matchKind, res.json().targetKind]).toEqual([
        301,
        "exact",
        "internal",
      ]);
      await expectPersisted(
        "redirect",
        { sourcePath: "/old" },
        {
          target: "/new",
          statusCode: 301,
          matchKind: "exact",
          enabled: true,
          provenance: "MANUAL",
          hitCount: 0,
          createdById: admin.id,
        },
      );
    });

    it("S2 201 — a second happy path with different values, not one golden case", async () => {
      const admin = await operator();
      const res = await makeRedirect(admin.cookie!, {
        sourcePath: "/seasonal",
        target: "/campaigns/winter",
        statusCode: 302,
        enabled: false,
        note: "until January",
        sortOrder: 5,
      });
      expect(res.statusCode).toBe(201);
      await expectPersisted(
        "redirect",
        { sourcePath: "/seasonal" },
        {
          statusCode: 302,
          enabled: false,
          note: "until January",
          sortOrder: 5,
        },
      );
    });

    it("S6 400 — a 307 through the ROUTE is refused by the schema, naming the field", async () => {
      // The existing AC4 test asserts `>= 400` over seven codes, which cannot
      // tell the schema's 400 from the service's 422. This one names the layer.
      const admin = await operator();
      expectValidationError(
        await post("/admin/links/redirects", admin.cookie!, {
          sourcePath: "/old",
          target: "/new",
          statusCode: 307,
        }),
        "statusCode",
      );
    });

    it("S7 422 — and a 307 through the SERVICE is refused by the layer below it", async () => {
      // The automatic paths (a slug change, the importer) never see the schema.
      // Neither does an internal caller. So the service carries the same rule,
      // and a route-only test would be green against a service that had lost it.
      const admin = await operator();
      await expect(
        redirectService.createRedirect(
          { id: admin.id, capabilities: NO_CAPABILITIES },
          { sourcePath: "/old", target: "/new", statusCode: 307 },
          "https://ourdomain.example",
        ),
      ).rejects.toMatchObject({ statusCode: 422 });
      expect(await prisma.redirect.count()).toBe(0);
    });

    it("S8 422 and 400 — a source that is not a path, a missing field, an unknown key", async () => {
      const admin = await operator();
      const notAPath = await post("/admin/links/redirects", admin.cookie!, {
        sourcePath: `https://${EVIL_HOST}/x`,
        target: "/new",
      });
      const envelope = expectError(notAPath, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(["sourcePath"]);
      expectValidationError(await post("/admin/links/redirects", admin.cookie!, {}), "sourcePath");
      expectValidationError(
        await post("/admin/links/redirects", admin.cookie!, {
          sourcePath: "/old",
          target: "/new",
          nope: 1,
        }),
        "nope",
      );
    });

    it("S9 409 — a duplicate arriving in a different shape is still a duplicate", async () => {
      // Only true if both went through the same normalisation, which is why the
      // assertion is the refusal rather than a string comparison.
      const admin = await operator();
      await makeRedirect(admin.cookie!, { sourcePath: "/old", target: "/new" });
      expectError(
        await post("/admin/links/redirects", admin.cookie!, {
          sourcePath: "/OLD/",
          target: "/other",
        }),
        409,
        "CONFLICT",
      );
      expect(await prisma.redirect.count()).toBe(1);
    });

    it("S11 409 — the ring that no single write creates", async () => {
      const admin = await operator();
      await makeRedirect(admin.cookie!, { sourcePath: "/a", target: "/b" });
      await makeRedirect(admin.cookie!, { sourcePath: "/b", target: "/c" });
      // Each of those is perfectly legal. This one closes the ring, and every
      // write walks FORWARD from its target to find out.
      expectError(
        await post("/admin/links/redirects", admin.cookie!, { sourcePath: "/c", target: "/a" }),
        409,
        "CONFLICT",
      );
      expect(await prisma.redirect.count()).toBe(2);
    });

    it("S13 403 then 401 — and the 401 lands before the body is looked at", async () => {
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(
        await post("/admin/links/redirects", withoutIt.cookie!, {
          sourcePath: "/old",
          target: "/new",
        }),
        403,
        "FORBIDDEN",
      );
      const guest = expectError(
        await app.inject({
          method: "POST",
          url: "/admin/links/redirects",
          payload: { nonsense: true },
        }),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
    });

    it("S14 201 — the created body carries no credential field and no full address", async () => {
      const admin = await operator();
      const res = await makeRedirect(admin.cookie!);
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });
  });

  describe("GET /admin/links/redirects/{id} — one rule", () => {
    it("S1 200 — the whole shape for an exact internal redirect", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const res = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect([body.sourcePath, body.target, body.targetKind, body.statusCode]).toEqual([
        "/old",
        "/new",
        "internal",
        301,
      ]);
      expect(body.provenance).toBe("MANUAL");
      expect(body.actor.id).toBe(admin.id);
    });

    it("S2 200 — the read and the create describe the row identically", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const read = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expect(read.json()).toEqual(created.json());
    });

    it("S3 200 — a pattern rule reports its kind and the order it is read in", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!, {
        sourcePath: "/archive/*",
        target: "/news",
        matchKind: "pattern",
        sortOrder: 7,
      });
      const res = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expect([res.json().matchKind, res.json().sortOrder]).toEqual(["pattern", 7]);
    });

    it("S4 200 — a redirect nobody made is attributed to nobody", async () => {
      // An automatic redirect was written by a slug change. Naming whoever
      // saved the entry would look right on screen and be a small lie in an
      // audited surface — the kind discovered by somebody being asked why they
      // made a redirect they did not make.
      const generated = await prisma.redirect.create({
        data: {
          sourcePath: "/renamed-away",
          target: "/renamed-to",
          targetKind: "internal",
          statusCode: 301,
          provenance: "AUTOMATIC",
        },
      });
      const admin = await operator();
      const res = await get(`/admin/links/redirects/${generated.id}`, admin.cookie);
      expect(res.json().provenance).toBe("AUTOMATIC");
      expect(res.json().createdById).toBeNull();
      expect(res.json().actor).toBeNull();
    });

    it("S5 200 — an allow-listed external target keeps its absolute form", async () => {
      await allowHost("partner.example");
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!, {
        sourcePath: "/partner",
        target: "https://partner.example/landing",
      });
      const res = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expect(res.json().targetKind).toBe("external");
      expect(res.json().target).toBe("https://partner.example/landing");
    });

    it("S6 404 — an invented id and a deleted one answer identically", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const invented = await get("/admin/links/redirects/never-existed", admin.cookie);
      expectError(invented, 404, "NOT_FOUND");
      await del(`/admin/links/redirects/${created.json().id}`, admin.cookie!);
      const deleted = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expectError(deleted, 404, "NOT_FOUND");
      expect(deleted.json()).toEqual(invented.json());
    });

    it("S7 200 — no credential field and no full address", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const res = await get(`/admin/links/redirects/${created.json().id}`, admin.cookie);
      expectNoPii(res.json());
      expect(res.body).not.toContain(admin.email);
    });

    it("S8 403 then 401 — the capability, then the session", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const path = `/admin/links/redirects/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await get(path, withoutIt.cookie), 403, "FORBIDDEN");
      expect((await get(path, customer.cookie)).statusCode).toBe(403);
      expectError(await get(path, asGuest().cookie), 401, "UNAUTHORIZED");
    });
  });

  describe("PATCH /admin/links/redirects/{id} — change one", () => {
    it("S1 200 — disabling it writes the column AND stops the site redirecting", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      expect((await get("/old")).statusCode).toBe(301);

      const res = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
        enabled: false,
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted("redirect", { sourcePath: "/old" }, { enabled: false });
      // The row and the response both saying false does not prove the site
      // stopped redirecting: resolution reads the column through a cache, and a
      // cache that was not busted would leave both assertions green while every
      // visitor kept being sent on.
      expect((await get("/old")).statusCode).toBe(404);
    });

    it("S2 200 — a target and a note are written and nothing else moves", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const res = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
        target: "/elsewhere",
        note: "moved again",
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted(
        "redirect",
        { id: created.json().id },
        {
          target: "/elsewhere",
          note: "moved again",
          sourcePath: "/old",
          statusCode: 301,
        },
      );
      expect((await get("/old")).headers.location).toBe("/elsewhere");
    });

    it("S3 200 and 400 — the status code can change between the two allowed, and no further", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const ok = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
        statusCode: 302,
      });
      expect(ok.json().statusCode).toBe(302);
      expectValidationError(
        await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
          statusCode: 307,
        }),
        "statusCode",
      );
      await expectPersisted("redirect", { id: created.json().id }, { statusCode: 302 });
    });

    it("S5 409 — a patch changing only the TARGET into the row own source", async () => {
      // Validated against the field that was NOT sent. An implementation that
      // checked only the supplied fields would pass this or S6, never both.
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      expectError(
        await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
          target: "/old",
        }),
        409,
        "CONFLICT",
      );
      await expectPersisted("redirect", { id: created.json().id }, { target: "/new" });
    });

    it("S6 409 — a patch changing only the SOURCE to the row own target", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      expectError(
        await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
          sourcePath: "/new",
        }),
        409,
        "CONFLICT",
      );
      await expectPersisted("redirect", { id: created.json().id }, { sourcePath: "/old" });
    });

    it("S7 409 — moving a source onto another rule source changes neither", async () => {
      const admin = await operator();
      const first = await makeRedirect(admin.cookie!, { sourcePath: "/one", target: "/z" });
      const second = await makeRedirect(admin.cookie!, { sourcePath: "/two", target: "/y" });
      expectError(
        await patch(`/admin/links/redirects/${second.json().id}`, admin.cookie!, {
          sourcePath: "/one",
        }),
        409,
        "CONFLICT",
      );
      await expectPersisted("redirect", { id: first.json().id }, { sourcePath: "/one" });
      await expectPersisted("redirect", { id: second.json().id }, { sourcePath: "/two" });
    });

    it("S8 400 — an empty patch, an unknown key, and a status code out of range", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const path = `/admin/links/redirects/${created.json().id}`;
      // `minProperties` is a whole-object keyword, so the mapper has no field to
      // blame and names `_`. An operator reading it learns nothing; the `_` is
      // the contract rather than a test artefact.
      expectValidationError(await patch(path, admin.cookie!, {}), "_");
      expectValidationError(await patch(path, admin.cookie!, { nope: 1 }), "nope");
      expectValidationError(await patch(path, admin.cookie!, { statusCode: 200 }), "statusCode");
    });

    it("S9 200 — rewriting a source to its own current value is not a loop", async () => {
      // `excludeId` keeps a row from walking into itself. Without it every
      // no-op patch would be a 409.
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const res = await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, {
        sourcePath: "/old",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().sourcePath).toBe("/old");
    });

    it("S10 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(
        await patch("/admin/links/redirects/nope", admin.cookie!, { enabled: false }),
        404,
        "NOT_FOUND",
      );
    });

    it("S11 200 — audited with the actor and the resulting state", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      await patch(`/admin/links/redirects/${created.json().id}`, admin.cookie!, { enabled: false });
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "redirect", action: "redirect.update" },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actorId).toBe(admin.id);
      expect(rows[0]!.metadata).toMatchObject({
        sourcePath: "/old",
        target: "/new",
        statusCode: 301,
        enabled: false,
      });
    });

    it("S12 403 then 401 — and the 401 lands before the body is looked at", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const path = `/admin/links/redirects/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      expectError(await patch(path, withoutIt.cookie!, { enabled: false }), 403, "FORBIDDEN");
      const guest = expectError(
        await app.inject({ method: "PATCH", url: path, payload: { nonsense: true } }),
        401,
        "UNAUTHORIZED",
      );
      expect(guest.details?.fields).toBeUndefined();
      await expectPersisted("redirect", { id: created.json().id }, { enabled: true });
    });
  });

  describe("DELETE /admin/links/redirects/{id} — retire a rule", () => {
    it("S1 204 — an empty body, and the row is gone for good", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const res = await del(`/admin/links/redirects/${created.json().id}`, admin.cookie!);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      await expectGone("redirect", { id: created.json().id });
    });

    it("S2 204 — and the site stops redirecting, not just the list", async () => {
      // Resolution reads through a Redis cache with a TTL. A delete that removed
      // the row and did not bust would send every visitor on for as long as the
      // TTL, while the operator looked at a list that no longer contained it.
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      expect((await get("/old")).statusCode).toBe(301);
      await del(`/admin/links/redirects/${created.json().id}`, admin.cookie!);
      expect((await get("/old")).statusCode).toBe(404);
    });

    it("S3 204 then 404 — a second delete has no row to act on", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const path = `/admin/links/redirects/${created.json().id}`;
      expect((await del(path, admin.cookie!)).statusCode).toBe(204);
      expectError(await del(path, admin.cookie!), 404, "NOT_FOUND");
    });

    it("S4 404 — an id that never existed", async () => {
      const admin = await operator();
      expectError(await del("/admin/links/redirects/nope", admin.cookie!), 404, "NOT_FOUND");
    });

    it("S5 204 — the audit keeps the traffic figure the delete destroyed", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      await prisma.redirect.update({
        where: { id: created.json().id },
        data: { hitCount: 42 },
      });
      await del(`/admin/links/redirects/${created.json().id}`, admin.cookie!);
      const rows = await prisma.auditLog.findMany({
        where: { targetType: "redirect", action: "redirect.delete" },
      });
      expect(rows).toHaveLength(1);
      // "Was this still earning its keep" is a question asked after the fact,
      // and the audit row is the only place the answer survives.
      expect(rows[0]!.metadata).toEqual({
        sourcePath: "/old",
        target: "/new",
        hitCount: 42,
      });
    });

    it("S6 204 — a generated redirect is not a privileged kind", async () => {
      const generated = await prisma.redirect.create({
        data: {
          sourcePath: "/auto-old",
          target: "/auto-new",
          targetKind: "internal",
          statusCode: 301,
          provenance: "AUTOMATIC",
        },
      });
      const admin = await operator();
      expect((await del(`/admin/links/redirects/${generated.id}`, admin.cookie!)).statusCode).toBe(
        204,
      );
      await expectGone("redirect", { id: generated.id });
    });

    it("S7 403 then 401 — and the row is still there afterwards", async () => {
      const admin = await operator();
      const created = await makeRedirect(admin.cookie!);
      const path = `/admin/links/redirects/${created.json().id}`;
      const withoutIt = await asAdminWithout(app, "content:manage");
      const customer = await asUser(app);
      expectError(await del(path, withoutIt.cookie!), 403, "FORBIDDEN");
      expect((await del(path, customer.cookie!)).statusCode).toBe(403);
      // A 403 proves the guard answered; it does not prove the guard answered
      // BEFORE the work. Since #78 the guards run in onRequest, so the ordering
      // is structural — this asserts the consequence anyway, because that is
      // what somebody loses by moving a check into a handler.
      await expectPersisted("redirect", { id: created.json().id }, {});
    });
  });
});
