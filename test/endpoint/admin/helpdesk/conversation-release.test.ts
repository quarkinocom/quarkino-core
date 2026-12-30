import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, auditOf, conversation, eventsOf, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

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

/** Releasing (#182 C5b): back to the team's queue. One's own; another's with `helpdesk:assign`. */

const release = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/release`, headers });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/conversations/{id}/release — give it back to the queue", () => {
  it("S1 200 · round-trip — one's own: unowned, in its team, recorded and audited", async () => {
    const { t, agent, c } = await world();
    const res = await release(c.id, agent.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({ assignee: null, departmentId: t.id });
    const [event] = await eventsOf(c.id, "assignment");
    expect(event!.event).toMatchObject({ how: "release", to: { assigneeId: null } });
    expect(await auditOf("helpdesk.conversation.released")).toHaveLength(1);
  });

  it("S2 409 · conflict — somebody else's, without assign; and an unowned one", async () => {
    const { a, t, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    expect(expectError(await release(c.id, colleague.headers), 409, "CONFLICT").key).toBe(
      "helpdesk.not_assigned_to_you",
    );
    const unowned = await conversation(a.id, { departmentId: t.id });
    expectError(await release(unowned.id, colleague.headers), 409, "CONFLICT");
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId,
    ).not.toBeNull();
  });

  it("S3 200 · ownership — a lead with assign takes it from its owner", async () => {
    const { a, t, c } = await world();
    const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
    expect((await release(c.id, lead.headers)).statusCode).toBe(200);
    expect(
      (await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } })).assigneeId,
    ).toBeNull();
    const [event] = await eventsOf(c.id, "assignment");
    expect(event!.event).toMatchObject({ how: "unassign" });
  });

  it("S4 404 · notfound — another team's, another organisation's", async () => {
    const { a, agent } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id]) {
      expectError(await release(id, agent.headers), 404, "NOT_FOUND");
    }
  });

  it("S5 403 · forbidden — oversee alone", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await release(c.id, overseer.headers), 403, "FORBIDDEN");
  });

  it("S7 200 · ownership — one's own in a team one is no longer on: given back, and out of sight", async () => {
    const { t, agent, c } = await world();
    await prisma.departmentMember.deleteMany({ where: { userId: agent.id } });
    const res = await release(c.id, agent.headers);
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
        departmentId: t.id,
        department: { id: t.id, name: { en: "Team" } },
      },
    });
    expect(await auditOf("helpdesk.conversation.released")).toHaveLength(1);
    // It was theirs to see only while it was theirs.
    expectError(await release(c.id, agent.headers), 404, "NOT_FOUND");
  });

  it("S6 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/release` }),
      401,
      "UNAUTHORIZED",
    );
  });
});
