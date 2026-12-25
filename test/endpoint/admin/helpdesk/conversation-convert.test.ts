import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { reopenChat } =
  await import("../../../../src/services/helpdesk/chat/lifecycle/reopen.service.js");
const {
  rootOperator,
  DESK,
  DESK_MODULES,
  auditOf,
  conversation,
  eventsOf,
  liveChat,
  operator,
  organization,
  stored,
  team,
  ticketOn,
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
 * A chat becomes a ticket (#183 D6, D-011 §1): a ticket row on the same
 * conversation, no message copied, the live session ended `converted`, and
 * the status moved only through C4's machine.
 */

const convert = (id: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/convert-to-ticket`, headers, payload });
const end = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/end`, headers });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
  const session = await liveChat(c, agent.id);
  return { a, t, agent, c, session };
}

const sessionOf = (id: string) => prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id } });
const messageCount = (conversationId: string) =>
  prisma.helpdeskMessage.count({ where: { conversationId, kind: "TEXT" } });

/** Hold the conversation's row lock until `release` is called; resolves once it is held. */
async function holdLock(conversationId: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const taken = new Promise<void>((resolve) => (held = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM helpdesk_conversations WHERE id = ${conversationId} FOR UPDATE`;
      held();
      await released;
    },
    { timeout: 20_000 },
  );
  await taken;
  return { release, holder };
}

async function waitersAtLeast(n: number) {
  await vi.waitFor(
    async () => {
      const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
         WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      expect(Number(row!.n)).toBeGreaterThanOrEqual(n);
    },
    { timeout: 10_000, interval: 20 },
  );
}

describe("POST /admin/helpdesk/conversations/{id}/convert-to-ticket — a chat becomes a ticket", () => {
  it("S1 201 · round-trip — a ticket on the same conversation, OPEN, source chat; the session ends `converted`", async () => {
    const { agent, c, session } = await world();
    const before = await messageCount(c.id);
    const res = await convert(c.id, agent.headers, {
      subject: "Refund for order 12",
      priority: "HIGH",
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().ticket).toMatchObject({
      number: 1,
      subject: "Refund for order 12",
      status: "OPEN",
      priority: "HIGH",
      sourceType: "chat",
      sourceId: session.id,
    });
    expect(res.json().session).toBeNull();
    expect(await sessionOf(session.id)).toMatchObject({ state: "ENDED", endedBy: "converted" });
    // No message copied: the thread is the ticket's thread.
    expect(await messageCount(c.id)).toBe(before);
    expect(await prisma.helpdeskConversation.count()).toBe(1);
    const [told] = await eventsOf(c.id, "chat_converted");
    expect(told).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM" });
    expect(told!.event).toMatchObject({ ticketNumber: 1 });
    const [status] = await eventsOf(c.id, "ticket_status");
    expect(status!.event).toMatchObject({ from: "NEW", to: "OPEN" });
    expect(await eventsOf(c.id, "chat_ended")).toHaveLength(0);
    const [entry] = await auditOf("helpdesk.conversation.converted_to_ticket");
    expect(entry).toMatchObject({
      actorId: agent.id,
      metadata: { ticketNumber: 1, endedSessionId: session.id },
    });
    expect((await stored(c.id)).isOpen).toBe(true);
    // The desk's thread read carries the new event types (its payload schema is open).
    const thread = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
    });
    expect(thread.statusCode, thread.body).toBe(200);
    expect(
      (thread.json().messages as { event: { type?: string } | null }[]).map((m) => m.event?.type),
    ).toEqual(expect.arrayContaining(["chat_converted", "ticket_status"]));
    // From now on the conversation takes no new chat session.
    expect(await reopenChat(undefined, c.id)).toEqual({ kind: "refused", reason: "ticket" });
  });

  it("S2 201 · round-trip — a chat that already ended converts too", async () => {
    const { agent, c, session } = await world();
    await end(c.id, agent.headers);
    const res = await convert(c.id, agent.headers, { subject: "Follow up" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().ticket).toMatchObject({ status: "OPEN", priority: "NORMAL" });
    expect((await sessionOf(session.id)).endedBy).toBe("agent");
    expect(await auditOf("helpdesk.conversation.converted_to_ticket")).toHaveLength(1);
  });

  it("S3 409 · conflict — a ticket already: ticket_exists; a closed conversation: closed_read_only", async () => {
    const { a, t, agent, c } = await world();
    await ticketOn(c, "OPEN");
    expect(
      expectError(await convert(c.id, agent.headers, { subject: "x" }), 409, "CONFLICT").key,
    ).toBe("helpdesk.ticket_exists");
    const closed = await conversation(a.id, { departmentId: t.id, isOpen: false });
    expect(
      expectError(await convert(closed.id, agent.headers, { subject: "x" }), 409, "CONFLICT").key,
    ).toBe("helpdesk.closed_read_only");
    expect(await prisma.helpdeskTicket.count()).toBe(1);
  });

  it("S9 409 · ownership — somebody else's live chat without helpdesk:assign: not_assigned_to_you; a lead converts it", async () => {
    const { a, t, c, session } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    const refused = await convert(c.id, colleague.headers, { subject: "Mine now" });
    expect(expectError(refused, 409, "CONFLICT").key).toBe("helpdesk.not_assigned_to_you");
    expect((await sessionOf(session.id)).state).toBe("ACTIVE");
    expect(await prisma.helpdeskTicket.count()).toBe(0);
    const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
    const res = await convert(c.id, lead.headers, { subject: "Follow up" });
    expect(res.statusCode, res.body).toBe(201);
    expect((await sessionOf(session.id)).endedBy).toBe("converted");
  });

  it("S4 409 · race — convert and end at once: one ticket, the session ended once, whichever went first", async () => {
    const { agent, c, session } = await world();
    const { release, holder } = await holdLock(c.id);
    const converting = convert(c.id, agent.headers, { subject: "Race" });
    await waitersAtLeast(1);
    const ending = end(c.id, agent.headers);
    await waitersAtLeast(2);
    release();
    await holder;
    const [converted, ended] = await Promise.all([converting, ending]);
    // A conversion converts an ended chat too, so it never loses.
    expect(converted.statusCode, converted.body).toBe(201);
    const row = await sessionOf(session.id);
    expect(row.state).toBe("ENDED");
    if (ended.statusCode === 200) {
      expect(row.endedBy).toBe("agent");
    } else {
      expect(expectError(ended, 409, "CONFLICT").key).toBe("helpdesk.chat_not_live");
      expect(row.endedBy).toBe("converted");
    }
    expect(await prisma.helpdeskTicket.count({ where: { conversationId: c.id } })).toBe(1);
    expect(
      (await eventsOf(c.id, "chat_ended")).length + (row.endedBy === "converted" ? 1 : 0),
    ).toBe(1);
  });

  it("S5 403 · forbidden — no helpdesk:work; oversee@all_orgs on another organisation's", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await convert(c.id, overseer.headers, { subject: "x" }), 403, "FORBIDDEN");
    const wide = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    await liveChat(elsewhere, null);
    const res = await convert(elsewhere.id, wide.headers, { subject: "x" });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
    expect(await prisma.helpdeskTicket.count()).toBe(0);
  });

  it("S6 404 · notfound — another team's, another organisation's, a missing one", async () => {
    const { a, agent } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id, "cm_missing"]) {
      expectError(await convert(id, agent.headers, { subject: "x" }), 404, "NOT_FOUND");
    }
  });

  it("S7 400 · validation — no subject, an empty one, one over 250, an unknown priority", async () => {
    const { agent, c } = await world();
    expectValidationError(await convert(c.id, agent.headers, {}), "subject");
    expectValidationError(await convert(c.id, agent.headers, { subject: "" }), "subject");
    expectValidationError(
      await convert(c.id, agent.headers, { subject: "x".repeat(251) }),
      "subject",
    );
    expectValidationError(
      await convert(c.id, agent.headers, { subject: "x", priority: "NOW" }),
      "priority",
    );
    expect(await prisma.helpdeskTicket.count()).toBe(0);
  });

  it("S8 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/convert-to-ticket`, payload: {} }),
      401,
      "UNAUTHORIZED",
    );
  });
});
