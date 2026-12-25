import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectNoPii,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { beat } = await import("../../../../src/services/helpdesk/routing/presence.service.js");
const { DESK, DESK_MODULES, conversation, liveChat, operator, organization, rootOperator, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * "Who can take this?" (#183): the operators of the acting organisation who
 * may work a conversation or a team's queue, for the desk's transfer and
 * assignment dialogs. Each row says what the transfer and the assignment
 * decide with, so the picker and the refusal cannot disagree: S4 to S6 prove
 * it, by sending the action for every operator the picker offers and for
 * those it leaves out.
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

const URL = "/admin/helpdesk/operators";
type Org = { id: string; key: string };
type Row = {
  id: string;
  status: string;
  present: boolean;
  takesChatNow: boolean;
  chat: { load: number; limit: number; limitSource: string };
};

const list = (headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `${URL}${query ? `?${query}` : ""}`, headers });

const rowsOf = async (headers: Record<string, string>, query = "") => {
  const res = await list(headers, query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as {
    operators: Row[];
    departmentId: string | null;
    team: { id: string; takesChatNow: boolean } | null;
    total: number;
    page: number;
    pageSize: number;
  };
};

/** ONLINE with a live heartbeat; `limit` is their own chat limit. */
async function available(org: Org, userId: string, limit?: number) {
  await prisma.helpdeskAgentProfile.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId } },
    create: {
      organizationId: org.id,
      userId,
      status: "ONLINE",
      ...(limit !== undefined ? { maxConcurrentChats: limit } : {}),
    },
    update: { status: "ONLINE", ...(limit !== undefined ? { maxConcurrentChats: limit } : {}) },
  });
  await beat(org.id, userId);
}

/** `userId` serves `n` live chats of `departmentId`. */
async function serving(org: Org, departmentId: string, userId: string, n: number) {
  for (let i = 0; i < n; i += 1) {
    const c = await conversation(org.id, { departmentId, assigneeId: userId });
    await liveChat(c, userId);
  }
}

async function world() {
  const a = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const agent = await operator(app, a, ["helpdesk:work"], [t1]);
  const peer = await operator(app, a, ["helpdesk:work"], [t1]);
  const tech = await operator(app, a, ["helpdesk:work"], [t2]);
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t1, t2]);
  // On the team, without the right to work it: left out.
  const clerk = await operator(app, a, ["departments:manage"], [t1]);
  const c = await conversation(a.id, { departmentId: t1.id, assigneeId: agent.id });
  return { a, t1, t2, agent, peer, tech, lead, clerk, c };
}

/** A live chat of `t1` served by `agent`, for one transfer probe. */
async function chatToHand(org: Org, departmentId: string, agentId: string) {
  const c = await conversation(org.id, { departmentId, assigneeId: agentId });
  const session = await liveChat(c, agentId);
  await prisma.helpdeskChatSession.update({ where: { id: session.id }, data: { departmentId } });
  return c;
}

