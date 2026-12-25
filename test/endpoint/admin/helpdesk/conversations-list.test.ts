import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { asAdmin } = await import("../../../helpers/actors.js");
const { DESK, DESK_MODULES, conversation, operator, organization, team, thread, unroutedToLeads } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * The desk's list (#182 C5a, D-011 §9.1): every row the caller may see, and
 * none they may not. Visibility is the module's predicate, ANDed into the
 * list's own query, so the leakage cases are rows that EXIST beside the ones
 * returned: another organisation's, another team's, an unrouted one under
 * `leads`, and an `@own` grant that reaches only what is assigned.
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

type Row = { id: string };
const ids = (body: { conversations: Row[] }) => body.conversations.map((c) => c.id).sort();

async function list(headers: Record<string, string>, query = "") {
  return app.inject({ method: "GET", url: `${DESK}${query}`, headers });
}

// ─────────────────────────────────────────────────────────────────────────────
describe("GET /admin/helpdesk/conversations — the conversations the caller may see", () => {
  it("S1 200 · happy — an agent sees their team's, the unrouted and their own; with the ticket, the session and unread", async () => {
    const [a, b] = [await organization(), await organization()];
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const inTeam = await conversation(a.id, { departmentId: mine.id });
    const unrouted = await conversation(a.id);
    const assigned = await conversation(a.id, { departmentId: other.id, assigneeId: agent.id });
    await conversation(a.id, { departmentId: other.id }); // another team's
    await conversation(b.id); // another organisation's, unrouted
    await prisma.helpdeskTicket.create({
      data: { conversationId: inTeam.id, organizationId: a.id, number: 7, subject: "Refund" },
    });
    await prisma.helpdeskChatSession.create({
      data: { organizationId: a.id, conversationId: unrouted.id, firstSeq: 1 },
    });
    await thread(inTeam.id, 3, agent.id);

    const res = await list(agent.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(ids(body)).toEqual([inTeam.id, unrouted.id, assigned.id].sort());
    expect(body.total).toBe(3);
    const row = body.conversations.find((c: Row) => c.id === inTeam.id);
    expect(row).toMatchObject({
      ticket: { number: 7, subject: "Refund", status: "NEW", priority: "NORMAL" },
      session: null,
      lastSeq: 3,
      lastPublicSeq: 2,
      lastPreview: "public 3",
      readSeq: 0,
      unread: 3,
    });
    expect(body.conversations.find((c: Row) => c.id === unrouted.id).session).toMatchObject({
      state: "QUEUED",
      agentId: null,
    });
    expect(body.conversations.find((c: Row) => c.id === assigned.id).assignee).toEqual({
      id: agent.id,
      firstName: agent.user.firstName,
      lastName: agent.user.lastName,
    });
  });

  it("S2 200 · happy — each view narrows: mine, unassigned, department", async () => {
    const a = await organization();
    const mine = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const assigned = await conversation(a.id, { assigneeId: agent.id });
    const queued = await conversation(a.id, { departmentId: mine.id });
    const unrouted = await conversation(a.id);

    const view = async (v: string) => ids((await list(agent.headers, `?view=${v}`)).json());
    expect(await view("mine")).toEqual([assigned.id]);
    expect(await view("unassigned")).toEqual([queued.id, unrouted.id].sort());
    expect(await view("department")).toEqual([queued.id]);
    expect(await view("all")).toEqual([assigned.id, queued.id, unrouted.id].sort());
  });

  it("S3 200 · list — filters narrow and never widen: another team's departmentId is an empty page", async () => {
    const a = await organization();
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const open = await conversation(a.id, { departmentId: mine.id, tags: ["vip"] });
    const closed = await conversation(a.id, { departmentId: mine.id, isOpen: false });
    await conversation(a.id, { departmentId: other.id, tags: ["vip"] });
    await prisma.helpdeskTicket.create({
      data: {
        conversationId: open.id,
        organizationId: a.id,
        number: 1,
        subject: "s",
        priority: "HIGH",
      },
    });

    expect(ids((await list(agent.headers, "?isOpen=false")).json())).toEqual([closed.id]);
    expect(ids((await list(agent.headers, "?tag=vip")).json())).toEqual([open.id]);
    expect(ids((await list(agent.headers, "?kind=ticket&priority=HIGH")).json())).toEqual([
      open.id,
    ]);
    const foreign = (await list(agent.headers, `?departmentId=${other.id}`)).json();
    expect(foreign).toMatchObject({ conversations: [], total: 0 });
  });

  it("S4 200 · list — pages, a sort, and the empty set", async () => {
    const a = await organization();
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    const made = [];
    for (let i = 0; i < 3; i += 1) made.push(await conversation(a.id));
    const first = (await list(lead.headers, "?sort=createdAt&pageSize=2")).json();
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.conversations.map((c: Row) => c.id)).toEqual([made[0]!.id, made[1]!.id]);
    const second = (await list(lead.headers, "?sort=createdAt&pageSize=2&page=2")).json();
    expect(second.conversations.map((c: Row) => c.id)).toEqual([made[2]!.id]);

    const empty = await operator(app, await organization(), ["helpdesk:oversee"]);
    expect((await list(empty.headers)).json()).toMatchObject({ conversations: [], total: 0 });
  });

  it("S5 200 · ownership — an overseer sees the whole organisation and never another", async () => {
    const [a, b] = [await organization(), await organization()];
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    const here = [
      await conversation(a.id, { departmentId: (await team(a.id)).id }),
      await conversation(a.id),
    ];
    await conversation(b.id);
    expect(ids((await list(lead.headers)).json())).toEqual(here.map((c) => c.id).sort());
  });

  it("S6 200 · ownership — under `leads`, an agent who leads no team does not see the unrouted", async () => {
    const a = await organization();
    const mine = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const lead = await operator(app, a, ["helpdesk:work"], [mine], { lead: true });
    const unrouted = await conversation(a.id);
    const queued = await conversation(a.id, { departmentId: mine.id });

    expect(ids((await list(agent.headers)).json())).toEqual([queued.id]);
    expect(ids((await list(lead.headers)).json())).toEqual([queued.id, unrouted.id].sort());
  });

  it("S7 200 · ownership — `helpdesk:work@own` reaches only what is assigned to them", async () => {
    const a = await organization();
    const mine = await team(a.id);
    const own = await operator(app, a, ["helpdesk:work@own"], [mine]);
    const assigned = await conversation(a.id, { assigneeId: own.id });
    await conversation(a.id, { departmentId: mine.id });
    await conversation(a.id);
    expect(ids((await list(own.headers)).json())).toEqual([assigned.id]);
  });

  it("S12 200 · ownership — at the root, the account's own role decides the scope", async () => {
    // Outside the root the membership's role decides and the account's grants are
    // not read; at the root they are, so this is the case that proves the scope is
    // built from the account's grants and not from the request's permission set.
    const root = await prisma.organization.findFirstOrThrow({ where: { isRoot: true } });
    const [mine, other] = [await team(root.id), await team(root.id)];
    const agent = await asAdmin(app, ["helpdesk:work"]);
    await prisma.departmentMember.create({ data: { departmentId: mine.id, userId: agent.id } });
    const queued = await conversation(root.id, { departmentId: mine.id });
    await conversation(root.id, { departmentId: other.id });
    const res = await app.inject({ method: "GET", url: DESK, headers: { cookie: agent.cookie } });
    expect(ids(res.json())).toEqual([queued.id]);
  });

  it("S8 400 · validation — an unknown view, and an unknown parameter", async () => {
    const op = await operator(app, await organization(), ["helpdesk:work"]);
    expectValidationError(await list(op.headers, "?view=everything"), "view");
    expect((await list(op.headers, "?colour=red")).statusCode).toBe(400);
  });

  it("S9 401 · unauth — no session, and a garbage one", async () => {
    expectError(await app.inject({ method: "GET", url: DESK }), 401, "UNAUTHORIZED");
    const res = await app.inject({
      method: "GET",
      url: DESK,
      headers: { cookie: "access_token=x" },
    });
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("S10 403 · forbidden — an operator with neither work nor oversee", async () => {
    const op = await operator(app, await organization(), ["helpdesk:reports"]);
    expectError(await list(op.headers), 403, "FORBIDDEN");
  });

  it("S11 404 · feature-gate — an instance without the module has no such path", async () => {
    const bare = await buildApp();
    await bare.ready();
    try {
      const res = await bare.inject({ method: "GET", url: DESK });
      expect(res.statusCode).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
