import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, operator, organization, widgetIn } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * The organisation's chat widgets, listed (#183 D2): its own and nobody
 * else's, revoked ones kept as history, and never a secret.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
});

const list = (headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `${WIDGETS}${query}`, headers });

describe("GET /admin/helpdesk/widgets — the organisation's chat widgets", () => {
  it("S1 200 · happy — newest first, each state, revoked included; a secret is only `hasJwtSecret`", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const old = await widgetIn(a.id, { name: "Old", revokedAt: new Date(), isActive: false });
    const off = await widgetIn(a.id, { name: "Off", isActive: false });
    const on = await widgetIn(a.id, { name: "On" });
    await prisma.helpdeskWidget.update({
      where: { id: on.id },
      data: { jwtSecret: "v1.sealed-envelope", jwtSecretRotatedAt: new Date() },
    });
    const res = await list(admin.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 3, page: 1 });
    expect(body.widgets.map((w: { id: string }) => w.id)).toEqual([on.id, off.id, old.id]);
    expect(body.widgets.map((w: { state: string }) => w.state)).toEqual([
      "active",
      "inactive",
      "revoked",
    ]);
    expect(body.widgets[0].hasJwtSecret).toBe(true);
    expect(res.body).not.toContain("sealed-envelope");
    expect(res.body).not.toContain('jwtSecret"');
  });

  it("S2 200 · list — a state filter, a search, a sort, a page past the end, and the empty set", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    expect((await list(admin.headers)).json()).toMatchObject({ widgets: [], total: 0 });
    await widgetIn(a.id, { name: "Bravo" });
    await widgetIn(a.id, { name: "Alpha" });
    await widgetIn(a.id, { name: "Gone", revokedAt: new Date(), isActive: false });
    const active = (await list(admin.headers, "?state=active&sort=name")).json();
    expect(active.widgets.map((w: { name: string }) => w.name)).toEqual(["Alpha", "Bravo"]);
    expect(active.total).toBe(2);
    expect((await list(admin.headers, "?q=brav")).json().total).toBe(1);
    expect((await list(admin.headers, "?state=revoked")).json().total).toBe(1);
    const past = (await list(admin.headers, "?page=9&pageSize=2")).json();
    expect(past).toMatchObject({ widgets: [], total: 3, page: 9, pageSize: 2 });
  });

  it("🔒 S3 200 · ownership — another organisation's widgets are in neither the rows nor the total", async () => {
    const a = await organization();
    const b = await organization();
    await widgetIn(b.id, { name: "Theirs" });
    const mine = await widgetIn(a.id, { name: "Mine" });
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const body = (await list(admin.headers)).json();
    expect(body.total).toBe(1);
    expect(body.widgets.map((w: { id: string }) => w.id)).toEqual([mine.id]);
    // An overseer of every organisation configures nobody else's chat either.
    const overseer = await operator(app, a, ["helpdesk:configure", "helpdesk:oversee"]);
    expect((await list(overseer.headers)).json().total).toBe(1);
  });

  it("S4 400 · validation — an unknown state, a column as a sort, a page size over the cap", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    expectValidationError(await list(admin.headers, "?state=deleted"), "state");
    expect((await list(admin.headers, "?sort=organizationId")).statusCode).toBe(400);
    expect((await list(admin.headers, "?pageSize=1000")).statusCode).toBe(400);
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: WIDGETS }), 401, "UNAUTHORIZED");
  });

  it("S6 403 · forbidden — an agent who works the desk does not read its configuration", async () => {
    const a = await organization();
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectError(await list(agent.headers), 403, "FORBIDDEN");
  });
});
