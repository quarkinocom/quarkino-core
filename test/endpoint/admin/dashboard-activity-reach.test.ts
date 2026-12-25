import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The activity tile and the support visits read the audit log, so they have the
 * audit list's reach (#1113): the acting organisation's rows, and every row for
 * whoever speaks for the instance.
 *
 * Each case goes through the real route and the real cache, and reads twice in
 * the order that would show a wider answer being served to a narrower reader.
 */
const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asOperatorIn, asUser } = await import("../../helpers/actors.js");

const TILE = "/admin/dashboard/widgets/activity.audit_feed";
const VISITS = "/admin/support-visits/";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

async function twoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 10);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  return { a, b };
}

const act = (organizationId: string, action: string) =>
  prisma.auditLog.create({
    data: { action, targetType: "user", targetId: `${action}-target`, organizationId },
  });

async function tile(headers: Record<string, string>, query = "") {
  const res = await app.inject({ method: "GET", url: `${TILE}${query}`, headers });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const body = res.json() as { stale: boolean; data: { events: { action: string }[] } };
  return { stale: body.stale, actions: body.data.events.map((event) => event.action).sort() };
}

describe("GET /admin/dashboard/widgets/{key} — the activity tile", () => {
  it("🔴 answers for the acting organisation", async () => {
    const { a, b } = await twoOrganizations();
    await act(a.id, "a.act");
    await act(b.id, "b.act");
    const inA = await asOperatorIn(app, a, ["audit:read"]);
    const inB = await asOperatorIn(app, b, ["audit:read"]);

    expect((await tile(inA.headers)).actions).toEqual(["a.act"]);
    expect((await tile(inB.headers)).actions).toEqual(["b.act"]);
  });

  it("answers with every organisation's for the root and for a grant across organisations", async () => {
    const { a, b } = await twoOrganizations();
    await act(a.id, "a.act");
    await act(b.id, "b.act");
    const root = await asAdmin(app, ["audit:read"]);
    const wide = await asOperatorIn(app, a, ["audit:read@all_orgs"]);

    expect((await tile({ cookie: root.cookie })).actions).toEqual(["a.act", "b.act"]);
    expect((await tile(wide.headers)).actions).toEqual(["a.act", "b.act"]);
  });

  it("🔴 the wider answer is not what a colleague in the same organisation is served", async () => {
    const { a, b } = await twoOrganizations();
    await act(a.id, "a.act");
    await act(b.id, "b.act");
    const wide = await asOperatorIn(app, a, ["audit:read@all_orgs"]);
    const narrow = await asOperatorIn(app, a, ["audit:read"]);

    await tile(wide.headers, "?refresh=hard");
    // The wide answer is in the cache: without this the next line proves nothing.
    expect((await tile(wide.headers)).stale).toBe(true);
    expect((await tile(narrow.headers)).actions).toEqual(["a.act"]);
  });

  it("the whole dashboard carries the same narrowed tile", async () => {
    const { a, b } = await twoOrganizations();
    await act(a.id, "a.act");
    await act(b.id, "b.act");
    const inA = await asOperatorIn(app, a, ["audit:read"]);
    const saved = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: inA.headers,
      payload: { widgets: [{ widgetKey: "activity.audit_feed", size: "M" }] },
    });
    expect(saved.statusCode, saved.body.slice(0, 200)).toBe(200);
    const res = await app.inject({ method: "GET", url: "/admin/dashboard/", headers: inA.headers });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("a.act");
    expect(res.body).not.toContain("b.act");
  });
});

describe("GET /admin/dashboard/widgets/activity.audit_feed — who and what (#222)", () => {
  it("names the actor, and a target only when it is an operator", async () => {
    const admin = await asAdmin(app);
    const customer = await asUser(app);
    const named = await prisma.user.update({
      where: { id: admin.id },
      data: { firstName: "Ada", lastName: "Reed" },
    });
    const about = (action: string, targetId: string, actorId: string | null) =>
      prisma.auditLog.create({ data: { action, targetType: "user", targetId, actorId } });
    await about("on.operator", named.id, named.id);
    await about("on.customer", customer.id, null);
    const res = await app.inject({
      method: "GET",
      url: `${TILE}?refresh=hard`,
      headers: { cookie: admin.cookie! },
    });
    const events = (res.json() as { data: { events: Record<string, unknown>[] } }).data.events;
    const of = (action: string) => events.find((event) => event.action === action);
    expect(of("on.operator")).toMatchObject({ actorName: "Ada Reed", targetName: "Ada Reed" });
    expect(of("on.customer")).toMatchObject({
      actor: "system",
      actorName: null,
      target: `user:${customer.id}`,
      targetName: null,
    });
  });
});

