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
  rootOperator,
  team,
  thread,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");
const { openMyTicket } =
  await import("../../../../src/services/helpdesk/requester/requester-ticket.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../../src/services/organization/constants.js");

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
  it("S1 200 · happy — a ticket with its fields; for the instance's operator, the requester's account behind the snapshot", async () => {
    // A shop of one organisation is the instance: its operators act at the
    // root, and see the account as before (#182 T1).
    const a = { id: ROOT_ORGANIZATION_ID };
    const t = await team(a.id);
    const agent = await rootOperator(app, ["helpdesk:work"]);
    await prisma.departmentMember.create({ data: { departmentId: t.id, userId: agent.id } });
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

  it("S9 200 · pii — a marketplace: a seller's operator sees what the customer gave the seller, never their account; the instance's sees the account", async () => {
    const [a, b] = [await organization(), await organization()];
    const sellerA = await operator(app, a, ["helpdesk:oversee", "helpdesk:work"]);
    const instance = await rootOperator(app, ["helpdesk:oversee@all_orgs"]);
    const u = await prisma.user.create({
      data: {
        email: "u@x.test",
        phone: "+989120000001",
        firstName: "Una",
        lastName: "Shared",
        locale: "fa",
      },
    });
    await prisma.membership.create({ data: { userId: u.id, organizationId: b.id } });
    const { ticket } = await openMyTicket(
      { userId: u.id, locale: null },
      { subject: "Where is it?", body: "Hello", clientMessageId: crypto.randomUUID() },
      a.id,
    );

    const seen = await get(ticket.id, sellerA.headers);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().requester).toEqual({
      userId: u.id,
      visitorId: null,
      // The name the customer opened the ticket under, written on it then.
      name: "Una Shared",
      email: null,
      phone: null,
      locale: null,
      previousCount: 0,
    });
    expect(JSON.stringify(seen.json())).not.toMatch(/u@x\.test|\+989120000001/);

    // A write that answers with the conversation answers the same panel.
    const tagged = await app.inject({
      method: "PATCH",
      url: `${DESK}/${ticket.id}`,
      headers: { ...sellerA.headers, "if-match": String(seen.json().conversation.version) },
      payload: { tags: ["late"] },
    });
    expect(tagged.statusCode).toBe(200);
    expect(tagged.json().requester).toMatchObject({ email: null, phone: null, locale: null });

    const wide = (await get(ticket.id, instance.headers)).json();
    expect(wide.requester).toMatchObject({
      name: "Una Shared",
      email: "u@x.test",
      phone: "+989120000001",
      locale: "fa",
    });
  });

  it("S10 200 · pii — what the conversation itself holds, a seller's operator sees", async () => {
    const a = await organization();
    const sellerA = await operator(app, a, ["helpdesk:oversee"]);
    const u = await prisma.user.create({
      data: { email: "u2@x.test", phone: "+989120000002", firstName: "Global", locale: "fa" },
    });
    const c = await conversation(a.id, {
      requesterUserId: u.id,
      requesterName: "Local",
      requesterEmail: "given@x.test",
    });
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterPhone: "+989129999999", requesterLocale: "en" },
    });
    const body = (await get(c.id, sellerA.headers)).json();
    expect(body.requester).toMatchObject({
      name: "Local",
      email: "given@x.test",
      phone: "+989129999999",
      locale: "en",
    });
    expect(JSON.stringify(body)).not.toMatch(/Global|u2@x\.test|\+989120000002/);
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
