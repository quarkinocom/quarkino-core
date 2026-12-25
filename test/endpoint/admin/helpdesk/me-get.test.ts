import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectNoPii } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK_MODULES, conversation, liveChat, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { beat } = await import("../../../../src/services/helpdesk/routing/presence.service.js");

/**
 * The caller's own place on the helpdesk (#182 C8, D-011 §9.1): what they
 * declared, whether a heartbeat keeps them present, whether routing may hand
 * them a conversation, and their teams — in the acting organisation only.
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

const get = (headers: Record<string, string>) =>
  app.inject({ method: "GET", url: "/admin/helpdesk/me", headers });

describe("GET /admin/helpdesk/me — the caller's status, presence and teams", () => {
  it("S1 200 · happy — before any declaration: OFFLINE, absent, unavailable; writes nothing", async () => {
    const a = await organization();
    const t = await team(a.id, "support");
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const res = await get(agent.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().agent).toEqual({
      userId: agent.id,
      organizationId: a.id,
      status: "OFFLINE",
      statusChangedAt: null,
      displayName: null,
      present: false,
      lastHeartbeatAt: null,
      available: false,
      heartbeat: { intervalSeconds: 30, ttlSeconds: 75 },
      departments: [
        {
          id: t.id,
          key: "support",
          name: { en: "Team" },
          isLead: false,
          chat: { limit: 3, limitSource: "default" },
        },
      ],
      chat: { load: 0, own: null, limit: 3, limitSource: "default" },
    });
    expect(await prisma.helpdeskAgentProfile.count()).toBe(0);
  });

  it("S2 200 · happy — ONLINE and present is available; a lead is said so; an inactive team is left out", async () => {
    const a = await organization();
    const [t, gone] = [await team(a.id), await team(a.id)];
    await prisma.department.update({ where: { id: gone.id }, data: { isActive: false } });
    const lead = await operator(app, a, ["helpdesk:work"], [t, gone], { lead: true });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: lead.id, status: "ONLINE", displayName: "Sam" },
    });
    await beat(a.id, lead.id);
    const { agent } = (await get(lead.headers)).json();
    expect(agent).toMatchObject({
      status: "ONLINE",
      displayName: "Sam",
      present: true,
      available: true,
      departments: [{ id: t.id, isLead: true }],
    });
    expect(Date.parse(agent.lastHeartbeatAt)).toBeLessThanOrEqual(Date.now());
  });

  it("S3 200 · ownership — the acting organisation's: a status and a presence elsewhere do not show here", async () => {
    const [a, b] = [await organization(), await organization()];
    const agent = await operator(app, a, ["helpdesk:work"]);
    await prisma.membership.create({
      data: {
        userId: agent.id,
        organizationId: b.id,
        roleId: (
          await prisma.membership.findFirstOrThrow({
            where: { userId: agent.id, organizationId: a.id },
          })
        ).roleId,
      },
    });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: b.id, userId: agent.id, status: "ONLINE" },
    });
    await beat(b.id, agent.id);
    const here = (await get(agent.headers)).json().agent;
    expect(here).toMatchObject({ organizationId: a.id, status: "OFFLINE", present: false });
    const there = (await get({ ...agent.headers, "x-organization": b.key })).json().agent;
    expect(there).toMatchObject({ organizationId: b.id, status: "ONLINE", present: true });
  });

  it("S4 200 · pii — the caller's own view carries no secret and no other operator", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    await operator(app, a, ["helpdesk:work"], [t]);
    const res = await get(agent.headers);
    expectNoPii(res.json());
    expect(JSON.stringify(res.json())).not.toContain("@");
  });

  it("S7 200 · happy — the effective chat limit and where it comes from: the team's, then their own over it (#183)", async () => {
    const a = await organization();
    const [t, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [t, other]);
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, maxConcurrentChats: 5 },
    });
    const c = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
    await liveChat(c, agent.id);
    const before = (await get(agent.headers)).json().agent;
    const chatOf = (agentView: { departments: { id: string; chat: unknown }[] }, id: string) =>
      agentView.departments.find((d) => d.id === id)!.chat;
    expect(before.chat).toEqual({ load: 1, own: null, limit: 3, limitSource: "default" });
    expect(chatOf(before, t.id)).toEqual({ limit: 5, limitSource: "team" });
    expect(chatOf(before, other.id)).toEqual({ limit: 3, limitSource: "default" });
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: agent.id, maxConcurrentChats: 2 },
    });
    const after = (await get(agent.headers)).json().agent;
    expect(after.chat).toEqual({ load: 1, own: 2, limit: 2, limitSource: "own" });
    expect(chatOf(after, t.id)).toEqual({ limit: 2, limitSource: "own" });
    expect(chatOf(after, other.id)).toEqual({ limit: 2, limitSource: "own" });
  });

  it("S5 401 · unauth — no session, and a garbage one", async () => {
    expectError(
      await app.inject({ method: "GET", url: "/admin/helpdesk/me" }),
      401,
      "UNAUTHORIZED",
    );
    expectError(
      await app.inject({ method: "GET", url: "/admin/helpdesk/me", headers: { cookie: "sid=x" } }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S6 403 · forbidden — no helpdesk grant at all; oversee alone reads it and is never available", async () => {
    const a = await organization();
    const outsider = await operator(app, a, ["departments:manage"]);
    expectError(await get(outsider.headers), 403, "FORBIDDEN");
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: overseer.id, status: "ONLINE" },
    });
    const res = await get(overseer.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().agent).toMatchObject({ status: "ONLINE", available: false });
  });
});