describe("GET /admin/helpdesk/operators — who may take a conversation, or a team's work", () => {
  it("S1 200 · happy — a conversation's team: who may work it there, with status, presence and chats", async () => {
    const { a, t1, agent, peer, lead, clerk, tech, c } = await world();
    await available(a, peer.id, 2);
    await serving(a, t1.id, peer.id, 1);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: lead.id, status: "AWAY", displayName: "Lee" },
    });
    const body = await rowsOf(agent.headers, `conversationId=${c.id}`);
    expect(body.departmentId).toBe(t1.id);
    const ids = body.operators.map((o) => o.id);
    expect(ids.sort()).toEqual([agent.id, peer.id, lead.id].sort());
    expect(ids).not.toContain(clerk.id);
    expect(ids).not.toContain(tech.id);
    expect(body.total).toBe(3);
    const row = (id: string) => body.operators.find((o) => o.id === id)!;
    expect(row(peer.id)).toEqual({
      id: peer.id,
      firstName: null,
      lastName: null,
      displayName: null,
      status: "ONLINE",
      present: true,
      takesChatNow: true,
      chat: { load: 1, limit: 2, limitSource: "own" },
    });
    expect(row(lead.id)).toMatchObject({
      status: "AWAY",
      displayName: "Lee",
      present: false,
      takesChatNow: false,
    });
    expect(row(agent.id)).toMatchObject({
      status: "OFFLINE",
      present: false,
      takesChatNow: false,
      chat: { load: 0, limit: 3, limitSource: "default" },
    });
    expect(body.team).toEqual({ id: t1.id, takesChatNow: true });
  });

  it("S2 200 · happy — another team by departmentId; a conversation with no team: the organisation's operators, never its customers", async () => {
    const { a, t2, agent, peer, tech, lead, clerk, c } = await world();
    const moved = await rowsOf(agent.headers, `conversationId=${c.id}&departmentId=${t2.id}`);
    expect(moved.departmentId).toBe(t2.id);
    expect(moved.operators.map((o) => o.id).sort()).toEqual([tech.id, lead.id].sort());

    // A customer of the organisation: a member with no role.
    const customer = await prisma.user.create({ data: { email: `c-${Date.now()}@x.test` } });
    await prisma.membership.create({ data: { userId: customer.id, organizationId: a.id } });
    const unrouted = await conversation(a.id);
    const body = await rowsOf(agent.headers, `conversationId=${unrouted.id}`);
    expect(body.departmentId).toBeNull();
    expect(body.team).toBeNull();
    const ids = body.operators.map((o) => o.id);
    expect(ids.sort()).toEqual([agent.id, peer.id, tech.id, lead.id].sort());
    expect(ids).not.toContain(customer.id);
    expect(ids).not.toContain(clerk.id);
    // Neither parameter: the same, a conversation with no team.
    expect((await rowsOf(agent.headers)).total).toBe(4);
  });

  it("S3 200 · happy — at the instance's own organisation: the instance's operators who hold helpdesk:work", async () => {
    const root = await rootOperator(app, ["helpdesk:work"]);
    const other = await rootOperator(app, ["helpdesk:work", "helpdesk:assign"]);
    const reader = await rootOperator(app, ["helpdesk:oversee"]);
    const ids = (await rowsOf(root.headers)).operators.map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining([root.id, other.id]));
    expect(ids).not.toContain(reader.id);
  });

  it("S4 200 · round-trip — agreement with the assignment: everyone offered is accepted, a teammate without work and another team's are refused", async () => {
    const { lead, clerk, tech, c } = await world();
    const offered = (await rowsOf(lead.headers, `conversationId=${c.id}`)).operators;
    expect(offered.length).toBe(3);
    for (const { id } of offered) {
      const res = await app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/assign`,
        headers: lead.headers,
        payload: { assigneeId: id },
      });
      expect(res.statusCode, `offered ${id}: ${res.body}`).toBe(200);
      expect(
        (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId,
      ).toBe(id);
    }
    for (const left of [clerk.id, tech.id]) {
      expect(offered.map((o) => o.id)).not.toContain(left);
      const res = await app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/assign`,
        headers: lead.headers,
        payload: { assigneeId: left },
      });
      expect(expectFieldValidationError(res, "assigneeId").key).toBe(
        "helpdesk.assignee_not_eligible",
      );
    }
  });

  it("S5 200 · round-trip — agreement with the transfer, capacity: takesChatNow is the transfer's answer for each, at and under their own limit and the team's", async () => {
    const { a, t1, agent, peer, lead, tech } = await world();
    const full = await operator(app, a, ["helpdesk:work"], [t1]);
    const teamFull = await operator(app, a, ["helpdesk:work"], [t1]);
    await available(a, peer.id, 2);
    await serving(a, t1.id, peer.id, 1); // under their own limit
    await available(a, full.id, 1);
    await serving(a, t1.id, full.id, 1); // at their own limit
    // No limit of their own, at the team's: full for routing, a claim and the transfer alike.
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t1.id, maxConcurrentChats: 1 },
    });
    await available(a, teamFull.id);
    await serving(a, t1.id, teamFull.id, 1);

    const offered = (await rowsOf(lead.headers, `departmentId=${t1.id}`)).operators;
    const row = (id: string) => offered.find((o) => o.id === id)!;
    expect(row(peer.id)).toMatchObject({ takesChatNow: true, chat: { load: 1, limit: 2 } });
    expect(row(full.id)).toMatchObject({
      takesChatNow: false,
      chat: { load: 1, limit: 1, limitSource: "own" },
    });
    expect(
      row(teamFull.id),
      "none of their own, at the team's limit: the picker and the transfer must count the team's",
    ).toMatchObject({
      takesChatNow: false,
      chat: { load: 1, limit: 1, limitSource: "team" },
    });
    expect(row(agent.id).takesChatNow).toBe(false); // offline

    for (const o of offered) {
      if (o.id === lead.id) continue; // the caller
      const c = await chatToHand(a, t1.id, lead.id);
      const res = await app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/transfer`,
        headers: lead.headers,
        payload: { toAgentId: o.id, note: "picked" },
      });
      if (o.takesChatNow) expect(res.statusCode, `${o.id}: ${res.body}`).toBe(200);
      else
        expect(expectFieldValidationError(res, "toAgentId").key).toBe(
          "helpdesk.transfer_target_unavailable",
        );
    }
    // Left out (another team's), and available: still refused here.
    await available(a, tech.id);
    expect(offered.map((o) => o.id)).not.toContain(tech.id);
    const c = await chatToHand(a, t1.id, lead.id);
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/transfer`,
      headers: lead.headers,
      payload: { toAgentId: tech.id, note: "x" },
    });
    expect(expectFieldValidationError(res, "toAgentId").key).toBe(
      "helpdesk.transfer_target_unavailable",
    );
  });

  it("S6 200 · round-trip — agreement with the transfer, team: team.takesChatNow is the transfer to the team's answer", async () => {
    const { a, t1, t2, agent, tech } = await world();
    const ask = async () => (await rowsOf(agent.headers, `departmentId=${t2.id}`)).team!;
    const send = async () => {
      const c = await chatToHand(a, t1.id, agent.id);
      return app.inject({
        method: "POST",
        url: `${DESK}/${c.id}/transfer`,
        headers: agent.headers,
        payload: { toDepartmentId: t2.id, note: "tech" },
      });
    };
    expect(await ask()).toEqual({ id: t2.id, takesChatNow: false });
    expect(expectFieldValidationError(await send(), "toDepartmentId").key).toBe(
      "helpdesk.transfer_target_unavailable",
    );
    await available(a, tech.id);
    expect(await ask()).toEqual({ id: t2.id, takesChatNow: true });
    expect((await send()).statusCode).toBe(200);
  });

  it("S14 200 · round-trip — agreement with the transfer, team: the caller alone available on it does not count", async () => {
    const { a, t1, t2, lead } = await world();
    await available(a, lead.id); // on t1 and t2, and the only one available on t2
    const team2 = (await rowsOf(lead.headers, `departmentId=${t2.id}`)).team;
    expect(team2).toEqual({ id: t2.id, takesChatNow: false });
    const c = await chatToHand(a, t1.id, lead.id);
    const res = await app.inject({
      method: "POST",
      url: `${DESK}/${c.id}/transfer`,
      headers: lead.headers,
      payload: { toDepartmentId: t2.id, note: "tech" },
    });
    expect(expectFieldValidationError(res, "toDepartmentId").key).toBe(
      "helpdesk.transfer_target_unavailable",
    );
  });

  it("S7 200 · list — paged by name then id; the page past the end is empty; a team nobody is on is empty", async () => {
    const { a, t1, agent } = await world();
    const all = await rowsOf(agent.headers, `departmentId=${t1.id}`);
    expect(all.total).toBe(3);
    const first = await rowsOf(agent.headers, `departmentId=${t1.id}&pageSize=2&page=1`);
    const second = await rowsOf(agent.headers, `departmentId=${t1.id}&pageSize=2&page=2`);
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect([...first.operators, ...second.operators].map((o) => o.id)).toEqual(
      all.operators.map((o) => o.id),
    );
    expect(all.operators.map((o) => o.id)).toEqual([...all.operators.map((o) => o.id)].sort());
    expect((await rowsOf(agent.headers, `departmentId=${t1.id}&page=9`)).operators).toEqual([]);
    const empty = await team(a.id);
    expect(await rowsOf(agent.headers, `departmentId=${empty.id}`)).toMatchObject({
      operators: [],
      total: 0,
      team: { id: empty.id, takesChatNow: false },
    });
  });

  it("S8 400 · validation — a malformed id; a page size over the maximum; an unknown parameter", async () => {
    const { agent } = await world();
    expectValidationError(await list(agent.headers, "conversationId=a%20b"), "conversationId");
    expectValidationError(await list(agent.headers, "pageSize=1000"), "pageSize");
    expectError(await list(agent.headers, "sort=name"), 400, "REQUEST_VALIDATION");
  });

  it("S9 401 · unauth — no session, and a garbage one; no field errors before the guard", async () => {
    const none = await app.inject({ method: "GET", url: `${URL}?pageSize=1000` });
    expectError(none, 401, "UNAUTHORIZED");
    expect(none.json().error.details?.fields).toBeUndefined();
    expectError(
      await app.inject({ method: "GET", url: URL, headers: { cookie: "sid=x" } }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S10 403 · forbidden — configure alone, oversee alone, departments:manage: none of them works the desk", async () => {
    const a = await organization();
    for (const grant of ["helpdesk:configure", "helpdesk:oversee", "departments:manage"] as const) {
      const actor = await operator(app, a, [grant]);
      expectError(await list(actor.headers), 403, "FORBIDDEN");
    }
  });

  it("S11 404 · notfound — a conversation of a team the caller is not on; a missing one; another organisation's team", async () => {
    const { a, t2, agent } = await world();
    const elsewhere = await conversation(a.id, { departmentId: t2.id });
    const notFound = async (query: string, key: string) =>
      expect(expectError(await list(agent.headers, query), 404, "NOT_FOUND").key).toBe(key);
    await notFound(`conversationId=${elsewhere.id}`, "helpdesk.conversation_not_found");
    await notFound("conversationId=missing", "helpdesk.conversation_not_found");
    const b = await organization();
    const theirs = await team(b.id);
    await notFound(`departmentId=${theirs.id}`, "department.not_found");
    await notFound("departmentId=missing", "department.not_found");
  });

  it("S12 200 · ownership — two organisations: B's operators never in A's answer, even on A's team; A's conversation is 404 from B", async () => {
    const { a, t1, agent, c } = await world();
    const b = await organization();
    const bTeam = await team(b.id);
    const stranger = await operator(app, b, ["helpdesk:work"], [bTeam]);
    // A row on A's team, without a membership in A: works nothing there.
    await prisma.departmentMember.create({ data: { departmentId: t1.id, userId: stranger.id } });
    await available(a, stranger.id);
    const ids = (await rowsOf(agent.headers, `departmentId=${t1.id}`)).operators.map((o) => o.id);
    expect(ids).not.toContain(stranger.id);
    expect((await rowsOf(agent.headers)).operators.map((o) => o.id)).not.toContain(stranger.id);
    const fromB = await list(stranger.headers, `conversationId=${c.id}`);
    expect(expectError(fromB, 404, "NOT_FOUND").key).toBe("helpdesk.conversation_not_found");
    expect((await rowsOf(stranger.headers)).operators.map((o) => o.id)).toEqual([stranger.id]);
  });

  it("S13 200 · pii — names only: no address, no phone, no secret", async () => {
    const { a, t1, agent, peer } = await world();
    await prisma.user.update({
      where: { id: peer.id },
      data: { firstName: "Pat", lastName: "Doe", phone: "+15550001111" },
    });
    await available(a, peer.id);
    const res = await list(agent.headers, `departmentId=${t1.id}`);
    expectNoPii(res.json());
    const text = res.body;
    expect(text).not.toContain("@");
    expect(text).not.toContain("+15550001111");
    expect(text).toContain("Pat");
  });
});
