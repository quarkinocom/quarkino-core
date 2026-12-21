import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectGone, expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.62 — admin saved views (#631).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-saved-views.test.ts` (M21 T21.4) proves that a
 * PRIVATE view is invisible to another admin, that scope ALL is visible to any
 * admin holding the resource capability and to nobody without it, that scope
 * ROLE is visible only to admins sharing the owner's role, that only the owner
 * may mutate a shared view (403) while another's private view is a 404, that a
 * duplicate name is a 409, that an oversized query is a 400, that team and
 * private defaults are independent and single per audience, and that views
 * cascade on owner delete. That is the whole of AC 1, AC 2 and AC 3.
 *
 * `test/integration/saved-view-ownership.test.ts` proves what erasure does to
 * a shared view whose author is gone (#689).
 *
 * This file takes what those do not reach: AC 4 stated as a property rather
 * than assumed, the round-trips, and the two places where the code and its own
 * comments disagree.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

const BASE = "/admin/saved-views";
const RESOURCE = "orders";
/** The capability `orders` maps to in `ADMIN_RESOURCES`. */
const NEEDED = ["orders:manage"] as const;
/** A real capability that is not the one this resource needs. */
const OTHER = ["media:manage"] as const;

describe("admin saved views (T30.62)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const holder = () => asAdminWithCapability(app, NEEDED as never);
  /**
   * An admin who holds a capability, just not this resource's.
   *
   * Used two ways, and the difference is the point. As an OUTSIDER they are the
   * 403 on the read path. As an OWNER of a row on this resource they model the
   * state a revoked capability leaves behind — the view outlives the grant —
   * which is what the scenarios for #940 are about.
   */
  const nonHolder = () => asAdminWithCapability(app, OTHER as never);

  async function seedView(
    ownerId: string,
    over: Record<string, unknown> = {},
  ): Promise<{ id: string; name: string }> {
    return prisma.savedView.create({
      data: {
        ownerId,
        resource: RESOURCE,
        name: `view-${Math.random().toString(36).slice(2, 8)}`,
        query: { status: "PAID" },
        scope: "PRIVATE",
        isDefault: false,
        ...over,
      },
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/saved-views/ — the views visible for a resource", () => {
    it("S1 200 — the query blob comes back exactly as it went in (AC4)", async () => {
      // AC 4 asks whether a view whose filter references something the caller
      // cannot see becomes a data-leak side channel. It cannot, and the reason
      // is structural rather than defensive: `query` is OPAQUE. The service
      // stores it, caps its size and returns it, and never interprets it. The
      // panel replays it as query parameters against the resource's own list
      // endpoint, which applies the caller's own authorisation.
      //
      // So the property to assert is that the blob is carried, not filtered —
      // a service that started interpreting it would be the change that makes
      // AC 4 a real question, and this scenario is what would notice.
      const actor = await holder();
      const nested = { status: "PAID", createdAt: { gte: "2026-01-01" }, tags: ["a", "b"] };
      await prisma.savedView.create({
        data: {
          ownerId: actor.id,
          resource: RESOURCE,
          name: "complex",
          query: nested,
          scope: "PRIVATE",
        },
      });

      const res = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { views: { name: string; query: unknown; mine: boolean }[] };
      const view = body.views.find((v) => v.name === "complex")!;
      expect(view.query).toEqual(nested);
      expect(view.mine).toBe(true);
    });

    it("S2 200 — `mine` separates the caller's own views from shared ones", async () => {
      const actor = await holder();
      const colleague = await holder();
      await seedView(actor.id, { name: "mine" });
      await seedView(colleague.id, { name: "theirs", scope: "ALL" });

      const res = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: actor.cookie! },
      });
      const views = (res.json() as { views: { name: string; mine: boolean }[] }).views;
      expect(views.find((v) => v.name === "mine")!.mine).toBe(true);
      expect(views.find((v) => v.name === "theirs")!.mine).toBe(false);
    });

    it("S3 400 — a resource nobody declares", async () => {
      const actor = await holder();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}?resource=unicorns`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S4 403 — an admin without this resource's capability", async () => {
      // The read side of the gate, and the precondition every #940 scenario
      // below asserts before doing anything else.
      const other = await nonHolder();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S5 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}?resource=${RESOURCE}` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/saved-views/ — creating one", () => {
    it("S1 201 — the round-trip, and a view is PRIVATE unless it says otherwise", async () => {
      const actor = await holder();
      const query = { status: "PAID", q: "ada" };
      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { resource: RESOURCE, name: "  padded name  ", query },
      });
      expect(res.statusCode).toBe(201);
      const created = res.json() as { id: string };

      const row = await expectPersisted(
        "savedView",
        { id: created.id },
        // The default matters: a view that arrived shared would publish a
        // half-built filter to every admin holding the capability.
        { ownerId: actor.id, resource: RESOURCE, scope: "PRIVATE", isDefault: false },
      );
      // The name is trimmed on the way in, so two views differing only by
      // padding collide on the duplicate check rather than both existing.
      expect((row as { name: string }).name).toBe("padded name");
      expect((row as { query: unknown }).query).toEqual(query);
    });

    it("S2 400 — the query cap counts the unit it names (#941)", async () => {
      // `MAX_QUERY_BYTES` is 8192 and the check was `JSON.stringify(query).length`,
      // which counts UTF-16 code units. For ASCII the two agree, which is why it
      // read as correct. Persian is two UTF-8 bytes per character, so the real
      // ceiling was about twice the stated one — and Persian is this instance's
      // normal case, not its exotic one.
      //
      // 🔴 The payload is chosen to STRADDLE the cap: under it by the old
      // measure, over it by the new one. A string that is over by both would be
      // refused by either implementation, and would pin nothing.
      const actor = await holder();
      const persian = "ت".repeat(5000);
      const serialised = JSON.stringify({ q: persian });
      expect(serialised.length, "under the cap in code units").toBeLessThan(8192);
      expect(Buffer.byteLength(serialised, "utf8"), "over it in bytes").toBeGreaterThan(8192);

      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { resource: RESOURCE, name: "persian", query: { q: persian } },
      });
      expect(res.statusCode).toBe(400);
      expect(await prisma.savedView.count({ where: { name: "persian" } })).toBe(0);
    });

    it("S2b 201 — and the same alphabet UNDER the cap is still accepted", async () => {
      // The control. Without it, a check that refused every non-ASCII query
      // would satisfy S2 and would make saved views unusable in the language
      // this instance is written for — which is the opposite defect and just as
      // invisible from a status code.
      const actor = await holder();
      const persian = "ت".repeat(3000);
      expect(Buffer.byteLength(JSON.stringify({ q: persian }), "utf8")).toBeLessThan(8192);

      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { resource: RESOURCE, name: "persian-ok", query: { q: persian } },
      });
      expect(res.statusCode).toBe(201);
      expect(await prisma.savedView.count({ where: { name: "persian-ok" } })).toBe(1);
    });

    it("S3 400 — a name that is only whitespace, and nothing is written", async () => {
      const actor = await holder();
      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { resource: RESOURCE, name: "   ", query: {} },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("savedView", {}, 0);
    });

    it("S4 400 — a resource nobody declares, and nothing is written", async () => {
      const actor = await holder();
      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload: { resource: "unicorns", name: "n", query: {} },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("savedView", {}, 0);
    });

    it("S5 409 — a second view with the same name for the same owner and resource", async () => {
      const actor = await holder();
      const payload = { resource: RESOURCE, name: "duplicate", query: {} };
      expect(
        (
          await app.inject({
            method: "POST",
            url: BASE,
            headers: { cookie: actor.cookie! },
            payload,
          })
        ).statusCode,
      ).toBe(201);
      const again = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: actor.cookie! },
        payload,
      });
      expectError(again, 409);
      // The conflict is per OWNER: a colleague may use the same name.
      const colleague = await holder();
      const theirs = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: colleague.cookie! },
        payload,
      });
      expect(theirs.statusCode).toBe(201);
      await expectRowCount("savedView", { name: "duplicate" }, 2);
    });

    it("S6 403 — an admin without this resource's capability, and nothing is written", async () => {
      const other = await nonHolder();
      const res = await app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie: other.cookie! },
        payload: { resource: RESOURCE, name: "n", query: {} },
      });
      expect(res.statusCode).toBe(403);
      await expectRowCount("savedView", {}, 0);
    });

    it("S7 401 — no cookie, and nothing is written", async () => {
      const res = await app.inject({
        method: "POST",
        url: BASE,
        payload: { resource: RESOURCE, name: "n", query: {} },
      });
      expect(res.statusCode).toBe(401);
      await expectRowCount("savedView", {}, 0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PATCH /admin/saved-views/{id} — editing one", () => {
    it("🔴 F-307: moving a default view to another scope leaves one default per audience", async () => {
      const actor = await holder();
      const teamDefault = await seedView(actor.id, {
        name: "team default",
        scope: "ALL",
        isDefault: true,
      });
      const mine = await seedView(actor.id, { name: "my default", isDefault: true });

      // Mine becomes shared: it is the default in an audience that already has one.
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${mine.id}`,
        headers: { cookie: actor.cookie! },
        payload: { scope: "ALL" },
      });
      expect(res.statusCode).toBe(200);
      expect(
        await prisma.savedView.count({
          where: { resource: RESOURCE, scope: "ALL", isDefault: true },
        }),
      ).toBe(1);
      // The one that moved wins, as setting a default does, and the other yields.
      await expectPersisted("savedView", { id: mine.id }, { isDefault: true, scope: "ALL" });
      await expectPersisted("savedView", { id: teamDefault.id }, { isDefault: false });
    });

    it("🔴 F-306: a shared view whose owner is gone is changed or removed by an operator who manages settings", async () => {
      const owner = await holder();
      const view = await seedView(owner.id, { name: "orphan", scope: "ALL" });
      await prisma.savedView.update({ where: { id: view.id }, data: { ownerId: null } });

      // Reaches the screen, and nothing more: still nobody's to change.
      const plain = await holder();
      const denied = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: plain.cookie! },
        payload: { name: "taken" },
      });
      expect(denied.statusCode).toBe(403);
      await expectPersisted("savedView", { id: view.id }, { name: "orphan" });

      const steward = await asAdminWithCapability(app, [...NEEDED, "settings:manage"] as never);
      const renamed = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: steward.cookie! },
        payload: { name: "adopted" },
      });
      expect(renamed.statusCode, renamed.body.slice(0, 200)).toBe(200);
      await expectPersisted("savedView", { id: view.id }, { name: "adopted" });

      const removed = await app.inject({
        method: "DELETE",
        url: `${BASE}/${view.id}`,
        headers: { cookie: steward.cookie! },
      });
      expect(removed.statusCode).toBe(204);
      await expectGone("savedView", { id: view.id });
    });

    it("S1 200 — the round-trip: name, query and scope", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
        payload: { name: "renamed", query: { status: "REFUNDED" }, scope: "ALL" },
      });
      expect(res.statusCode).toBe(200);
      const row = await expectPersisted(
        "savedView",
        { id: view.id },
        { name: "renamed", scope: "ALL" },
      );
      expect((row as { query: unknown }).query).toEqual({ status: "REFUNDED" });
    });

    it("S2 403 — the owner may NOT edit after losing the resource capability (#940)", async () => {
      // `assertResourceAllowed` says callers use it "before any read/write", and
      // `updateSavedView` did not call it. Ownership survives a revocation;
      // reach does not. The precondition is asserted first, so this scenario
      // cannot be misread as "this admin has no restrictions".
      const stranded = await nonHolder();
      const view = await seedView(stranded.id, { scope: "ALL" });

      const denied = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: stranded.cookie! },
      });
      expect(denied.statusCode).toBe(403);

      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: stranded.cookie! },
        payload: { name: "edited without the capability" },
      });
      expect(res.statusCode).toBe(403);
      // The status is the smaller half: the name is what says the refusal
      // happened before the write.
      await expectPersisted("savedView", { id: view.id }, { name: view.name });
    });

    it("S3 404 — another admin's PRIVATE view is not found, not forbidden", async () => {
      // The distinction is deliberate and worth pinning: a 403 would confirm the
      // view exists, which is the one thing a private view must not tell a
      // stranger.
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "PRIVATE", name: "secret" });
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
        payload: { name: "hijacked" },
      });
      expectError(res, 404);
      await expectPersisted("savedView", { id: view.id }, { name: "secret" });
    });

    it("S4 403 — a SHARED view the caller can see but does not own", async () => {
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "ALL", name: "team view" });
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
        payload: { name: "hijacked" },
      });
      expectError(res, 403);
      await expectPersisted("savedView", { id: view.id }, { name: "team view" });
    });

    it("S5 400 — a name that is only whitespace", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
        payload: { name: "   " },
      });
      expect(res.statusCode).toBe(400);
      await expectPersisted("savedView", { id: view.id }, { name: view.name });
    });

    it("S6 404 — an id that is not a view", async () => {
      const actor = await holder();
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/00000000-0000-4000-8000-000000000000`,
        headers: { cookie: actor.cookie! },
        payload: { name: "x" },
      });
      expectError(res, 404);
    });

    it("S7 401 — no cookie", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${view.id}`,
        payload: { name: "x" },
      });
      expect(res.statusCode).toBe(401);
      await expectPersisted("savedView", { id: view.id }, { name: view.name });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("DELETE /admin/saved-views/{id} — removing one", () => {
    it("S1 204 — the round-trip: the row is gone", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(204);
      await expectGone("savedView", { id: view.id });
    });

    it("S2 403 — a shared view others rely on survives the capability going (#940)", async () => {
      const stranded = await nonHolder();
      const view = await seedView(stranded.id, { scope: "ALL", name: "the team's view" });

      const denied = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: stranded.cookie! },
      });
      expect(denied.statusCode).toBe(403);

      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${view.id}`,
        headers: { cookie: stranded.cookie! },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("savedView", { id: view.id }, { name: "the team's view" });
    });

    it("S3 404 — another admin's PRIVATE view, and it survives", async () => {
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "PRIVATE" });
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 404);
      await expectPersisted("savedView", { id: view.id }, {});
    });

    it("S4 403 — a SHARED view the caller does not own, and it survives", async () => {
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "ALL" });
      const res = await app.inject({
        method: "DELETE",
        url: `${BASE}/${view.id}`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 403);
      await expectPersisted("savedView", { id: view.id }, {});
    });

    it("S5 401 — no cookie, and it survives", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({ method: "DELETE", url: `${BASE}/${view.id}` });
      expect(res.statusCode).toBe(401);
      await expectPersisted("savedView", { id: view.id }, {});
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/saved-views/{id}/default — the audience's default", () => {
    it("S1 200 — exactly one default survives for the audience (AC3)", async () => {
      const actor = await holder();
      const first = await seedView(actor.id, { name: "first", isDefault: true });
      const second = await seedView(actor.id, { name: "second" });

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${second.id}/default`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted("savedView", { id: second.id }, { isDefault: true });
      await expectPersisted("savedView", { id: first.id }, { isDefault: false });
      // Asserted as a COUNT and not only as two rows: the invariant is "exactly
      // one", and two rows read individually cannot see a third.
      await expectRowCount(
        "savedView",
        { resource: RESOURCE, scope: "PRIVATE", isDefault: true },
        1,
      );
    });

    it("S2 200 — a private default and a team default are independent (AC3)", async () => {
      const actor = await holder();
      const mine = await seedView(actor.id, { name: "my default", isDefault: true });
      const team = await seedView(actor.id, { name: "team default", scope: "ALL" });

      await app.inject({
        method: "POST",
        url: `${BASE}/${team.id}/default`,
        headers: { cookie: actor.cookie! },
      });
      await expectPersisted("savedView", { id: team.id }, { isDefault: true });
      // Promoting the team default must not demote the caller's own.
      await expectPersisted("savedView", { id: mine.id }, { isDefault: true });
    });

    it("S3 403 — an admin who cannot see the screen cannot demote its team default (#940)", async () => {
      // The sharpest of the three #940 cases, and the reason the gate belongs in
      // `requireOwnedView` rather than on three call sites. `setDefaultView`
      // clears the whole audience for an ALL-scoped view — `{ resource, scope:
      // "ALL" }`, regardless of owner — so this was a write against every admin
      // who CAN see the resource, made by one who cannot.
      const stranded = await nonHolder();
      const colleague = await holder();
      const theirs = await seedView(colleague.id, {
        name: "the team default",
        scope: "ALL",
        isDefault: true,
      });
      const strandedView = await seedView(stranded.id, { name: "stranded's", scope: "ALL" });

      const denied = await app.inject({
        method: "GET",
        url: `${BASE}?resource=${RESOURCE}`,
        headers: { cookie: stranded.cookie! },
      });
      expect(denied.statusCode).toBe(403);

      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${strandedView.id}/default`,
        headers: { cookie: stranded.cookie! },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("savedView", { id: strandedView.id }, { isDefault: false });
      // The colleague's team default still stands, and they never had to act.
      await expectPersisted("savedView", { id: theirs.id }, { isDefault: true });
    });

    it("S4 404 — another admin's PRIVATE view", async () => {
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "PRIVATE" });
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${view.id}/default`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 404);
      await expectPersisted("savedView", { id: view.id }, { isDefault: false });
    });

    it("S5 403 — a SHARED view the caller does not own", async () => {
      const actor = await holder();
      const owner = await holder();
      const view = await seedView(owner.id, { scope: "ALL" });
      const res = await app.inject({
        method: "POST",
        url: `${BASE}/${view.id}/default`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 403);
      await expectPersisted("savedView", { id: view.id }, { isDefault: false });
    });

    it("S6 401 — no cookie", async () => {
      const actor = await holder();
      const view = await seedView(actor.id);
      const res = await app.inject({ method: "POST", url: `${BASE}/${view.id}/default` });
      expect(res.statusCode).toBe(401);
      await expectPersisted("savedView", { id: view.id }, { isDefault: false });
    });
  });
  // ───────────────────────────────────────────────────────────────────────────
  /**
   * Report favourites (#406): `resource: "reports"`.
   *
   * The one resource whose views are gated one by one. Each names a report, and
   * each report has its own permission (`orders.report`, `inventory_cost.report`,
   * …), so a favourite is listed, readable and writable exactly while its
   * report can be run. A favourite of a report the caller cannot run answers
   * like one that does not exist.
   */
  describe("resource `reports` — report favourites, gated by each report's own permission (#406)", () => {
    /** Runs the order reports, not the margin report. */
    const ORDERS = ["orders:manage"] as const;
    /** Runs the order reports and the margin report. */
    const MARGIN = ["orders:manage", "inventory_cost:manage"] as const;
    const REVENUE = "commerce.revenue_over_time";
    const MARGIN_REPORT = "commerce.margin";

    const list = (cookie: string) =>
      app.inject({ method: "GET", url: `${BASE}?resource=reports`, headers: { cookie } });
    const create = (cookie: string, payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: BASE,
        headers: { cookie },
        payload: { resource: "reports", name: `fav-${Math.random()}`, ...payload },
      });
    const names = (res: { json: () => { views: { name: string }[] } }) =>
      res
        .json()
        .views.map((view) => view.name)
        .sort();

    /** Take a capability from the actor's minted role, as a revocation does. */
    async function revoke(userId: string, capability: string) {
      const { roleId } = await prisma.roleAssignment.findFirstOrThrow({ where: { userId } });
      await prisma.roleCapability.deleteMany({ where: { roleId, capability } });
      const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
      await invalidateUser(userId);
    }

    it("R1 201 — a favourite stores its report and the report's own query, and lists back", async () => {
      const actor = await asAdminWithCapability(app, ORDERS as never);
      const query = { reportKey: REVENUE, window: "last_30_days", granularity: "week" };

      const res = await create(actor.cookie!, { name: "Weekly revenue", query, isDefault: true });

      expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
      expect(res.json()).toMatchObject({ resource: "reports", query, isDefault: true, mine: true });
      const listed = await list(actor.cookie!);
      expect(listed.statusCode).toBe(200);
      expect(listed.json().views).toEqual([
        expect.objectContaining({ name: "Weekly revenue", query }),
      ]);
    });

    it("R2 422 — a report that does not exist and one the caller cannot run are ONE refusal", async () => {
      const actor = await asAdminWithCapability(app, ORDERS as never);

      const unknown = await create(actor.cookie!, { name: "x", query: { reportKey: "no.such" } });
      const withheld = await create(actor.cookie!, {
        name: "x",
        query: { reportKey: MARGIN_REPORT },
      });
      const unnamed = await create(actor.cookie!, { name: "x", query: { window: "last_7_days" } });
      const notAnObject = await create(actor.cookie!, { name: "x", query: [REVENUE] });

      for (const res of [unknown, withheld, unnamed, notAnObject]) {
        expectError(res, 422, "VALIDATION_FAILED");
      }
      expect(unknown.json().error.details.fields).toEqual({
        "query.reportKey": expect.any(String),
      });
      // Byte for byte: a different answer would say the margin report exists.
      expect(withheld.body).toBe(unknown.body);
      await expectRowCount("savedView", { resource: "reports" }, 0);
    });

    it("R3 🔴 revoking a report's permission hides its favourite from the owner on the next read", async () => {
      const owner = await asAdminWithCapability(app, MARGIN as never);
      for (const [name, reportKey] of [
        ["Margin", MARGIN_REPORT],
        ["Revenue", REVENUE],
      ] as const) {
        expect((await create(owner.cookie!, { name, query: { reportKey } })).statusCode).toBe(201);
      }
      expect(names(await list(owner.cookie!))).toEqual(["Margin", "Revenue"]);
      const margin = await prisma.savedView.findFirstOrThrow({ where: { name: "Margin" } });

      await revoke(owner.id, "inventory_cost:manage");

      const after = await list(owner.cookie!);
      expect(names(after)).toEqual(["Revenue"]);
      // The page's total counts what the caller may reach, not the table.
      expect(after.json().total).toBe(1);
      // Every write answers the 404 an id that is not a view gets.
      const missing = "cmzzzzzzzzzzzzzzzzzzzzzzz";
      const writes = [
        (id: string) => ({
          method: "PATCH" as const,
          url: `${BASE}/${id}`,
          payload: { name: "y" },
        }),
        (id: string) => ({ method: "POST" as const, url: `${BASE}/${id}/default`, payload: {} }),
        (id: string) => ({ method: "DELETE" as const, url: `${BASE}/${id}` }),
      ];
      for (const write of writes) {
        const refused = await app.inject({
          ...write(margin.id),
          headers: { cookie: owner.cookie! },
        });
        const absent = await app.inject({ ...write(missing), headers: { cookie: owner.cookie! } });
        expectError(refused, 404);
        expect(refused.body).toBe(absent.body);
      }
      // Hidden, not deleted: the favourite is still theirs if the report comes back.
      await expectPersisted("savedView", { id: margin.id }, { name: "Margin", isDefault: false });
    });

    it("R4 🔒 a shared favourite reaches a colleague only if they can run its report", async () => {
      const owner = await asAdminWithCapability(app, MARGIN as never);
      const ordersOnly = await asAdminWithCapability(app, ORDERS as never);
      const both = await asAdminWithCapability(app, MARGIN as never);
      for (const [name, reportKey] of [
        ["Team margin", MARGIN_REPORT],
        ["Team revenue", REVENUE],
      ] as const) {
        const res = await create(owner.cookie!, { name, query: { reportKey }, scope: "ALL" });
        expect(res.statusCode).toBe(201);
      }

      expect(names(await list(ordersOnly.cookie!))).toEqual(["Team revenue"]);
      expect(names(await list(both.cookie!))).toEqual(["Team margin", "Team revenue"]);
      expect((await list(ordersOnly.cookie!)).json().total).toBe(1);
    });

    it("R5 200 — an admin who can run no report sees no favourites, and is not refused the screen", async () => {
      const owner = await asAdminWithCapability(app, ORDERS as never);
      expect(
        (
          await create(owner.cookie!, {
            name: "Shared",
            query: { reportKey: REVENUE },
            scope: "ALL",
          })
        ).statusCode,
      ).toBe(201);
      const outsider = await asAdminWithCapability(app, ["media:manage"] as never);

      const res = await list(outsider.cookie!);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ views: [], total: 0 });
    });

    it("R6 422 — a favourite cannot be re-pointed at a report its owner cannot run", async () => {
      const owner = await asAdminWithCapability(app, ORDERS as never);
      const created = await create(owner.cookie!, { name: "Mine", query: { reportKey: REVENUE } });
      const id = created.json().id as string;

      const res = await app.inject({
        method: "PATCH",
        url: `${BASE}/${id}`,
        headers: { cookie: owner.cookie! },
        payload: { query: { reportKey: MARGIN_REPORT } },
      });

      expectError(res, 422, "VALIDATION_FAILED");
      await expectPersisted("savedView", { id }, { query: { reportKey: REVENUE } });
    });
  });
});
