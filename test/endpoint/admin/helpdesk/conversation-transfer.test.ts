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
const add = (queues.helpdeskQueue as { add: ReturnType<typeof vi.fn> }).add;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  add.mockClear();
});

/**
 * Transferring a live chat (#183 D6, `livechat-technical.md` §4.6): to an
 * agent who can take it now, or to a team with somebody who can; through the
 * assignment service, with the session moved in the same transaction.
 */

const transfer = (id: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/${id}/transfer`, headers, payload });

type Org = { id: string; key: string };

/** ONLINE with a live heartbeat: able to take a chat. */
async function available(org: Org, userId: string, maxConcurrentChats?: number) {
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

async function world() {
  const a = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const agent = await operator(app, a, ["helpdesk:work"], [t1]);
  const peer = await operator(app, a, ["helpdesk:work"], [t1]);
  const tech = await operator(app, a, ["helpdesk:work"], [t2]);
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:assign"], [t1, t2]);
  const c = await conversation(a.id, { departmentId: t1.id, assigneeId: agent.id });
  const session = await liveChat(c, agent.id);
  await prisma.helpdeskChatSession.update({
    where: { id: session.id },
    data: { departmentId: t1.id },
  });
  return { a, t1, t2, agent, peer, tech, lead, c, session };
}

const sessionOf = (id: string) => prisma.helpdeskChatSession.findUniqueOrThrow({ where: { id } });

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

describe("POST /admin/helpdesk/conversations/{id}/transfer — hand a live chat to another agent or team", () => {
  it("S1 200 · round-trip — its agent hands it to an available teammate: ACTIVE with them, recorded, audited", async () => {
    const { a, t1, agent, peer, c, session } = await world();
    await available(a, peer.id);
    const res = await transfer(c.id, agent.headers, { toAgentId: peer.id, note: "knows billing" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().transfer).toEqual({
      conversationId: c.id,
      to: "agent",
      assigneeId: peer.id,
      departmentId: t1.id,
      sessionState: "ACTIVE",
      changed: true,
    });
    expect(await sessionOf(session.id)).toMatchObject({ state: "ACTIVE", agentId: peer.id });
    const [moved] = (await eventsOf(c.id, "assignment")).slice(-1);
    expect(moved!.event).toMatchObject({ to: { assigneeId: peer.id }, note: "knows billing" });
    const [told] = await eventsOf(c.id, "chat_transferred");
    expect(told).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM" });
    expect(told!.event).toEqual({ type: "chat_transferred", to: "agent" });
    const [entry] = await auditOf("helpdesk.conversation.transferred");
    expect(entry).toMatchObject({
      actorId: agent.id,
      metadata: {
        sessionId: session.id,
        to: "agent",
        from: { assigneeId: agent.id, state: "ACTIVE" },
        moved: { assigneeId: peer.id, state: "ACTIVE" },
      },
    });
    expect(JSON.stringify(entry!.metadata)).not.toContain("knows billing");
    expect(await auditOf("helpdesk.conversation.assigned")).toHaveLength(1);
    const thread = await app.inject({
      method: "GET",
      url: `${DESK}/${c.id}/messages`,
      headers: peer.headers,
    });
    expect(thread.statusCode, thread.body).toBe(200);
    expect(
      (thread.json().messages as { event: { type?: string } | null }[]).map((m) => m.event?.type),
    ).toContain("chat_transferred");
  });

  it("S2 200 · round-trip — to a team: QUEUED there, unowned, routed; the visitor told the team's name", async () => {
    const { a, t2, agent, tech, c, session } = await world();
    await available(a, tech.id);
    const res = await transfer(c.id, agent.headers, { toDepartmentId: t2.id, note: "technical" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().transfer).toMatchObject({ assigneeId: null, sessionState: "QUEUED" });
    expect(await stored(c.id)).toMatchObject({ assigneeId: null, departmentId: t2.id });
    expect(await sessionOf(session.id)).toMatchObject({
      state: "QUEUED",
      agentId: null,
      departmentId: t2.id,
    });
    const [told] = await eventsOf(c.id, "chat_transferred");
    expect(told!.event).toMatchObject({
      to: "department",
      department: { id: t2.id, name: { en: "Team" } },
    });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      expect.objectContaining({ conversationId: c.id, notTo: agent.id }),
      expect.anything(),
    );
  });

  it("S3 200 · round-trip — a lead moves a queued chat to an agent on another team: ACTIVE, accepted", async () => {
    const { a, t2, agent, tech, lead, c, session } = await world();
    await prisma.helpdeskChatSession.update({
      where: { id: session.id },
      data: { state: "QUEUED", agentId: null, acceptedAt: null },
    });
    await available(a, tech.id);
    const res = await transfer(c.id, lead.headers, {
      toAgentId: tech.id,
      toDepartmentId: t2.id,
      note: "over to tech",
    });
    expect(res.statusCode, res.body).toBe(200);
    const moved = await sessionOf(session.id);
    expect(moved).toMatchObject({ state: "ACTIVE", agentId: tech.id, departmentId: t2.id });
    expect(moved.acceptedAt).not.toBeNull();
    expect((await stored(c.id)).assigneeId).toBe(tech.id);
    expect(agent.id).not.toBe(tech.id);
  });

  it("S4 422 · validation — the target cannot take it: offline, absent, at their limit; a team with nobody else", async () => {
    const { a, t1, t2, agent, peer, tech, c, session } = await world();
    const unavailable = async (payload: object, field: string) =>
      expect(
        expectFieldValidationError(await transfer(c.id, agent.headers, payload), field).key,
      ).toBe("helpdesk.transfer_target_unavailable");
    await unavailable({ toAgentId: peer.id, note: "x" }, "toAgentId"); // no profile
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: peer.id, status: "ONLINE" },
    });
    await unavailable({ toAgentId: peer.id, note: "x" }, "toAgentId"); // no heartbeat
    await beat(a.id, peer.id);
    await prisma.helpdeskAgentProfile.update({
      where: { organizationId_userId: { organizationId: a.id, userId: peer.id } },
      data: { maxConcurrentChats: 1 },
    });
    const busy = await conversation(a.id, { departmentId: t1.id, assigneeId: peer.id });
    await liveChat(busy, peer.id);
    await unavailable({ toAgentId: peer.id, note: "x" }, "toAgentId"); // at the limit
    await unavailable({ toDepartmentId: t2.id, note: "x" }, "toDepartmentId"); // nobody on t2
    // Somebody on the team who cannot work it there is not "available" either.
    await available(a, tech.id);
    await unavailable({ toAgentId: tech.id, note: "x" }, "toAgentId");
    expect(await sessionOf(session.id)).toMatchObject({ state: "ACTIVE", agentId: agent.id });
    expect(await auditOf("helpdesk.conversation.transferred")).toHaveLength(0);
  });

  it("S5 422 · validation — an inactive team is refused", async () => {
    const { a, agent, c } = await world();
    const off = await team(a.id);
    const member = await operator(app, a, ["helpdesk:work"], [off]);
    await available(a, member.id);
    await prisma.department.update({ where: { id: off.id }, data: { isActive: false } });
    const res = await transfer(c.id, agent.headers, { toDepartmentId: off.id, note: "x" });
    expect(res.statusCode).toBe(422);
    expect((await stored(c.id)).departmentId).not.toBe(off.id);
  });

  it("S6 409 · conflict — not theirs without helpdesk:assign; nothing live", async () => {
    const { a, t1, peer, agent, c } = await world();
    await available(a, agent.id);
    const res = await transfer(c.id, peer.headers, { toAgentId: agent.id, note: "x" });
    expect(expectError(res, 409, "CONFLICT").key).toBe("helpdesk.not_assigned_to_you");
    const plain = await conversation(a.id, { departmentId: t1.id, assigneeId: agent.id });
    await available(a, peer.id);
    const none = await transfer(plain.id, agent.headers, { toAgentId: peer.id, note: "x" });
    expect(expectError(none, 409, "CONFLICT").key).toBe("helpdesk.chat_not_live");
    // An offered chat (accept mode) waits on its offer: the machine refuses the move.
    const offered = await conversation(a.id, { departmentId: t1.id, assigneeId: agent.id });
    await prisma.helpdeskChatSession.create({
      data: {
        conversationId: offered.id,
        organizationId: a.id,
        departmentId: t1.id,
        state: "OFFERED",
        agentId: agent.id,
        firstSeq: 1,
      },
    });
    const waiting = await transfer(offered.id, agent.headers, { toAgentId: peer.id, note: "x" });
    expect(expectError(waiting, 409, "CONFLICT").key).toBe("helpdesk.chat_transfer_refused");
    expect((await stored(offered.id)).assigneeId).toBe(agent.id);
  });

  it("S7 409 · conflict — race: its agent sends two transfers at once; one moves it, the other is refused", async () => {
    const { a, agent, peer, lead, c, session } = await world();
    await available(a, peer.id);
    await available(a, lead.id);
    const { release, holder } = await holdLock(c.id);
    const first = transfer(c.id, agent.headers, { toAgentId: peer.id, note: "one" });
    await waitersAtLeast(1);
    const second = transfer(c.id, agent.headers, { toAgentId: lead.id, note: "two" });
    await waitersAtLeast(2);
    release();
    await holder;
    const results = await Promise.all([first, second]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    const refused = results.find((r) => r.statusCode === 409)!;
    expect(expectError(refused, 409, "CONFLICT").key).toBe("helpdesk.not_assigned_to_you");
    const winner = results[0]!.statusCode === 200 ? peer.id : lead.id;
    expect(await sessionOf(session.id)).toMatchObject({ state: "ACTIVE", agentId: winner });
    expect((await stored(c.id)).assigneeId).toBe(winner);
    expect(await eventsOf(c.id, "chat_transferred")).toHaveLength(1);
  });

  it("S8 403 · forbidden — neither work nor assign; oversee@all_orgs on another organisation's", async () => {
    const { a, peer, c } = await world();
    const overseer = await operator(app, a, ["helpdesk:oversee"]);
    expectError(
      await transfer(c.id, overseer.headers, { toAgentId: peer.id, note: "x" }),
      403,
      "FORBIDDEN",
    );
    const wide = await rootOperator(app, ["helpdesk:assign", "helpdesk:oversee@all_orgs"]);
    const elsewhere = await conversation((await organization()).id);
    await liveChat(elsewhere, null);
    const res = await transfer(elsewhere.id, wide.headers, { toAgentId: peer.id, note: "x" });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("helpdesk.cross_organization_write");
  });

  it("S9 404 · notfound — another team's, another organisation's, a missing one", async () => {
    const { a, agent, peer } = await world();
    const hidden = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [hidden.id, elsewhere.id, "cm_missing"]) {
      expectError(
        await transfer(id, agent.headers, { toAgentId: peer.id, note: "x" }),
        404,
        "NOT_FOUND",
      );
    }
  });

  it("S10 400 · validation — no target; no note", async () => {
    const { agent, peer, c } = await world();
    expectValidationError(await transfer(c.id, agent.headers, { note: "x" }));
    expectValidationError(await transfer(c.id, agent.headers, { toAgentId: peer.id }), "note");
  });

  it("S11 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/transfer`, payload: { note: "x" } }),
      401,
      "UNAUTHORIZED",
    );
  });
});
