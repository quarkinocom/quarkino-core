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
const {
  DESK,
  DESK_MODULES,
  TICKETS,
  auditOf,
  clientId,
  conversation,
  eventsOf,
  liveChat,
  operator,
  organization,
  team,
  thread,
  ticketOn,
  unroutedToLeads,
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
    const wide = await operator(app, a, ["helpdesk:assign", "helpdesk:oversee@all_orgs"]);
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

  it("S11 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/assign`, payload: { assigneeId: null } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
