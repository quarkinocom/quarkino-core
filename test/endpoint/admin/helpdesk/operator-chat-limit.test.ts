import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { beat } = await import("../../../../src/services/helpdesk/routing/presence.service.js");
const { DESK, DESK_MODULES, auditOf, conversation, liveChat, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

/**
 * An operator's own chat limit (#183): set by a lead with
 * `helpdesk:configure`, read first by routing and a claim (D5) and by a
 * transfer (D6), shown to the operator on `GET /admin/helpdesk/me`. Null
 * falls back to the team's limit, else 3.
 */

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

const put = (userId: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({
    method: "PUT",
    url: `/admin/helpdesk/operators/${userId}/chat-limit`,
    headers,
    payload: payload as object,
  });

const ownLimit = async (organizationId: string, userId: string) =>
  (
    await prisma.helpdeskAgentProfile.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    })
  )?.maxConcurrentChats ?? null;

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const lead = await operator(app, a, ["helpdesk:work", "helpdesk:configure"], [t], {
    lead: true,
  });
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  return { a, t, lead, agent };
}

describe("PUT /admin/helpdesk/operators/{userId}/chat-limit — set how many live chats an operator serves at once", () => {
  it("S1 200 · round-trip — a lead sets it: stored, shown on the agent's /me as their own, audited, routing asked", async () => {
    const { a, t, lead, agent } = await world();
    const res = await put(agent.id, lead.headers, { maxConcurrentChats: 5 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().chatLimit).toMatchObject({ userId: agent.id, maxConcurrentChats: 5 });
    expect(await ownLimit(a.id, agent.id)).toBe(5);
    // A profile made by the write is OFFLINE, as a missing one reads.
    expect(
      await prisma.helpdeskAgentProfile.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId: a.id, userId: agent.id } },
      }),
    ).toMatchObject({ status: "OFFLINE" });
    const me = (
      await app.inject({ method: "GET", url: "/admin/helpdesk/me", headers: agent.headers })
    ).json().agent;
    expect(me.chat).toEqual({ load: 0, own: 5, limit: 5, limitSource: "own" });
    expect(me.departments[0].chat).toEqual({ limit: 5, limitSource: "own" });
    const [entry] = await auditOf("helpdesk.operator.chat_limit_updated");
    expect(entry).toMatchObject({
      actorId: lead.id,
      targetType: "user",
      targetId: agent.id,
      organizationId: a.id,
      metadata: { maxConcurrentChats: { from: null, to: 5 } },
    });
    expect(add).toHaveBeenCalledWith(
      "helpdesk.route",
      expect.objectContaining({ organizationId: a.id, departmentId: t.id }),
      expect.anything(),
    );
  });

  it("S2 200 · round-trip — null takes it away: the team's limit applies, and /me says the team's", async () => {
    const { a, t, lead, agent } = await world();
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, maxConcurrentChats: 4 },
    });
    await put(agent.id, lead.headers, { maxConcurrentChats: 2 });
    const res = await put(agent.id, lead.headers, { maxConcurrentChats: null });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().chatLimit.maxConcurrentChats).toBeNull();
    expect(await ownLimit(a.id, agent.id)).toBeNull();
    const me = (
      await app.inject({ method: "GET", url: "/admin/helpdesk/me", headers: agent.headers })
    ).json().agent;
    expect(me.chat).toMatchObject({ own: null, limit: 3, limitSource: "default" });
    expect(me.departments[0].chat).toEqual({ limit: 4, limitSource: "team" });
    const entries = await auditOf("helpdesk.operator.chat_limit_updated");
    expect(entries.map((e) => e.metadata)).toEqual([
      { maxConcurrentChats: { from: null, to: 2 } },
      { maxConcurrentChats: { from: 2, to: null } },
    ]);
  });

  it("S3 200 · round-trip — the limit is what routing and a claim count: at it, a claim is 409; raised, the claim is taken", async () => {
    const { a, t, lead, agent } = await world();
    await put(agent.id, lead.headers, { maxConcurrentChats: 1 });
    const busy = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
    await liveChat(busy, agent.id);
    const waiting = await conversation(a.id, { departmentId: t.id });
    await prisma.helpdeskChatSession.create({
      data: {
        conversationId: waiting.id,
        organizationId: a.id,
        departmentId: t.id,
        state: "QUEUED",
        firstSeq: 1,
      },
    });
    const claim = () =>
      app.inject({ method: "POST", url: `${DESK}/${waiting.id}/claim`, headers: agent.headers });
    const refused = await claim();
    expect(expectError(refused, 409, "CONFLICT").key).toBe("helpdesk.over_capacity");
    expect(refused.json().error.details).toEqual({ load: 1, capacity: 1 });
    await put(agent.id, lead.headers, { maxConcurrentChats: 2 });
    expect((await claim()).statusCode).toBe(200);
  });

  it("S11 200 · round-trip — after null, a claim counts the team's limit: 409 at the team's 1", async () => {
    const { a, t, lead, agent } = await world();
    await prisma.helpdeskDepartmentSettings.create({
      data: { organizationId: a.id, departmentId: t.id, maxConcurrentChats: 1 },
    });
    await put(agent.id, lead.headers, { maxConcurrentChats: 2 });
    const busy = await conversation(a.id, { departmentId: t.id, assigneeId: agent.id });
    await liveChat(busy, agent.id);
    const waiting = await conversation(a.id, { departmentId: t.id });
    await prisma.helpdeskChatSession.create({
      data: {
        conversationId: waiting.id,
        organizationId: a.id,
        departmentId: t.id,
        state: "QUEUED",
        firstSeq: 1,
      },
    });
    await put(agent.id, lead.headers, { maxConcurrentChats: null });
    const refused = await app.inject({
      method: "POST",
      url: `${DESK}/${waiting.id}/claim`,
      headers: agent.headers,
    });
    expect(expectError(refused, 409, "CONFLICT").key).toBe("helpdesk.over_capacity");
    expect(refused.json().error.details).toEqual({ load: 1, capacity: 1 });
  });

  it("S4 200 · idempotent — the same value again changes nothing: no second audit entry, no routing", async () => {
    const { lead, agent } = await world();
    await put(agent.id, lead.headers, { maxConcurrentChats: 3 });
    add.mockClear();
    const again = await put(agent.id, lead.headers, { maxConcurrentChats: 3 });
    expect(again.statusCode).toBe(200);
    expect(await auditOf("helpdesk.operator.chat_limit_updated")).toHaveLength(1);
    expect(add).not.toHaveBeenCalled();
  });

  it("S5 400 · validation — out of range, not an integer, missing, an extra field; a malformed id", async () => {
    const { a, lead, agent } = await world();
    for (const payload of [
      { maxConcurrentChats: 0 },
      { maxConcurrentChats: 101 },
      { maxConcurrentChats: 2.5 },
      { maxConcurrentChats: "3" },
      {},
    ]) {
      expectValidationError(await put(agent.id, lead.headers, payload), "maxConcurrentChats");
    }
    expectError(
      await put(agent.id, lead.headers, { maxConcurrentChats: 2, status: "ONLINE" }),
      400,
      "REQUEST_VALIDATION",
    );
    expectValidationError(await put("a b", lead.headers, { maxConcurrentChats: 2 }), "userId");
    expect(await ownLimit(a.id, agent.id)).toBeNull();
  });

  it("S6 401 · unauth — no session, a garbage one; no field errors before the guard", async () => {
    const { agent } = await world();
    const none = await app.inject({
      method: "PUT",
      url: `/admin/helpdesk/operators/${agent.id}/chat-limit`,
      payload: { maxConcurrentChats: 0 },
    });
    expectError(none, 401, "UNAUTHORIZED");
    expect(none.json().error.details?.fields).toBeUndefined();
    expectError(
      await put(agent.id, { cookie: "sid=x" }, { maxConcurrentChats: 2 }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S7 403 · forbidden — the operator for themselves; helpdesk:assign, oversee and a stock lead without configure", async () => {
    const { a, t, agent } = await world();
    expectError(await put(agent.id, agent.headers, { maxConcurrentChats: 9 }), 403, "FORBIDDEN");
    const supportLead = await operator(
      app,
      a,
      [
        "helpdesk:work",
        "helpdesk:assign",
        "helpdesk:oversee",
        "helpdesk:moderate",
        "helpdesk:reports",
      ],
      [t],
      { lead: true },
    );
    expectError(
      await put(agent.id, supportLead.headers, { maxConcurrentChats: 9 }),
      403,
      "FORBIDDEN",
    );
    expect(await ownLimit(a.id, agent.id)).toBeNull();
  });

  it("S8 404 · notfound — nobody of that id; a member who cannot work the helpdesk", async () => {
    const { a, lead } = await world();
    const missing = await put("missing", lead.headers, { maxConcurrentChats: 2 });
    expect(expectError(missing, 404, "NOT_FOUND").key).toBe("helpdesk.operator_not_found");
    const clerk = await operator(app, a, ["departments:manage"]);
    const notOne = await put(clerk.id, lead.headers, { maxConcurrentChats: 2 });
    expect(expectError(notOne, 404, "NOT_FOUND").key).toBe("helpdesk.operator_not_found");
    expect(await prisma.helpdeskAgentProfile.count()).toBe(0);
  });

  it("S9 404 · ownership — a lead of A cannot set it for an operator of B; B's own limit is untouched", async () => {
    const { lead } = await world();
    const b = await organization();
    const theirs = await operator(app, b, ["helpdesk:work"]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: b.id, userId: theirs.id, maxConcurrentChats: 4 },
    });
    const res = await put(theirs.id, lead.headers, { maxConcurrentChats: 1 });
    expect(expectError(res, 404, "NOT_FOUND").key).toBe("helpdesk.operator_not_found");
    expect(await ownLimit(b.id, theirs.id)).toBe(4);
    expect(await auditOf("helpdesk.operator.chat_limit_updated")).toHaveLength(0);
  });

  it("S10 200 · ownership — one person in two organisations: a limit set in A is A's alone", async () => {
    const { a, lead, agent } = await world();
    const b = await organization();
    const role = (
      await prisma.membership.findFirstOrThrow({
        where: { userId: agent.id, organizationId: a.id },
      })
    ).roleId;
    await prisma.membership.create({
      data: { userId: agent.id, organizationId: b.id, roleId: role },
    });
    await beat(b.id, agent.id);
    await put(agent.id, lead.headers, { maxConcurrentChats: 7 });
    expect(await ownLimit(a.id, agent.id)).toBe(7);
    expect(await ownLimit(b.id, agent.id)).toBeNull();
    const inB = (
      await app.inject({
        method: "GET",
        url: "/admin/helpdesk/me",
        headers: { ...agent.headers, "x-organization": b.key },
      })
    ).json().agent;
    expect(inB.chat).toMatchObject({ own: null, limitSource: "default" });
  });
});
