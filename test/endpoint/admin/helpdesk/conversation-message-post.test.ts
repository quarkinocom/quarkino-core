import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../../../src/services/organization/constants.js";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { applyTicketEvent } =
  await import("../../../../src/services/helpdesk/ticket/ticket.service.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { findConversationsOfRequester } =
  await import("../../../../src/repositories/helpdesk/conversation.repository.js");
const {
  DESK,
  DESK_MODULES,
  auditOf,
  clientId,
  conversation,
  eventsOf,
  operator,
  organization,
  rootOperator,
  stored,
  team,
  thread,
  ticketOn,
} = await import("../../../helpers/helpdesk-desk.js");
const { cannedReply } = await import("../../../helpers/helpdesk-canned.js");

/**
 * An operator's reply or note (#182 C5b, D-011 §9.1): appended through C3's
 * append, the ticket moved by C4's machine in the same transaction, audited.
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

const post = (id: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/messages`, headers, payload });

const reply = (over: object = {}) => ({
  body: "We are on it.",
  visibility: "PUBLIC",
  clientMessageId: clientId(),
  ...over,
});

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const requester = await prisma.user.create({
    data: { email: `req-${clientId()}@x.test`, firstName: "Sara" },
  });
  const c = await conversation(a.id, { departmentId: t.id, requesterUserId: requester.id });
  return { a, t, agent, c, requester };
}

describe("POST /admin/helpdesk/conversations/{id}/messages — reply or write a note", () => {
  it("S1 201 · round-trip — a public reply: stored in order, read back, the author by name and no email", async () => {
    const { agent, c } = await world();
    await thread(c.id, 1, agent.id);
    const res = await post(c.id, agent.headers, reply());
    expect(res.statusCode).toBe(201);
    const { message } = res.json();
    expect(message).toMatchObject({
      seq: 2,
      publicSeq: 2,
      visibility: "PUBLIC",
      authorType: "AGENT",
      author: { id: agent.id },
      body: "We are on it.",
      channel: "panel",
    });
    expect(Object.keys(message.author).sort()).toEqual(["firstName", "id", "lastName"]);
    expect(JSON.stringify(res.json())).not.toContain(agent.email);
    const after = await stored(c.id);
    expect(after).toMatchObject({ lastSeq: 2, lastPublicSeq: 2, lastPreview: "We are on it." });
    expect(after.lastAgentMessageAt).not.toBeNull();
    const listed = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}/messages`, headers: agent.headers })
    ).json();
    expect(listed.messages.at(-1).id).toBe(message.id);
    const [entry] = await auditOf("helpdesk.message.posted");
    expect(entry).toMatchObject({
      actorId: agent.id,
      targetId: c.id,
      metadata: { messageId: message.id, visibility: "PUBLIC", seq: 2 },
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain("We are on it.");
  });

  it("S2 201 · round-trip — a public reply on a NEW ticket opens it and records the first response, once", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "NEW");
    const first = (await post(c.id, agent.headers, reply())).json();
    expect(first.ticket).toMatchObject({ status: "OPEN" });
    expect(first.ticket.firstResponseAt).not.toBeNull();
    const second = (await post(c.id, agent.headers, reply({ body: "again" }))).json();
    expect(second.ticket.firstResponseAt).toBe(first.ticket.firstResponseAt);
    expect(await eventsOf(c.id, "ticket_status")).toHaveLength(1);
  });

  it("S3 201 · round-trip — `setStatus: SOLVED` with a reply: the reply, then the move; the conversation stays open (C4)", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "OPEN");
    const res = await post(c.id, agent.headers, reply({ setStatus: "SOLVED" }));
    expect(res.statusCode).toBe(201);
    expect(res.json().ticket.status).toBe("SOLVED");
    const [moved] = await eventsOf(c.id, "ticket_status");
    expect(moved!.event).toEqual({ type: "ticket_status", from: "OPEN", to: "SOLVED" });
    expect(moved!.seq).toBe(res.json().message.seq + 1);
    const after = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } });
    expect(after).toMatchObject({ isOpen: true, closedAt: null });
  });

  it("S4 201 · round-trip — a reply with `setStatus: OPEN` reopens a SOLVED ticket, by C4's machine", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "SOLVED");
    const res = await post(c.id, agent.headers, reply({ setStatus: "OPEN" }));
    expect(res.statusCode).toBe(201);
    expect(res.json().ticket.status).toBe("OPEN");
    const [moved] = await eventsOf(c.id, "ticket_status");
    expect(moved!.event).toEqual({ type: "ticket_status", from: "SOLVED", to: "OPEN" });
  });

  it("S5 201 · pii — a note is never the requester's: not in their copy, no publicSeq, no preview", async () => {
    const { agent, c, requester } = await world();
    await thread(c.id, 1, agent.id);
    const res = await post(c.id, agent.headers, reply({ visibility: "INTERNAL", body: "VIP" }));
    expect(res.statusCode).toBe(201);
    expect(res.json().message).toMatchObject({ visibility: "INTERNAL", publicSeq: null });
    const after = await stored(c.id);
    expect(after.lastPublicSeq).toBe(1);
    expect(after.lastPreview).not.toBe("VIP");
    const [theirs] = await findConversationsOfRequester(requester.id);
    expect(theirs!.messages.map((m) => m.body)).not.toContain("VIP");
  });

  it("S6 200 · idempotent — the same clientMessageId twice, in parallel too: one row, one audit entry", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "NEW");
    const body = reply();
    const [a, b] = await Promise.all([
      post(c.id, agent.headers, body),
      post(c.id, agent.headers, body),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.json().message.id).toBe(b.json().message.id);
    expect(
      await prisma.helpdeskMessage.count({ where: { conversationId: c.id, kind: "TEXT" } }),
    ).toBe(1);
    expect(await eventsOf(c.id, "ticket_status")).toHaveLength(1);
    expect(await auditOf("helpdesk.message.posted")).toHaveLength(1);
  });

  it("S7 409 · conflict — a public reply behind a newer requester message: `helpdesk.stale_reply` unless `force`", async () => {
    const { agent, c } = await world();
    await thread(c.id, 3, agent.id);
    const res = await post(c.id, agent.headers, reply({ basedOnSeq: 0 }));
    const envelope = expectError(res, 409, "CONFLICT");
    expect(envelope.key).toBe("helpdesk.stale_reply");
    expect(envelope.details).toMatchObject({ latestSeq: 3 });
    expect(
      (await post(c.id, agent.headers, reply({ basedOnSeq: 0, force: true }))).statusCode,
    ).toBe(201);
  });

  it("S8 409 · conflict — `setStatus` the machine refuses (a CLOSED ticket): nothing written", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "CLOSED");
    const res = await post(c.id, agent.headers, reply({ setStatus: "PENDING" }));
    const envelope = expectError(res, 409, "CONFLICT");
    expect(envelope.key).toBe("helpdesk.invalid_transition");
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: c.id } })).toBe(0);
  });

  it("S9 400 · validation — body missing, too long; visibility unknown; clientMessageId not a UUID", async () => {
    const { agent, c } = await world();
    expectValidationError(await post(c.id, agent.headers, reply({ body: "" })), "body");
    expectValidationError(
      await post(c.id, agent.headers, reply({ body: "x".repeat(10_001) })),
      "body",
    );
    expectValidationError(
      await post(c.id, agent.headers, reply({ visibility: "SECRET" })),
      "visibility",
    );
    expectValidationError(
      await post(c.id, agent.headers, reply({ clientMessageId: "nope" })),
      "clientMessageId",
    );
  });

  it("S10 404 · notfound — another team's, another organisation's, a missing one: nothing written", async () => {
    const { a, agent } = await world();
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [other.id, elsewhere.id, "cm_missing"]) {
      expectError(await post(id, agent.headers, reply()), 404, "NOT_FOUND");
    }
    expect(await prisma.helpdeskMessage.count()).toBe(0);
  });

  it("S11 403 · forbidden — oversee alone reads it and may not write in it", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await post(c.id, overseer.headers, reply()), 403, "FORBIDDEN");
  });

  it("S12 201 · audit — `oversee@all_orgs` with work writes into another organisation: an intervention, in its log", async () => {
    const b = await organization();
    const wide = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const c = await conversation(b.id);
    const res = await post(c.id, wide.headers, reply({ visibility: "INTERNAL" }));
    expect(res.statusCode).toBe(201);
    const [entry] = await auditOf("helpdesk.conversation.intervened");
    expect(entry).toMatchObject({
      actorId: wide.id,
      targetId: c.id,
      organizationId: b.id,
      metadata: { actingOrganizationId: ROOT_ORGANIZATION_ID, what: "note" },
    });
    expect(await auditOf("helpdesk.message.posted")).toHaveLength(1);
  });

  it("S14 201 · round-trip — solved by the desk, a plain reply is still taken and the conversation stays open; once auto-closed, 409", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "OPEN");
    const solved = await post(c.id, agent.headers, reply({ setStatus: "SOLVED" }));
    expect(solved.json().ticket.status).toBe("SOLVED");

    const res = await post(c.id, agent.headers, reply({ body: "One more thing." }));
    expect(res.statusCode).toBe(201);
    expect(res.json().ticket.status).toBe("SOLVED");
    expect(
      await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } }),
    ).toMatchObject({ isOpen: true, closedAt: null });

    await prisma.$transaction((tx) => applyTicketEvent(tx, c.id, { type: "auto_close" }));
    const closed = await prisma.helpdeskConversation.findUniqueOrThrow({ where: { id: c.id } });
    expect(closed.isOpen).toBe(false);
    const refused = await post(c.id, agent.headers, reply());
    expect(expectError(refused, 409, "CONFLICT").key).toBe("helpdesk.closed_read_only");
  });

  it("S13 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/messages`, payload: reply() }),
      401,
      "UNAUTHORIZED",
    );
  });
});

describe("POST /admin/helpdesk/conversations/{id}/messages — with a canned reply (#182 C11)", () => {
  it("S20 201 · happy — the placeholders are filled from the conversation, never the account", async () => {
    const { a, agent, c } = await world();
    await prisma.user.update({
      where: { id: agent.id },
      data: { firstName: "Reza", lastName: "A" },
    });
    await ticketOn(c, "OPEN", 42);
    // The account says "Sara"; the conversation holds what the requester told the organisation.
    await prisma.helpdeskConversation.update({
      where: { id: c.id },
      data: { requesterName: "S. K." },
    });
    const r = await cannedReply(a.id, { ownerUserId: agent.id });
    const res = await post(
      c.id,
      agent.headers,
      reply({
        body: "Hi {{requester.name}}, {{agent.name}} here on #{{conversation.number}} {{x.y}}",
        cannedReplyId: r.id,
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().message.body).toBe("Hi S. K., Reza A here on #42 {{x.y}}");
  });

  it("S21 201 · happy — without a canned reply, a body's braces are sent as typed", async () => {
    const { agent, c } = await world();
    const res = await post(c.id, agent.headers, reply({ body: "Hi {{requester.name}}" }));
    expect(res.json().message.body).toBe("Hi {{requester.name}}");
  });

  it("S22 404 · notfound — another operator's own reply, another organisation's, another team's; nothing written", async () => {
    const { a, agent, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"]);
    const otherTeam = await team(a.id);
    const refused = [
      await cannedReply(a.id, { ownerUserId: colleague.id }),
      await cannedReply((await organization()).id),
      await cannedReply(a.id, { departmentId: otherTeam.id }),
    ];
    for (const r of refused) {
      const res = await post(c.id, agent.headers, reply({ cannedReplyId: r.id }));
      expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.canned_reply_not_found");
    }
    expect(await prisma.helpdeskMessage.count({ where: { conversationId: c.id } })).toBe(0);
  });
});
