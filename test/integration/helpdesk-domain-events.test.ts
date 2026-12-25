import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { openTicket, applyTicketEvent } =
  await import("../../src/services/helpdesk/ticket/ticket.service.js");
const { appendMessage } = await import("../../src/services/helpdesk/core/message.service.js");
const { claim } = await import("../../src/services/helpdesk/routing/assignment.service.js");
const { conversation, organization, team, ticketOn } = await import("../helpers/helpdesk-desk.js");
const { HELPDESK_DOMAIN_EVENTS } = await import("../../src/modules/helpdesk/public/events.js");

/**
 * The helpdesk's domain events (#182 C11, D-011 §9.3), each written in the
 * transaction of the write it states, by the one service that writes it:
 * `helpdesk.ticket.created` (openTicket), `helpdesk.ticket.statusChanged`
 * (applyTicketEvent, on a move only), `helpdesk.ticket.assigned` (the
 * assignment service, on a ticket's move that changed something) and
 * `helpdesk.message.created` (the append, for a PUBLIC message only).
 *
 * 🔒 Every payload is ids, the organisation, a number and statuses: never the
 * requester's name, address or words, nor the ticket's subject. Each test
 * plants those and proves the outbox row holds none of them.
 */

// The composition declares the events; with the helpdesk off, `emit` writes nothing.
await composeFirstParty();

beforeEach(async () => resetDatabase());
afterAll(async () => resetDatabase());

const NAME = "Sara Planted";
const EMAIL = "sara.planted@example.test";
const SUBJECT = "A subject that is the requester's own";
const BODY = "Words that are the requester's own";

const outbox = (eventKey: string) =>
  prisma.domainEventOutbox.findMany({ where: { eventKey }, orderBy: { id: "asc" } });

function holdsNothingPersonal(payload: unknown) {
  const text = JSON.stringify(payload);
  for (const planted of [NAME, EMAIL, SUBJECT, BODY]) expect(text).not.toContain(planted);
}

async function aConversation(over: { departmentId?: string } = {}) {
  const org = await organization();
  const c = await conversation(org.id, { requesterName: NAME, requesterEmail: EMAIL, ...over });
  return { org, c };
}

describe("helpdesk.ticket.created", () => {
  it("is written with the ticket, naming its organisation and number, and nothing of the requester", async () => {
    const { org, c } = await aConversation();
    const ticket = await prisma.$transaction((tx) =>
      openTicket(tx, { conversationId: c.id, organizationId: org.id, subject: SUBJECT }),
    );
    const [row, ...more] = await outbox("helpdesk.ticket.created");
    expect(more).toHaveLength(0);
    expect(row!.payload).toEqual({
      conversationId: c.id,
      organizationId: org.id,
      number: ticket.number,
      status: "NEW",
      priority: "NORMAL",
    });
    holdsNothingPersonal(row!.payload);
  });

  it("rolls back with the ticket: a transaction that fails writes no event", async () => {
    const { org, c } = await aConversation();
    await expect(
      prisma.$transaction(async (tx) => {
        await openTicket(tx, { conversationId: c.id, organizationId: org.id, subject: SUBJECT });
        throw new Error("the rest of the write failed");
      }),
    ).rejects.toThrow("the rest of the write failed");
    expect(await outbox("helpdesk.ticket.created")).toHaveLength(0);
  });
});

describe("helpdesk.ticket.statusChanged", () => {
  it("states a move with its from and to, and nothing for an event that moves nothing", async () => {
    const { org, c } = await aConversation();
    const ticket = await ticketOn(c, "OPEN", 41);
    await prisma.$transaction((tx) => applyTicketEvent(tx, c.id, { type: "set", to: "PENDING" }));
    // PENDING → PENDING: no move, no event.
    await prisma.$transaction((tx) => applyTicketEvent(tx, c.id, { type: "set", to: "PENDING" }));
    const rows = await outbox("helpdesk.ticket.statusChanged");
    expect(rows.map((r) => r.payload)).toEqual([
      {
        conversationId: c.id,
        organizationId: org.id,
        number: ticket.number,
        from: "OPEN",
        to: "PENDING",
      },
    ]);
  });
});

describe("helpdesk.ticket.assigned", () => {
  it("states a ticket's claim, and not a claim that changed nothing", async () => {
    const t = await (async () => {
      const org = await organization();
      return { org, dept: await team(org.id) };
    })();
    const c = await conversation(t.org.id, {
      requesterName: NAME,
      requesterEmail: EMAIL,
      departmentId: t.dept.id,
    });
    await ticketOn(c, "NEW", 3);
    const agent = await prisma.user.create({ data: { email: "agent@example.test" } });
    await prisma.$transaction((tx) => claim(tx, c.id, { by: { userId: agent.id } }));
    await prisma.$transaction((tx) => claim(tx, c.id, { by: { userId: agent.id } }));
    const rows = await outbox("helpdesk.ticket.assigned");
    expect(rows.map((r) => r.payload)).toEqual([
      {
        conversationId: c.id,
        organizationId: t.org.id,
        assigneeId: agent.id,
        departmentId: t.dept.id,
      },
    ]);
  });

  it("is not stated for a conversation that is not a ticket", async () => {
    const { c } = await aConversation();
    const agent = await prisma.user.create({ data: { email: "agent@example.test" } });
    await prisma.$transaction((tx) => claim(tx, c.id, { by: { userId: agent.id } }));
    expect(await outbox("helpdesk.ticket.assigned")).toHaveLength(0);
  });
});

describe("helpdesk.message.created", () => {
  it("states a PUBLIC message by its id and place, never a note, and never its words", async () => {
    const { org, c } = await aConversation();
    const agent = await prisma.user.create({ data: { email: "agent@example.test" } });
    const said = await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER" },
      body: BODY,
      channel: "portal",
    });
    await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "INTERNAL",
      author: { type: "AGENT", userId: agent.id },
      body: "A note the requester never sees",
      channel: "panel",
    });
    expect(said.created).toBe(true);
    const rows = await outbox("helpdesk.message.created");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({
      conversationId: c.id,
      organizationId: org.id,
      messageId: said.message.id,
      publicSeq: 1,
      authorType: "REQUESTER",
      kind: "TEXT",
    });
    holdsNothingPersonal(rows[0]!.payload);
  });
});

describe("the four are declared to the bus", () => {
  it("each names its own key, and none takes a field that carries a person", () => {
    expect(HELPDESK_DOMAIN_EVENTS.map((e) => e.key)).toEqual([
      "helpdesk.ticket.created",
      "helpdesk.ticket.statusChanged",
      "helpdesk.ticket.assigned",
      "helpdesk.message.created",
    ]);
    for (const event of HELPDESK_DOMAIN_EVENTS) {
      const fields = Object.keys(
        (event.schema as { properties: Record<string, unknown> }).properties,
      );
      for (const field of fields) {
        expect(field, event.key).not.toMatch(/email|phone|name|subject|body/i);
      }
    }
  });
});