describe("GET /admin/dashboard/ — a tile about the instance", () => {
  const SIGN_INS = "security.recent_logins";
  const inject = (method: "GET" | "PUT", url: string, headers: object, payload?: object) =>
    app.inject({ method, url, headers: headers as Record<string, string>, payload });
  const keysOf = (res: { json: () => unknown }) =>
    (res.json() as { widgets: { key: string }[] }).widgets.map((widget) => widget.key);

  it("🔴 does not exist for an operator acting in one organisation, at any door", async () => {
    const { a } = await twoOrganizations();
    await prisma.loginAttempt.create({
      data: {
        email: "somebody@example.test",
        ipAddress: "203.0.113.9",
        success: false,
        method: "password",
        context: "admin",
      },
    });
    const inA = await asOperatorIn(app, a, ["audit:read", "notifications:manage"]);

    expect(keysOf(await inject("GET", "/admin/dashboard/widgets", inA.headers))).not.toContain(
      SIGN_INS,
    );
    const one = await inject("GET", `/admin/dashboard/widgets/${SIGN_INS}`, inA.headers);
    const none = await inject("GET", "/admin/dashboard/widgets/no.such", inA.headers);
    expect([one.statusCode, one.json().error.code]).toEqual([404, none.json().error.code]);
    const save = await inject("PUT", "/admin/dashboard/layout", inA.headers, {
      widgets: [{ widgetKey: SIGN_INS, size: "M" }],
    });
    expect(save.statusCode).toBe(422);
    const board = await inject("GET", "/admin/dashboard/", inA.headers);
    expect(board.body).not.toContain("203.0.113.9");
    expect(keysOf(board)).not.toContain("system.notification_failures");

    const menu = await inject("GET", "/admin/navigation/", inA.headers);
    const item = (menu.json() as { groups: { items: { key: string; badge?: number }[] }[] }).groups
      .flatMap((group) => group.items)
      .find((candidate) => candidate.key === "system.notifications");
    expect(item, "the item is in the menu, or the row proves nothing").toBeDefined();
    expect(item).not.toHaveProperty("badge");
  });

  it("🔴 is hidden on a saved board, kept through a save there, and back at the root", async () => {
    const { a } = await twoOrganizations();
    const operator = await asOperatorIn(app, a, ["audit:read"], { allOrgs: true });
    const atRoot = { cookie: operator.cookie };
    const saved = await inject("PUT", "/admin/dashboard/layout", atRoot, {
      widgets: [
        { widgetKey: SIGN_INS, size: "M" },
        { widgetKey: "activity.audit_feed", size: "M" },
      ],
    });
    expect(saved.statusCode, saved.body.slice(0, 200)).toBe(200);

    const inA = await inject("GET", "/admin/dashboard/", operator.headers);
    expect(keysOf(inA)).toEqual(["activity.audit_feed"]);
    expect((inA.json() as { unavailable: unknown[] }).unavailable).toEqual([]);
    const again = await inject("PUT", "/admin/dashboard/layout", operator.headers, {
      widgets: [{ widgetKey: "security.my_account", size: "M" }],
    });
    expect(again.statusCode, again.body.slice(0, 200)).toBe(200);
    expect(keysOf(await inject("GET", "/admin/dashboard/", atRoot)).sort()).toEqual([
      "security.my_account",
      SIGN_INS,
    ]);
  });
});

describe("GET /admin/support-visits/ — the visits of the acting organisation", () => {
  async function visitIn(organizationId: string) {
    const operator = await asAdmin(app);
    const subject = await asUser(app);
    const visitId = `visit-${Math.random().toString(36).slice(2, 12)}`;
    await prisma.auditLog.create({
      data: {
        action: "impersonation.start",
        actorId: operator.id,
        targetType: "user",
        targetId: subject.id,
        impersonationVisitId: visitId,
        organizationId,
        metadata: { kind: "write" },
      },
    });
    // An act inside a visit is the person's own request: it is filed at the root.
    await prisma.auditLog.create({
      data: {
        action: "account.update",
        actorId: subject.id,
        impersonatorId: operator.id,
        targetType: "user",
        targetId: subject.id,
        impersonationVisitId: visitId,
      },
    });
    return visitId;
  }
  const list = async (headers: Record<string, string>, query = "") => {
    const res = await app.inject({ method: "GET", url: `${VISITS}${query}`, headers });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const body = res.json() as { total: number; visits: { visitId: string }[] };
    return { total: body.total, ids: body.visits.map((visit) => visit.visitId).sort() };
  };

  it("🔴 lists its own visits in either order, and the root's operator sees them all", async () => {
    const { a, b } = await twoOrganizations();
    const [ours, theirs] = [await visitIn(a.id), await visitIn(b.id)];
    const inA = await asOperatorIn(app, a, ["audit:read"]);
    const root = await asAdmin(app, ["audit:read"]);

    expect(await list(inA.headers)).toEqual({ total: 1, ids: [ours] });
    // The volume order takes its own path through the counters.
    expect(await list(inA.headers, "?sort=-recordsRead")).toEqual({ total: 1, ids: [ours] });
    expect(await list({ cookie: root.cookie })).toEqual({ total: 2, ids: [ours, theirs].sort() });
  });

  it("🔴 opens its own visit with every act in it, and another's is the 404 of an unknown id", async () => {
    const { a, b } = await twoOrganizations();
    const [ours, theirs] = [await visitIn(a.id), await visitIn(b.id)];
    const inA = await asOperatorIn(app, a, ["audit:read"]);
    const open = (id: string) =>
      app.inject({ method: "GET", url: `${VISITS}${id}`, headers: inA.headers });

    const mine = await open(ours);
    expect(mine.statusCode, mine.body.slice(0, 200)).toBe(200);
    expect((mine.json() as { total: number }).total).toBe(1);

    const [other, unknown] = [await open(theirs), await open("visit-nobody")];
    expect(other.statusCode).toBe(404);
    expect(other.json().error.code).toBe(unknown.json().error.code);
  });
});
