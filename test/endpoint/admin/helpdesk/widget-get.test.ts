import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, WIDGETS, operator, organization, widgetIn } =
  await import("../../../helpers/helpdesk-desk.js");

/** One chat widget, read (#183 D2): the organisation's own, never its secret. */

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

const get = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${WIDGETS}/${id}`, headers });

describe("GET /admin/helpdesk/widgets/{id} — one chat widget", () => {
  it("S1 200 · happy — the widget as stored; its secret only as `hasJwtSecret`", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const w = await widgetIn(a.id, { allowedOrigins: ["https://shop.example"] });
    await prisma.helpdeskWidget.update({
      where: { id: w.id },
      data: { jwtSecret: "v1.sealed-envelope", jwtSecretRotatedAt: new Date() },
    });
    const res = await get(w.id, admin.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().widget).toMatchObject({
      id: w.id,
      key: w.key,
      state: "active",
      allowedOrigins: ["https://shop.example"],
      hasJwtSecret: true,
    });
    expect(res.json().widget.jwtSecretRotatedAt).toEqual(expect.any(String));
    expect(res.body).not.toContain("sealed-envelope");
  });

  it("S2 200 · happy — a revoked widget is still read, as history", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const w = await widgetIn(a.id, { revokedAt: new Date(), isActive: false });
    expect((await get(w.id, admin.headers)).json().widget).toMatchObject({
      state: "revoked",
      hasJwtSecret: false,
    });
  });

  it("🔒 S3 404 · notfound — another organisation's widget and a missing one are one answer", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const theirs = await widgetIn((await organization()).id);
    const bodies = [];
    for (const id of [theirs.id, "cm_missing"]) {
      const res = await get(id, admin.headers);
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.widget_not_found");
      bodies.push(res.json().error);
    }
    expect(bodies[0]).toEqual(bodies[1]);
  });

  it("S4 400 · validation — an id that is no id", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    expect((await get("x".repeat(65), admin.headers)).statusCode).toBe(400);
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: `${WIDGETS}/x` }), 401, "UNAUTHORIZED");
  });

  it("S6 403 · forbidden — an agent who works the desk", async () => {
    const a = await organization();
    const w = await widgetIn(a.id);
    const agent = await operator(app, a, ["helpdesk:work"]);
    expectError(await get(w.id, agent.headers), 403, "FORBIDDEN");
  });
});
