import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * The rendezvous for the race (S9): armed, the row lock waits until two
 * claims have both resolved the conversation and reached it, then lets both
 * through at once. The seam is the repository's export, which the assignment
 * service imports, so the real lock still decides who wins.
 */
const rendezvous = vi.hoisted(() => ({
  armed: false,
  waiting: [] as (() => void)[],
}));
vi.mock(
  "../../../../src/repositories/helpdesk/desk-write.repository.js",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../../../../src/repositories/helpdesk/desk-write.repository.js")
      >();
    return {
      ...real,
      lockDeskConversation: async (...args: Parameters<typeof real.lockDeskConversation>) => {
        if (rendezvous.armed) {
          await new Promise<void>((arrive) => {
            rendezvous.waiting.push(arrive);
            if (rendezvous.waiting.length === 2) for (const go of rendezvous.waiting) go();
          });
        }
        return real.lockDeskConversation(...args);
      },
    };
  },
);

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const {
  DESK,
  DESK_MODULES,
  auditOf,
  conversation,
  eventsOf,
  operator,
  organization,
  rootOperator,
  queuedChat,
  sessionOf,
  stored,
  team,
  ticketOn,
  unroutedToLeads,
} = await import("../../../helpers/helpdesk-desk.js");

/**
 * Claiming a conversation (#182 C5b, D-011 §9.1): the caller becomes its
 * owner, once. The move is one transaction with a conditional write, written
 * on the thread as an internal event, and audited.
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
  rendezvous.armed = false;
  rendezvous.waiting = [];
  await resetDatabase();
});

const claim = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/claim`, headers });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/conversations/{id}/claim — take an unassigned conversation", () => {
  it("S1 200 · round-trip — the caller owns it; the detail says so; an event and an audit entry", async () => {
    const { t, agent, c } = await world();
    const res = await claim(c.id, agent.headers);
    expect(res.statusCode).toBe(200);
    expect(res.json().conversation).toMatchObject({
      id: c.id,
      assignee: { id: agent.id },
      departmentId: t.id,
      version: 1,
    });
    expect((await stored(c.id)).assigneeId).toBe(agent.id);
    const [event] = await eventsOf(c.id, "assignment");
    expect(event).toMatchObject({
      visibility: "INTERNAL",
      publicSeq: null,
      authorType: "AGENT",
      authorUserId: agent.id,
      event: {
        type: "assignment",
        how: "claim",
        from: { assigneeId: null, departmentId: t.id },
        to: { assigneeId: agent.id, departmentId: t.id },
      },
    });
    const [entry] = await auditOf("helpdesk.conversation.claimed");
    expect(entry).toMatchObject({
      actorId: agent.id,
      targetType: "helpdesk_conversation",
      targetId: c.id,
      metadata: { how: "claim", by: "operator" },
    });
    const thread = (
      await app.inject({ method: "GET", url: `${DESK}/${c.id}/messages`, headers: agent.headers })
    ).json();
    expect(thread.messages.map((m: { kind: string }) => m.kind)).toEqual(["EVENT"]);
  });

  it("S2 200 · round-trip — a NEW ticket becomes OPEN: an operator acted on it", async () => {
    const { agent, c } = await world();
    await ticketOn(c, "NEW");
    const res = await claim(c.id, agent.headers);
    expect(res.json().ticket.status).toBe("OPEN");
    expect(await eventsOf(c.id, "ticket_status")).toHaveLength(1);
  });

  it("S3 200 · idempotent — a claim by its owner writes nothing more", async () => {
    const { agent, c } = await world();
    await claim(c.id, agent.headers);
    const again = await claim(c.id, agent.headers);
    expect(again.statusCode).toBe(200);
    expect(again.json().conversation.version).toBe(1);
    expect(await eventsOf(c.id, "assignment")).toHaveLength(1);
    expect(await auditOf("helpdesk.conversation.claimed")).toHaveLength(1);
  });

  it("S4 409 · conflict — somebody owns it: `helpdesk.already_claimed`, nothing written", async () => {
    const { a, t, c } = await world();
    const first = await operator(app, a, ["helpdesk:work"], [t]);
    const second = await operator(app, a, ["helpdesk:work"], [t]);
    await claim(c.id, first.headers);
    const res = await claim(c.id, second.headers);
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.key).toBe("helpdesk.already_claimed");
    expect((await stored(c.id)).assigneeId).toBe(first.id);
  });

  it("S5 409 · conflict — a closed conversation takes no claim", async () => {
    const a = await organization();
    const t = await team(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const c = await conversation(a.id, { departmentId: t.id, isOpen: false });
    const res = await claim(c.id, agent.headers);
    expectError(res, 409, "CONFLICT");
    expect(res.json().error.key).toBe("helpdesk.closed_read_only");
    expect((await stored(c.id)).assigneeId).toBeNull();
  });

  it("S6 404 · notfound — another team's, another organisation's and a missing one: one 404, nothing written", async () => {
    const { a, agent } = await world();
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [other.id, elsewhere.id, "cm_missing"]) {
      const res = await claim(id, agent.headers);
      expectError(res, 404, "NOT_FOUND");
      expect(res.json().error.key).toBe("helpdesk.conversation_not_found");
    }
    expect(await prisma.helpdeskConversation.count({ where: { assigneeId: { not: null } } })).toBe(
      0,
    );
  });

  it("S7 404 · ownership — `helpdesk:work@own` reaches only what is theirs; under `leads`, unrouted is the leads'", async () => {
    const a = await organization();
    const t = await team(a.id);
    const own = await operator(app, a, ["helpdesk:work@own"], [t]);
    const c = await conversation(a.id, { departmentId: t.id });
    expectError(await claim(c.id, own.headers), 404, "NOT_FOUND");

    await unroutedToLeads(a.id);
    const agent = await operator(app, a, ["helpdesk:work"], [t]);
    const unrouted = await conversation(a.id);
    expectError(await claim(unrouted.id, agent.headers), 404, "NOT_FOUND");
  });

  it("S8 403 · forbidden — oversee alone may read it and not take it; all_orgs may not take another organisation's", async () => {
    const a = await organization();
    const t = await team(a.id);
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    const c = await conversation(a.id, { departmentId: t.id });
    expectError(await claim(c.id, overseer.headers), 403, "FORBIDDEN");

    const wide = await rootOperator(app, ["helpdesk:work", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    const res = await claim(elsewhere.id, wide.headers);
    expectError(res, 403, "FORBIDDEN");
    expect(res.json().error.key).toBe("helpdesk.cross_organization_write");
    expect((await stored(elsewhere.id)).assigneeId).toBeNull();
  });

  it("S9 409 · race — two claims at once: one 200, one `helpdesk.already_claimed`, one owner, one event", async () => {
    const { a, t, c } = await world();
    const first = await operator(app, a, ["helpdesk:work"], [t]);
    const second = await operator(app, a, ["helpdesk:work"], [t]);
    rendezvous.armed = true;
    const answers = await Promise.all([claim(c.id, first.headers), claim(c.id, second.headers)]);
    expect(rendezvous.waiting).toHaveLength(2);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const lost = answers.find((r) => r.statusCode === 409)!;
    expect(lost.json().error.key).toBe("helpdesk.already_claimed");
    const won = answers.find((r) => r.statusCode === 200)!;
    expect((await stored(c.id)).assigneeId).toBe(won.json().conversation.assignee.id);
    expect(await eventsOf(c.id, "assignment")).toHaveLength(1);
    expect(await auditOf("helpdesk.conversation.claimed")).toHaveLength(1);
  });

  it("S10 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "POST", url: `${DESK}/x/claim` }), 401, "UNAUTHORIZED");
  });

  // #183 D5: a claim is the manual pickup of a waiting chat.
  it("S11 200 · round-trip — a waiting chat picked up: its session is served by the caller", async () => {
    const { a, t, agent } = await world();
    const chat = await queuedChat(a.id, { departmentId: t.id });
    const res = await claim(chat.id, agent.headers);
    expect(res.statusCode).toBe(200);
    expect((await stored(chat.id)).assigneeId).toBe(agent.id);
    expect(await sessionOf(chat.id)).toMatchObject({ state: "ACTIVE", agentId: agent.id });
  });

  it("S12 409 · conflict — a chat for somebody already serving their limit: `helpdesk.over_capacity`, nothing written", async () => {
    const { a, t, agent } = await world();
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, maxConcurrentChats: 1 },
    });
    await claim((await queuedChat(a.id, { departmentId: t.id })).id, agent.headers);
    const next = await queuedChat(a.id, { departmentId: t.id });
    const res = await claim(next.id, agent.headers);
    const envelope = expectError(res, 409, "CONFLICT");
    expect(envelope.key).toBe("helpdesk.over_capacity");
    expect(res.json().error.details).toEqual({ load: 1, capacity: 1 });
    expect((await stored(next.id)).assigneeId).toBeNull();
    expect(await sessionOf(next.id)).toMatchObject({ state: "QUEUED", agentId: null });
  });
});
