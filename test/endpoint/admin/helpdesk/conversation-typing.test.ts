import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { setFeature } = await import("../../../helpers/features.js");
const { isSentinel, listenLive } = await import("../../../helpers/live-channel.js");
const { DESK, DESK_MODULES, conversation, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");
const { realtimeApi } = await import("../../../../src/modules/kernel/public/realtime.js");
const { HELPDESK_DESK_LIVE_STREAM, HELPDESK_THREAD_LIVE_STREAM } =
  await import("../../../../src/services/helpdesk/realtime/live-kinds.js");
const { realtimeLosses, resetRealtimeLossesForTests } =
  await import("../../../../src/services/realtime/api.js");

/**
 * An operator's typing (#183 D7, D-011 K4): said live on the conversation's
 * `helpdesk.deskLive` topic and, for the reply, its `helpdesk.threadLive`;
 * kept nowhere. What is asserted is what reached the live channels, read raw
 * from Redis, and that nothing reached the database.
 */

let app: FastifyInstance;
let listener: Awaited<ReturnType<typeof listenLive>> | null = null;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await setFeature("realtime", true);
  await setFeature("helpdesk_tickets", true);
  resetRealtimeLossesForTests();
});
afterEach(async () => {
  await listener?.close();
  listener = null;
});

const post = (id: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({
    method: "POST",
    url: `${DESK}/${id}/typing`,
    headers,
    payload: payload as object,
  });

const topicsOf = (id: string) => ({
  desk: realtimeApi.topic(HELPDESK_DESK_LIVE_STREAM, id),
  thread: realtimeApi.topic(HELPDESK_THREAD_LIVE_STREAM, id),
});

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  const topics = topicsOf(c.id);
  listener = await listenLive([topics.desk, topics.thread]);
  return { a, t, agent, c, topics };
}

describe("POST /admin/helpdesk/conversations/{id}/typing — said live, kept nowhere", () => {
  it("S1 204 · happy — a reply's typing reaches the desk by id and the requester by name; its stop too", async () => {
    const { agent, c, topics } = await world();
    const before = await prisma.helpdeskMessage.count();
    expect((await post(c.id, agent.headers, { active: true, target: "reply" })).statusCode).toBe(
      204,
    );
    expect(await listener!.next()).toEqual({
      topic: topics.desk,
      name: "typing",
      data: { side: "agent", userId: agent.id, active: true, target: "reply" },
    });
    const told = await listener!.next();
    expect(told.topic).toBe(topics.thread);
    expect(told.data).toMatchObject({ side: "agent", active: true });
    expect(Object.keys(told.data as object).sort()).toEqual(["active", "name", "side"]);

    expect((await post(c.id, agent.headers, { active: false, target: "reply" })).statusCode).toBe(
      204,
    );
    expect((await listener!.next()).data).toMatchObject({ active: false });
    expect((await listener!.next()).data).toMatchObject({ active: false });
    expect(await prisma.helpdeskMessage.count()).toBe(before);
  });

  it("🔒 S2 204 · round-trip — a note's typing reaches the desk and never the requester", async () => {
    const { agent, c, topics } = await world();
    expect((await post(c.id, agent.headers, { active: true, target: "note" })).statusCode).toBe(
      204,
    );
    expect(await listener!.next()).toEqual({
      topic: topics.desk,
      name: "typing",
      data: { side: "agent", userId: agent.id, active: true, target: "note" },
    });
    await listener!.sentinel(topics.thread);
    const next = await listener!.next();
    expect(
      isSentinel(next),
      `the requester was told a note's typing: ${JSON.stringify(next)}`,
    ).toBe(true);
  });

  it("S3 429 · ratelimit — a second `active: true` within 2 s is refused; `active: false` is not", async () => {
    const { agent, c } = await world();
    expect((await post(c.id, agent.headers, { active: true, target: "note" })).statusCode).toBe(
      204,
    );
    const refused = await post(c.id, agent.headers, { active: true, target: "reply" });
    expect(refused.statusCode, "a second typing within 2 s was not refused").toBe(429);
    expectError(refused, 429, "RATE_LIMITED");
    expect(refused.json().error.messageKey ?? refused.json().error.key).toBeDefined();
    expect(refused.headers["retry-after"]).toBeDefined();
    expect((await post(c.id, agent.headers, { active: false, target: "reply" })).statusCode).toBe(
      204,
    );
  });

  it("S4 400 · validation — no target, an unknown target, a field it does not take", async () => {
    const { agent, c } = await world();
    expectValidationError(await post(c.id, agent.headers, { active: true }), "target");
    expectValidationError(
      await post(c.id, agent.headers, { active: true, target: "draft" }),
      "target",
    );
    expectValidationError(await post(c.id, agent.headers, { target: "reply" }), "active");
    expect(
      (await post(c.id, agent.headers, { active: true, target: "reply", preview: "x" })).statusCode,
    ).toBe(400);
  });

  it("🔒 S5 404 · notfound — another team's, another organisation's, missing: one 404, nothing said", async () => {
    const { a, agent } = await world();
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    const theirs = [topicsOf(other.id), topicsOf(elsewhere.id)];
    await listener!.close();
    listener = await listenLive(theirs.flatMap((t) => [t.desk, t.thread]));
    for (const id of [other.id, elsewhere.id, "cm_missing"]) {
      const res = await post(id, agent.headers, { active: true, target: "reply" });
      expect(res.statusCode, "an operator typed on a conversation out of their scope").toBe(404);
      expectError(res, 404, "NOT_FOUND");
      expect(res.json().error.messageKey ?? res.json().error.key).toBe(
        "helpdesk.conversation_not_found",
      );
    }
    for (const t of theirs) {
      await listener.sentinel(t.desk);
      expect(
        isSentinel(await listener.next()),
        "typing was said on a conversation out of scope",
      ).toBe(true);
    }
  });

  it("S6 404 · ownership — `@own` types only on what is assigned", async () => {
    const a = await organization();
    const t = await team(a.id);
    const own = await operator(app, a, ["helpdesk:work@own"], [t]);
    const queued = await conversation(a.id, { departmentId: t.id });
    const assigned = await conversation(a.id, { assigneeId: own.id });
    const queuedRes = await post(queued.id, own.headers, { active: true, target: "reply" });
    expect(queuedRes.statusCode, "an @own grant typed on an unassigned conversation").toBe(404);
    expectError(queuedRes, 404, "NOT_FOUND");
    expect(
      (await post(assigned.id, own.headers, { active: true, target: "reply" })).statusCode,
    ).toBe(204);
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(await app.inject({ method: "POST", url: `${DESK}/x/typing` }), 401, "UNAUTHORIZED");
  });

  it("S8 403 · forbidden — neither work nor oversee", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await post(c.id, op.headers, { active: true, target: "reply" }), 403, "FORBIDDEN");
  });

  it("S9 204 · feature-gate — the realtime layer off: still 204, nothing said, the no-op counted", async () => {
    const { agent, c, topics } = await world();
    await setFeature("realtime", false);
    // The layer remembers a switch for two seconds; its losses' reset forgets it.
    resetRealtimeLossesForTests();
    expect(
      (await post(c.id, agent.headers, { active: true, target: "reply" })).statusCode,
      "typing with realtime off failed the request",
    ).toBe(204);
    for (const topic of [topics.desk, topics.thread]) {
      await listener!.sentinel(topic);
      expect(isSentinel(await listener!.next()), "typing was said with realtime off").toBe(true);
    }
    expect(realtimeLosses().featureOff, "the no-op was not counted").toBe(2);
  });
});
