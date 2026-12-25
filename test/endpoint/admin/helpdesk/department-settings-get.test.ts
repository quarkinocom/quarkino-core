import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * A department's helpdesk settings, read (#182 C8, `ticketing-technical.md`
 * §5.3): the team's routing strategy, `manual` until set, and the strategies
 * the instance composes.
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

const url = (id: string) => `/admin/helpdesk/departments/${id}/settings`;
const get = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: url(id), headers });
const STRATEGIES = ["manual", "round_robin", "least_loaded"];

describe("GET /admin/helpdesk/departments/{id}/settings — how a team's queue is routed", () => {
  it("S1 200 · happy — a team never set is manual, with updatedAt null; reading writes nothing", async () => {
    const a = await organization();
    const t = await team(a.id);
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const res = await get(t.id, admin.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      settings: {
        departmentId: t.id,
        routingStrategy: "manual",
        officeHours: null,
        maxQueueLength: null,
        maxConcurrentChats: null,
        updatedAt: null,
      },
      strategies: STRATEGIES,
    });
    expect(await prisma.helpdeskDepartmentSettings.count()).toBe(0);
  });

  it("S2 200 · happy — a team set answers its strategy; an inactive team keeps its settings", async () => {
    const a = await organization();
    const t = await team(a.id);
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, routingStrategy: "least_loaded" },
    });
    await prisma.department.update({ where: { id: t.id }, data: { isActive: false } });
    const admin = await operator(app, a, ["helpdesk:configure"]);
    const { settings } = (await get(t.id, admin.headers)).json();
    expect(settings.routingStrategy).toBe("least_loaded");
    expect(Date.parse(settings.updatedAt)).not.toBeNaN();
  });

  it("S3 404 · notfound — another organisation's team and a missing one are one 404", async () => {
    const [a, b] = [await organization(), await organization()];
    const theirs = await team(b.id);
    const admin = await operator(app, a, ["helpdesk:configure"]);
    for (const id of [theirs.id, "cm_missing"]) {
      const res = await get(id, admin.headers);
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("department.not_found");
    }
  });

  it("S4 400 · validation — an id over 64 characters", async () => {
    const a = await organization();
    const admin = await operator(app, a, ["helpdesk:configure"]);
    expectValidationError(await get("x".repeat(65), admin.headers), "id");
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: url("x") }), 401, "UNAUTHORIZED");
  });

  it("S6 403 · forbidden — an agent who works the queue does not configure it", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
    expectError(await get(t.id, agent.headers), 403, "FORBIDDEN");
  });
});
