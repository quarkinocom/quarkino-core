import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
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
 * The agent ends a live chat (#183 D6, `livechat-technical.md` §3.2, §4.5):
 * the session ends `agent`, the visitor is told on the thread, and the
 * conversation stays open for the reopen window.
 */

const end = (id: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/end`, headers });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const colleague = await operator(app, a, ["helpdesk:work"], [t]);
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t]);
  const c = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
  const session = await liveChat(c, agent.id);
  return { a, t, agent, colleague, lead, c, session };
}

const sessionOf = (id: string) => prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id } });

describe("POST /admin/helpdesk/conversations/{id}/end — the agent ends a live chat", () => {
  it("S1 200 · round-trip — its agent ends it: ENDED `agent`, missed, told on the thread, audited, still open", async () => {
    const { agent, c, session } = await world();
    const res = await end(c.id, agent.headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().session).toBeNull();
    expect(res.json().conversation).toMatchObject({ id: c.id, isOpen: true });
    expect(await sessionOf(session.id)).toMatchObject({
      state: "ENDED",
      endedBy: "agent",
      missed: true,
      agentId: agent.id,
    });
    const [ended] = await eventsOf(c.id, "chat_ended");
    expect(ended).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM" });
    expect(ended!.event).toMatchObject({ by: "agent", missed: true });
    expect((await sessionOf(session.id)).lastSeq).toBe(ended!.seq);
    const [entry] = await auditOf("helpdesk.chat.ended");
    expect(entry).toMatchObject({
      actorId: agent.id,
      targetId: c.id,
      metadata: { sessionId: session.id, by: "agent", missed: true },
    });
    expect((await stored(c.id)).isOpen).toBe(true);
    const thread = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: agent.headers,
    });
    expect(thread.statusCode, thread.body).toBe(200);
    expect(
      (thread.json().messages as { event: { type?: string } | null }[]).map((m) => m.event?.type),
    ).toContain("chat_ended");
  });

  it("S2 200 · round-trip — a lead with helpdesk:assign ends somebody else's, and a queued one", async () => {
    const { a, t, lead, c, session } = await world();
    expect((await end(c.id, lead.headers)).statusCode).toBe(200);
    expect((await sessionOf(session.id)).endedBy).toBe("agent");
    const waiting = await conversation(a.id, { departmentId: t.id });
    const queued = await prisma.helpdeskChatSession.create({
      data: { conversationId: waiting.id, organizationId: a.id, state: "QUEUED", firstSeq: 1 },
    });
    expect((await end(waiting.id, lead.headers)).statusCode).toBe(200);
    expect(await sessionOf(queued.id)).toMatchObject({ state: "ENDED", endedBy: "agent" });
  });

  it("S3 409 · conflict — somebody else's chat without helpdesk:assign: not_assigned_to_you, nothing ends", async () => {
    const { colleague, c, session } = await world();
    const res = await end(c.id, colleague.headers);
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.not_assigned_to_you");
    expect((await sessionOf(session.id)).state).toBe("ACTIVE");
    expect(await eventsOf(c.id, "chat_ended")).toHaveLength(0);
  });

  it("S4 409 · conflict — nothing live: chat_not_live (a second end, a conversation with no chat)", async () => {
    const { a, t, agent, c } = await world();
    await end(c.id, agent.headers);
    expect(expectError(await end(c.id, agent.headers), 409, "CONFLICT").key).toBe(
      "helpdesk.chat_not_live",
    );
    const plain = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
    expect(expectError(await end(plain.id, agent.headers), 409, "CONFLICT").key).toBe(
      "helpdesk.chat_not_live",
    );
    expect(await auditOf("helpdesk.chat.ended")).toHaveLength(1);
  });

  it("S5 403 · forbidden — no helpdesk:work; oversee@all_orgs on another organisation's", async () => {
    const { a, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(await end(c.id, overseer.headers), 403, "FORBIDDEN");
    const wide = await rootOperator(app, [
      "helpdesk:work",
      "helpdesk:assign",
      "helpdesk:oversee@all_orgs",
    ]);
    const b = await organization();
    const elsewhere = await conversation(b.id);
    const theirs = await liveChat(elsewhere, null);
    const res = await end(elsewhere.id, wide.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
    expect((await sessionOf(theirs.id)).state).toBe("ACTIVE");
  });

  it("S6 404 · notfound — another team's, another organisation's, a missing one", async () => {
    const { a, agent } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    await liveChat(hidden, null);
    const elsewhere = await conversation((await organization()).id);
    await liveChat(elsewhere, null);
    for (const id of [hidden.id, elsewhere.id, "cm_missing"]) {
      expectError(await end(id, agent.headers), 404, "NOT_FOUND");
    }
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "POST", url: `${DESK}/x/end` }), 401, "UNAUTHORIZED");
  });
});
