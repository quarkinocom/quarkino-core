import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { beat } = await import("../../../../src/services/helpdesk/routing/presence.service.js");
const {
  DESK,
  DESK_MODULES,
  auditOf,
  conversation,
  eventsOf,
  liveChat,
  operator,
  organization,
  rootOperator,
  team,
} = await import("../../../helpers/helpdesk-desk.js");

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

/**
 * Assigning and transferring (#182 C5b, D-011 §9.1): through the assignment
 * service, which checks the team and the person and records the move.
 */

const assign = (id: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/assign`, headers, payload });

async function world() {
  const a = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t1, t2]);
  const agent1 = await operator(app, a, ["helpdesk:work"], [t1]);
  const agent2 = await operator(app, a, ["helpdesk:work"], [t2]);
  const c = await conversation(a.id, { departmentId: t1.id });
  return { a, t1, t2, lead, agent1, agent2, c };
}

/** ONLINE with a live heartbeat: able to take a chat. */
async function available(org: { id: string }, userId: string, maxConcurrentChats?: number) {
  await prisma.helpdeskAgentProfile.create({
    data: {
      organizationId: org.id,
      userId,
      status: "ONLINE",
      ...(maxConcurrentChats !== undefined ? { maxConcurrentChats } : {}),
    },
  });
  await beat(org.id, userId);
}

/** `agent1` serves the chat `c`; `colleague`, on their team, is available with room for one chat. */
async function serving() {
  const w = await world();
  const colleague = await operator(app, w.a, ["helpdesk:work"], [w.t1]);
  await available(w.a, colleague.id, 1);
  const c = await conversation(w.a.id, { departmentId: w.t1.id, assigneeId: w.agent1.id });
  await liveChat(c, w.agent1.id);
  const fill = async () => {
    const busy = await conversation(w.a.id, { departmentId: w.t1.id, assigneeId: colleague.id });
    await liveChat(busy, colleague.id);
  };
  const owner = async () =>
    (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId;
  return { ...w, c, colleague, fill, owner };
}

const unavailable = (res: Awaited<ReturnType<typeof assign>>, field: string) =>
  expect(expectFieldValidationError(res, field).key).toBe("helpdesk.transfer_target_unavailable");

describe("POST /admin/helpdesk/conversations/{id}/assign — give it to somebody, or to another team", () => {
  it("S1 200 · round-trip — to a member of its team: owned, recorded, audited", async () => {
    const { t1, lead, agent1, c } = await world();
    const res = await assign(c.id, lead.headers, { assigneeId: agent1.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({
      assignee: { id: agent1.id },
      departmentId: t1.id,
    });
    const [event] = await eventsOf(c.id, "assignment");
    expect(event!.event).toMatchObject({
      how: "assign",
      to: { assigneeId: agent1.id, departmentId: t1.id },
    });
    const [entry] = await auditOf("helpdesk.conversation.assigned");
    expect(entry).toMatchObject({ actorId: lead.id, metadata: { how: "assign", noted: false } });
  });

  it("S2 200 · round-trip — to another team by departmentId, with a note: the owner off that team is taken off", async () => {
    const { t2, lead, agent1, c } = await world();
    await assign(c.id, lead.headers, { assigneeId: agent1.id });
    const res = await assign(c.id, lead.headers, { departmentId: t2.id, note: "billing question" });
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({ departmentId: t2.id, assignee: null });
    const moves = await eventsOf(c.id, "assignment");
    expect(moves.at(-1)!.event).toMatchObject({
      to: { assigneeId: null, departmentId: t2.id },
      note: "billing question",
    });
    const entries = await auditOf("helpdesk.conversation.assigned");
    expect(JSON.stringify(entries.at(-1)!.metadata)).not.toContain("billing question");
  });

  it("S3 200 · round-trip — to another team where the owner is a member: they keep it", async () => {
    const { t2, lead, c } = await world();
    await assign(c.id, lead.headers, { assigneeId: lead.id });
    const res = await assign(c.id, lead.headers, { departmentId: t2.id, note: "moving" });
    expect(res.json().conversation).toMatchObject({
      departmentId: t2.id,
      assignee: { id: lead.id },
    });
  });

  it("S4 422 · validation — a person not on the team it ends up with: `helpdesk.assignee_not_eligible`", async () => {
    const { t2, lead, agent1, agent2, c } = await world();
    const res = await assign(c.id, lead.headers, { assigneeId: agent2.id });
    expect(expectFieldValidationError(res, "assigneeId").key).toBe(
      "helpdesk.assignee_not_eligible",
    );
    const both = await assign(c.id, lead.headers, {
      assigneeId: agent1.id,
      departmentId: t2.id,
      note: "x",
    });
    expectFieldValidationError(both, "assigneeId");
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId,
    ).toBeNull();
  });

  it("S5 422 · validation — a person without helpdesk:work, or of no membership here", async () => {
    const { a, t1, lead, c } = await world();
    const reporter = await operator(app, a, ["helpdesk:reports"], [t1]);
    expectFieldValidationError(
      await assign(c.id, lead.headers, { assigneeId: reporter.id }),
      "assigneeId",
    );
    const outsider = await operator(app, await organization(), ["helpdesk:work"]);
    expectFieldValidationError(
      await assign(c.id, lead.headers, { assigneeId: outsider.id }),
      "assigneeId",
    );
  });

  it("S6 422 · validation — an inactive team, another organisation's team; a move with no note", async () => {
    const { a, t2, lead, c } = await world();
    const off = await team(a.id);
    await prisma.department.update({ where: { id: off.id }, data: { isActive: false } });
    const theirs = await team((await organization()).id);
    for (const departmentId of [off.id, theirs.id]) {
      const res = await assign(c.id, lead.headers, { departmentId, note: "x" });
      expect(expectFieldValidationError(res, "departmentId").key).toBe(
        "helpdesk.department_inactive",
      );
    }
    const silent = await assign(c.id, lead.headers, { departmentId: t2.id });
    expect(expectFieldValidationError(silent, "note").key).toBe("helpdesk.transfer_note_required");
  });

  it("S7 200 · ownership — work alone may hand over the chat it serves; nothing else (403)", async () => {
    const { a, t1, agent1, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t1]);
    const refused = await assign(c.id, agent1.headers, { assigneeId: colleague.id });
    expect(expectError(refused, 403, "FORBIDDEN").key).toBe("helpdesk.transfer_not_allowed");
    await app.inject({ method: "POST", url: `${DESK}/${c.id}/claim`, headers: agent1.headers });
    expectError(await assign(c.id, agent1.headers, { assigneeId: colleague.id }), 403, "FORBIDDEN");
    await liveChat(c, agent1.id);
    await available(a, colleague.id);
    const res = await assign(c.id, agent1.headers, { assigneeId: colleague.id });
    expect(res.statusCode).toBe(200);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId,
    ).toBe(colleague.id);
  });

  it("S8 403 · forbidden — neither assign nor work; oversee@all_orgs on another organisation's", async () => {
    const { a, lead, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await assign(c.id, overseer.headers, { assigneeId: lead.id }), 403, "FORBIDDEN");
    const wide = await rootOperator(app, ["helpdesk:assign", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    const res = await assign(elsewhere.id, wide.headers, { assigneeId: null });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
  });

  it("S9 404 · notfound — another team's conversation the assigner cannot see; another organisation's", async () => {
    const { a, lead } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id, "cm_missing"]) {
      expectError(await assign(id, lead.headers, { assigneeId: lead.id }), 404, "NOT_FOUND");
    }
  });

  it("S10 400 · validation — neither assigneeId nor departmentId", async () => {
    const { lead, c } = await world();
    expectValidationError(await assign(c.id, lead.headers, { note: "x" }));
  });

  it("S12 422 · validation — an agent handing over their chat meets the transfer's test: at the limit, away, absent", async () => {
    const { a, agent1, colleague, c, fill, owner } = await serving();
    await fill();
    unavailable(await assign(c.id, agent1.headers, { assigneeId: colleague.id }), "assigneeId");
    const absent = await operator(app, a, ["helpdesk:work"], [{ id: c.departmentId! }]);
    unavailable(await assign(c.id, agent1.headers, { assigneeId: absent.id }), "assigneeId");
    expect(await owner()).toBe(agent1.id);
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(0);
  });

  it("S13 200 · round-trip — under the limit an agent's hand-over is taken; at it a lead's still is", async () => {
    const under = await serving();
    const taken = await assign(under.c.id, under.agent1.headers, {
      assigneeId: under.colleague.id,
    });
    expect(taken.statusCode, taken.body).toBe(200);
    expect(await under.owner()).toBe(under.colleague.id);

    const full = await serving();
    await full.fill();
    const past = await assign(full.c.id, full.lead.headers, { assigneeId: full.colleague.id });
    expect(past.statusCode, past.body).toBe(200);
    expect(await full.owner()).toBe(full.colleague.id);
  });

  it("S14 422 · validation — an agent's hand-over to a team needs somebody there who can take it; a lead's does not", async () => {
    const { a, t2, agent1, agent2, c, owner } = await serving();
    const move = { departmentId: t2.id, note: "technical" };
    unavailable(await assign(c.id, agent1.headers, move), "departmentId");
    unavailable(await assign(c.id, agent1.headers, { ...move, assigneeId: null }), "departmentId");
    expect(await owner()).toBe(agent1.id);
    await available(a, agent2.id);
    const moved = await assign(c.id, agent1.headers, move);
    expect(moved.statusCode, moved.body).toBe(200);
    expect(
      await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } }),
    ).toMatchObject({ assigneeId: null, departmentId: t2.id });

    const other = await serving();
    const past = await assign(other.c.id, other.lead.headers, {
      departmentId: other.t2.id,
      note: "technical",
    });
    expect(past.statusCode, past.body).toBe(200);
  });

  it("S15 200 · ownership — nobody named: an agent takes the chat off themselves, or keeps it on another of their teams", async () => {
    const { a, t1, t2, c, agent1, owner } = await serving();
    const off = await assign(c.id, agent1.headers, { assigneeId: null });
    expect(off.statusCode, off.body).toBe(200);
    expect(await owner()).toBeNull();

    const both = await operator(app, a, ["helpdesk:work"], [t1, t2]);
    const mine = await conversation(a.id, { departmentId: t1.id, assigneeId: both.id });
    await liveChat(mine, both.id);
    const kept = await assign(mine.id, both.headers, { departmentId: t2.id, note: "moving" });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json().conversation).toMatchObject({
      departmentId: t2.id,
      assignee: { id: both.id },
    });
  });

  it("S16 200 · ownership — moved out of the caller's sight: the move is answered, never a 404", async () => {
    const { a, t2, agent1, agent2, c } = await serving();
    await available(a, agent2.id);
    const res = await assign(c.id, agent1.headers, { departmentId: t2.id, note: "technical" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      conversation: null,
      ticket: null,
      related: null,
      session: null,
      requester: null,
      moved: {
        conversationId: c.id,
        assigneeId: null,
        departmentId: t2.id,
        department: { id: t2.id, name: { en: "Team" } },
      },
    });
    // The read is as it was: they do not see it, so neither may they try again.
    expectError(
      await app.inject({ url: `${DESK}/${c.id}`, headers: agent1.headers }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await assign(c.id, agent1.headers, { departmentId: t2.id, note: "again" }),
      404,
      "NOT_FOUND",
    );
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(1);
  });

  it("S17 200 · ownership — a dispatcher who oversees nothing sends one to a team they are not on, to a person there", async () => {
    const { a, t1, t2, agent2, c } = await world();
    const dispatcher = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t1]);
    const res = await assign(c.id, dispatcher.headers, {
      assigneeId: agent2.id,
      departmentId: t2.id,
      note: "billing",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      conversation: null,
      moved: { conversationId: c.id, assigneeId: agent2.id, departmentId: t2.id },
    });
    const seen = await conversation(a.id, { departmentId: t1.id });
    const kept = await assign(seen.id, dispatcher.headers, { assigneeId: dispatcher.id });
    expect(kept.json()).toMatchObject({ conversation: { id: seen.id }, moved: null });
  });

  it("S11 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/assign`, payload: { assigneeId: null } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
