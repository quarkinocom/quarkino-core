import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  conversation,
  operator,
  organization,
  readStateOf,
  team,
  thread,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");

/**
 * One conversation (#182 C5a): the conversation, its ticket, its chat session
 * that has not ended, and the requester panel. A conversation the caller may
 * not see answers the same 404 body as one that does not exist.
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

const get = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url: `${DESK}/${id}`, headers });

describe("GET /admin/helpdesk/conversations/{id} — a conversation, its ticket, its chat and its requester", () => {
  it("S1 200 · happy — a ticket with its fields, the requester's account behind the snapshot", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const requester = await prisma.user.create({
      data: { email: "sara@x.test", firstName: "Sara", lastName: "K" },
    });
    const c = await conversation(a.id, {
      departmentId: t.id,
      requesterUserId: requester.id,
      requesterName: null,
      requesterEmail: null,
    });
    await conversation(a.id, { departmentId: t.id, requesterUserId: requester.id });
    await prisma.helpdeskTicket.create({
      data: {
        conversationId: c.id,
        organizationId: a.id,
        number: 4,
        subject: "Late",
        status: "OPEN",
      },
    });
    await thread(c.id, 2, agent.id);

    const res = await get(c.id, agent.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.conversation).toMatchObject({
      id: c.id,
      lastSeq: 2,
      unread: 2,
      departmentId: t.id,
    });
    expect(body.ticket).toMatchObject({
      number: 4,
      subject: "Late",
      status: "OPEN",
      reopenCount: 0,
    });
    expect(body.session).toBeNull();
    expect(body.requester).toEqual({
      userId: requester.id,
      visitorId: null,
      name: "Sara K",
      email: "sara@x.test",
      phone: null,
      locale: requester.locale,
      previousCount: 1,
    });
  });

  it("S2 200 · happy — a chat: its open session and who serves it, no ticket", async () => {
    const a = await organization();
    const lead = await operator(app, a, ["helpdesk:oversee"]);
    const agent = await operator(app, a, ["helpdesk:work"]);
    const c = await conversation(a.id, { assigneeId: agent.id, channel: "widget" });
    await prisma.helpdeskChatSession.create({
      data: {
        organizationId: a.id,
        conversationId: c.id,
        firstSeq: 1,
        state: "ENDED",
        endedAt: new Date(),
      },
    });
    const open = await prisma.helpdeskChatSession.create({
      data: {
        organizationId: a.id,
        conversationId: c.id,
        firstSeq: 3,
        state: "ACTIVE",
        agentId: agent.id,
      },
    });
    const body = (await get(c.id, lead.headers)).json();
    expect(body.ticket).toBeNull();
    expect(body.session).toMatchObject({
      id: open.id,
      state: "ACTIVE",
      agentId: agent.id,
      agent: { id: agent.id },
      firstSeq: 3,
    });
    expect(Object.keys(body.session.agent).sort()).toEqual(["firstName", "id", "lastName"]);
    expect(body.conversation.assignee).toMatchObject({ id: agent.id });
  });

  it("S3 404 · notfound — no such conversation, and one outside the scope, answer the same body", async () => {
    const [a, b] = [await organization(), await organization()];
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const theirs = await conversation(a.id, { departmentId: other.id });
    const elsewhere = await conversation(b.id);
    const missing = await get("cm_nothing_here", agent.headers);
    expectError(missing, 404, "NOT_FOUND");
    for (const id of [theirs.id, elsewhere.id]) {
      const res = await get(id, agent.headers);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual(missing.json());
    }
  });

  it("S4 404 · ownership — `leads` hides the unrouted from an agent who leads nothing; `@own` sees only its own", async () => {
    const a = await organization();
    const t = await team(a.id);
    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const own = await operator(app, a, ["helpdesk:work@own"], [t]);
    const unrouted = await conversation(a.id);
    const queued = await conversation(a.id, { departmentId: t.id });
    const assigned = await conversation(a.id, { departmentId: t.id, assigneeId: own.id });
    expect((await get(unrouted.id, agent.headers)).statusCode).toBe(404);
    expect((await get(queued.id, agent.headers)).statusCode).toBe(200);
    expect((await get(queued.id, own.headers)).statusCode).toBe(404);
    expect((await get(assigned.id, own.headers)).statusCode).toBe(200);
  });

  it("S5 200 · pii — previousCount counts only what the caller may see", async () => {
    const a = await organization();
    const [mine, other] = [await team(a.id), await team(a.id)];
    const agent = await operator(app, a, ["helpdesk:work"], [mine]);
    const requester = await prisma.user.create({ data: { email: "p@x.test" } });
    const c = await conversation(a.id, { departmentId: mine.id, requesterUserId: requester.id });
    await conversation(a.id, { departmentId: other.id, requesterUserId: requester.id });
    await conversation((await organization()).id, { requesterUserId: requester.id });
    await conversation(a.id, { departmentId: mine.id }); // somebody else's, visible
    const body = (await get(c.id, agent.headers)).json();
    expect(body.requester.previousCount).toBe(0);
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|twoFactorSecret/);
  });

  it("S6 400 · validation — an id over its length", async () => {
    const op = await operator(app, await organization(), ["helpdesk:work"]);
    expectValidationError(await get("x".repeat(65), op.headers), "id");
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "GET", url: `${DESK}/any` }), 401, "UNAUTHORIZED");
  });

  it("S8 403 · forbidden — neither work nor oversee, even on a conversation assigned to them", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await get(c.id, op.headers), 403, "FORBIDDEN");
  });
});
