import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { DESK, DESK_MODULES, conversation, operator, organization, team } =
  await import("../../../helpers/helpdesk-desk.js");

const { attendingOf, ATTENDING_TTL_SECONDS } =
  await import("../../../../src/services/helpdesk/core/presence.service.js");
const { listenLive } = await import("../../../helpers/live-channel.js");
const { setFeature } = await import("../../../helpers/features.js");
const { realtimeApi } = await import("../../../../src/modules/kernel/public/realtime.js");
const { HELPDESK_DESK_LIVE_STREAM, HELPDESK_THREAD_LIVE_STREAM } =
  await import("../../../../src/services/helpdesk/realtime/live-kinds.js");
const { resetRealtimeLossesForTests } = await import("../../../../src/services/realtime/api.js");

/**
 * An operator's attention on a conversation (#182 C5a, D-011 §5.5): held in
 * Redis for 30 s and never in the database, one per 2 s per operator and
 * conversation, and `left` never refused.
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

const post = (id: string, headers: Record<string, string>, payload: unknown) =>
  app.inject({
    method: "POST",
    url: `${DESK}/${id}/presence`,
    headers,
    payload: payload as object,
  });

async function world() {
  const a = await organization();
  const t = await team(a.id);
  const agent = await operator(app, a, ["helpdesk:work"], [t]);
  const c = await conversation(a.id, { departmentId: t.id });
  return { a, t, agent, c };
}

describe("POST /admin/helpdesk/conversations/{id}/presence — viewing, typing or left", () => {
  it("S1 204 · round-trip — viewing is held, typing replaces it, left removes it", async () => {
    const { a, t, agent, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    expect((await post(c.id, agent.headers, { state: "viewing" })).statusCode).toBe(204);
    expect((await post(c.id, colleague.headers, { state: "typing" })).statusCode).toBe(204);
    const seen = await attendingOf(c.id);
    expect(seen.map((x) => [x.userId, x.state]).sort()).toEqual(
      [
        [agent.id, "viewing"],
        [colleague.id, "typing"],
      ].sort(),
    );
    expect((await post(c.id, agent.headers, { state: "left" })).statusCode).toBe(204);
    expect((await attendingOf(c.id)).map((x) => x.userId)).toEqual([colleague.id]);
  });

  it("S2 204 · round-trip — presence expires after 30 s, and nothing reaches the database", async () => {
    const { agent, c } = await world();
    const before = await prisma.helpdeskReadState.count();
    await post(c.id, agent.headers, { state: "viewing" });
    const now = Date.now();
    expect(await attendingOf(c.id, now + (ATTENDING_TTL_SECONDS - 1) * 1000)).toHaveLength(1);
    expect(await attendingOf(c.id, now + (ATTENDING_TTL_SECONDS + 1) * 1000)).toEqual([]);
    expect(await prisma.helpdeskReadState.count()).toBe(before);
  });

  it("S3 429 · ratelimit — a second viewing within 2 s is refused; left is not", async () => {
    const { agent, c } = await world();
    await post(c.id, agent.headers, { state: "viewing" });
    const refused = await post(c.id, agent.headers, { state: "typing" });
    expectError(refused, 429, "RATE_LIMITED");
    expect(refused.json().error.messageKey ?? refused.json().error.key).toBeDefined();
    expect(refused.headers["retry-after"]).toBeDefined();
    expect((await post(c.id, agent.headers, { state: "left" })).statusCode).toBe(204);
  });

  it("S4 400 · validation — an unknown state", async () => {
    const { agent, c } = await world();
    expectValidationError(await post(c.id, agent.headers, { state: "away" }), "state");
  });

  it("S5 404 · notfound — another team's, another organisation's, missing: one 404, nothing held", async () => {
    const { a, agent } = await world();
    const other = await conversation(a.id, { departmentId: (await team(a.id)).id });
    const elsewhere = await conversation((await organization()).id);
    for (const id of [other.id, elsewhere.id, "cm_missing"]) {
      expectError(await post(id, agent.headers, { state: "viewing" }), 404, "NOT_FOUND");
    }
    expect(await attendingOf(other.id)).toEqual([]);
    expect(await attendingOf(elsewhere.id)).toEqual([]);
  });

  it("S6 404 · ownership — `@own` holds only what is assigned", async () => {
    const a = await organization();
    const t = await team(a.id);
    const own = await operator(app, a, ["helpdesk:work@own"], [t]);
    const queued = await conversation(a.id, { departmentId: t.id });
    const assigned = await conversation(a.id, { assigneeId: own.id });
    expectError(await post(queued.id, own.headers, { state: "viewing" }), 404, "NOT_FOUND");
    expect((await post(assigned.id, own.headers, { state: "viewing" })).statusCode).toBe(204);
  });

  it("S7 401 · unauth — no session", async () => {
    expectError(
      await app.inject({ method: "POST", url: `${DESK}/x/presence` }),
      401,
      "UNAUTHORIZED",
    );
  });

  it("🔒 S9 204 · round-trip — each post says the whole set live: the desk by id and state, the requester by name only (#183 D7)", async () => {
    await setFeature("realtime", true);
    await setFeature("helpdesk_tickets", true);
    resetRealtimeLossesForTests();
    const { a, t, agent, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t]);
    const desk = realtimeApi.topic(HELPDESK_DESK_LIVE_STREAM, c.id);
    const thread = realtimeApi.topic(HELPDESK_THREAD_LIVE_STREAM, c.id);
    const live = await listenLive([desk, thread]);
    try {
      await post(c.id, agent.headers, { state: "viewing" });
      await live.next();
      await live.next();
      await post(c.id, colleague.headers, { state: "typing" });
      expect(await live.next()).toEqual({
        topic: desk,
        name: "viewers",
        data: { viewing: [agent.id], typing: [colleague.id] },
      });
      const told = await live.next();
      expect(told.topic).toBe(thread);
      // Display names only (null where an operator has none): no id, no state.
      const { agents } = told.data as { agents: object[] };
      expect(Object.keys(told.data as object), "the requester was told more than names").toEqual([
        "agents",
      ]);
      expect(
        agents.map((x) => Object.keys(x)),
        "the requester was told an id or a state",
      ).toEqual([["name"], ["name"]]);
    } finally {
      await live.close();
    }
  });

  it("S8 403 · forbidden — neither work nor oversee", async () => {
    const a = await organization();
    const op = await operator(app, a, ["helpdesk:reports"]);
    const c = await conversation(a.id, { assigneeId: op.id });
    expectError(await post(c.id, op.headers, { state: "viewing" }), 403, "FORBIDDEN");
  });
});
