import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asUser } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { closeSockets, openWs } = await import("../helpers/realtime.js");
const { isSentinel, listenLive } = await import("../helpers/live-channel.js");
const { DESK, DESK_MODULES, conversation, operator, organization, rootOperator, team } =
  await import("../helpers/helpdesk-desk.js");
const { realtimeApi } = await import("../../src/modules/kernel/public/realtime.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { appendMessage } = await import("../../src/modules/helpdesk/public/index.js");
const { HELPDESK_DESK_STREAM, HELPDESK_THREAD_STREAM } =
  await import("../../src/services/helpdesk/realtime/kinds.js");
const { HELPDESK_DESK_LIVE_STREAM, HELPDESK_LIVE_STREAM_KINDS, HELPDESK_THREAD_LIVE_STREAM } =
  await import("../../src/services/helpdesk/realtime/live-kinds.js");
const { publishTyping } = await import("../../src/services/helpdesk/realtime/live.js");
const { resetAudienceCachesForTests } =
  await import("../../src/services/helpdesk/realtime/audiences.js");
const { deskTopic } = await import("../../src/services/helpdesk/realtime/events.js");
const { ATTENDING_TTL_SECONDS, setPresence } =
  await import("../../src/services/helpdesk/core/presence.service.js");
const { realtimeLosses, resetRealtimeLossesForTests } =
  await import("../../src/services/realtime/api.js");

/**
 * The helpdesk's live kinds (#183 D7, D-011 K4): typing and viewers, on a
 * listening app with a real Redis and a real database.
 *
 * Asserted: what a socket is let into and told, what reached the live
 * channels (read raw from Redis), and what was kept (nothing). Every "never
 * told" is closed by a sentinel said on the same channel afterwards: the next
 * frame must be the sentinel, so the assertion waits on no timeout.
 */

let app: FastifyInstance;
let redis: Redis;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
  redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
});
afterAll(async () => {
  redis?.disconnect();
  await closeSockets();
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  await setFeature("realtime", true);
  await setFeature("helpdesk_tickets", true);
  resetAudienceCachesForTests();
  resetRealtimeLossesForTests();
});
afterEach(async () => {
  await closeSockets();
});

const deskLive = (id: string) => realtimeApi.topic(HELPDESK_DESK_LIVE_STREAM, id);
const threadLive = (id: string) => realtimeApi.topic(HELPDESK_THREAD_LIVE_STREAM, id);

/** A socket for this cookie, past the empty `rt.subscribed` a connection opens with. */
async function connect(cookie: string) {
  const ws = await openWs(app, { headers: { cookie } });
  expect(await ws.next()).toMatchObject({ type: "rt.subscribed", topics: [] });
  return ws;
}

/** A socket subscribed to `topics`, with the ones it was let into. */
async function subscribed(cookie: string, topics: readonly string[]) {
  const ws = await connect(cookie);
  ws.send({ op: "subscribe", topics });
  const answer = await ws.nextOf("rt.subscribed");
  return { ws, admitted: (answer.topics as { topic: string }[]).map((t) => t.topic) };
}

async function admittedTo(cookie: string, topics: readonly string[]) {
  const { ws, admitted } = await subscribed(cookie, topics);
  await ws.close();
  return admitted;
}

/** Say a sentinel on `topic`'s live channel; the hub hands it on like any live event. */
async function sentinel(topic: string) {
  const probe = await listenLive([topic]);
  await probe.sentinel(topic);
  await probe.close();
}

const post = (path: string, headers: Record<string, string>, payload: object) =>
  app.inject({ method: "POST", url: `${DESK}/${path}`, headers, payload });

/** Organisation A with two teams, a requester's conversation in team 1, and its people. */
async function world() {
  const a = await organization();
  const b = await organization();
  const [t1, t2] = [await team(a.id), await team(a.id)];
  const agent1 = await operator(app, a, ["helpdesk:work"], [t1]);
  const agent2 = await operator(app, a, ["helpdesk:work"], [t2]);
  const requester = await asUser(app);
  const c = await conversation(a.id, { departmentId: t1.id, requesterUserId: requester.id });
  return { a, b, t1, t2, agent1, agent2, requester, c };
}

/** Every property name a schema declares, at any depth. */
function propertyNames(schema: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) propertyNames(item, into);
  } else if (schema !== null && typeof schema === "object") {
    const node = schema as Record<string, unknown>;
    if (node.properties && typeof node.properties === "object") {
      for (const name of Object.keys(node.properties)) into.add(name);
    }
    for (const value of Object.values(node)) propertyNames(value, into);
  }
  return into;
}

describe("the live kinds (#183 D7, D-011 K4)", () => {
  it("two live kinds, drop_oldest, each with its logged twin's own audience and feature", () => {
    expect(HELPDESK_LIVE_STREAM_KINDS.map((k) => k.key)).toEqual([
      "helpdesk.threadLive",
      "helpdesk.deskLive",
    ]);
    for (const [live, twin] of [
      [HELPDESK_THREAD_LIVE_STREAM, HELPDESK_THREAD_STREAM],
      [HELPDESK_DESK_LIVE_STREAM, HELPDESK_DESK_STREAM],
    ] as const) {
      expect(live).toMatchObject({ delivery: "live", slowConsumer: "drop_oldest" });
      expect(live.audience, `${live.key} has an audience of its own`).toBe(twin.audience);
      expect(live.feature).toBe(twin.feature);
      expect(Object.keys(live.events).sort()).toEqual(["typing", "viewers"]);
    }
  });

  it("🔒 threadLive's schemas carry a display name and nothing that tells an operator or a note apart", () => {
    const found = [...propertyNames(HELPDESK_THREAD_LIVE_STREAM.events)].sort();
    expect(found, "threadLive declares a field beyond side, active and names").toEqual([
      "active",
      "agents",
      "name",
      "side",
    ]);
  });
});

describe("who may read a live topic, over a real socket", () => {
  it("🔒 deskLive — the team's agent; not another team's, not another organisation's, not @own on an unassigned one, not the requester", async () => {
    const { a, b, t1, agent1, agent2, requester, c } = await world();
    const elsewhere = await operator(app, b, ["helpdesk:work", "helpdesk:oversee"]);
    const ownOnly = await operator(app, a, ["helpdesk:work@own"], [t1]);
    const topic = deskLive(c.id);
    expect(await admittedTo(agent1.cookie, [topic])).toEqual([topic]);
    expect(await admittedTo(agent2.cookie, [topic]), "another team's agent read deskLive").toEqual(
      [],
    );
    expect(
      await admittedTo(elsewhere.cookie, [topic]),
      "another organisation's overseer read deskLive",
    ).toEqual([]);
    expect(await admittedTo(ownOnly.cookie, [topic]), "@own read an unassigned deskLive").toEqual(
      [],
    );
    expect(await admittedTo(requester.cookie, [topic]), "the requester read deskLive").toEqual([]);
    // An overseer of every organisation with no membership here: the twin's §8.6 answer.
    const root = await asAdmin(app, ["helpdesk:oversee@all_orgs", "helpdesk:work"]);
    expect(await admittedTo(root.cookie, [topic])).toEqual([]);
  });

  it("🔒 threadLive — its own signed-in requester; not another requester, not an operator", async () => {
    const { a, agent1, requester, c } = await world();
    const other = await asUser(app);
    const overseer = await operator(app, a, ["helpdesk:work", "helpdesk:oversee"]);
    const topic = threadLive(c.id);
    expect(await admittedTo(requester.cookie, [topic])).toEqual([topic]);
    expect(await admittedTo(other.cookie, [topic]), "another requester read threadLive").toEqual(
      [],
    );
    expect(await admittedTo(agent1.cookie, [topic])).toEqual([]);
    expect(await admittedTo(overseer.cookie, [topic])).toEqual([]);
  });
});

describe("what each side is told", () => {
  it("🔒 the requester is told a reply's typing and who is looking, by name only; never a note's typing, never the desk's viewers", async () => {
    const { a, t1, agent1, requester, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t1]);
    await prisma.helpdeskAgentProfile.create({
      data: { organizationId: a.id, userId: colleague.id, displayName: "Sara from support" },
    });
    const desk = await subscribed(agent1.cookie, [deskLive(c.id)]);
    const thread = await subscribed(requester.cookie, [threadLive(c.id), deskLive(c.id)]);
    expect(thread.admitted, "the requester was let into deskLive").toEqual([threadLive(c.id)]);

    // A note's typing: the desk, with its target; the thread, nothing.
    expect(
      (await post(`${c.id}/typing`, agent1.headers, { active: true, target: "note" })).statusCode,
    ).toBe(204);
    expect(await desk.ws.nextOf("event")).toMatchObject({
      topic: deskLive(c.id),
      name: "typing",
      offset: 0,
      data: { side: "agent", userId: agent1.id, active: true, target: "note" },
    });
    await sentinel(threadLive(c.id));
    const first = await thread.ws.nextOf("event");
    expect(first.name, `the requester was told a note's typing: ${JSON.stringify(first)}`).toBe(
      "__sentinel__",
    );

    // Who is looking: the desk by id and state, the requester by name only.
    expect(
      (await post(`${c.id}/presence`, colleague.headers, { state: "viewing" })).statusCode,
    ).toBe(204);
    expect((await desk.ws.nextOf("event")).data).toEqual({ viewing: [colleague.id], typing: [] });
    const looking = await thread.ws.nextOf("event");
    expect(looking).toMatchObject({ topic: threadLive(c.id), name: "viewers" });
    expect(looking.data, "the requester was told an id or a state").toEqual({
      agents: [{ name: "Sara from support" }],
    });

    // A reply's typing: the requester too, by the same name.
    expect(
      (await post(`${c.id}/typing`, colleague.headers, { active: true, target: "reply" }))
        .statusCode,
    ).toBe(204);
    expect((await desk.ws.nextOf("event")).data).toMatchObject({
      userId: colleague.id,
      target: "reply",
    });
    expect((await thread.ws.nextOf("event")).data).toEqual({
      side: "agent",
      active: true,
      name: "Sara from support",
    });
    await sentinel(threadLive(c.id));
    expect((await thread.ws.nextOf("event")).name).toBe("__sentinel__");
    expect(
      thread.ws.frames.filter((f) => f.type === "event" && f.topic === deskLive(c.id)),
      "the requester was told something on deskLive",
    ).toEqual([]);
  });

  it("🔒 a requester's typing reaches the desk live, with no id, and is kept nowhere", async () => {
    const { agent1, requester, c } = await world();
    const messagesBefore = await prisma.helpdeskMessage.count();
    const desk = await subscribed(agent1.cookie, [deskLive(c.id)]);
    expect(desk.admitted).toEqual([deskLive(c.id)]);

    await publishTyping(c, { side: "requester", senderId: requester.id }, { active: true });
    const typing = await desk.ws.nextOf("event");
    expect(typing, "typing was written to a log: it came with an offset").toMatchObject({
      topic: deskLive(c.id),
      name: "typing",
      offset: 0,
    });
    expect(typing.data, "the desk was told who the requester is").toEqual({
      side: "requester",
      userId: null,
      active: true,
      target: "reply",
    });
    await setPresence(c, agent1.id, "viewing");

    // 🔒 Kept nowhere: no row, a live topic has no log to read, and Redis holds no key of it.
    expect(await prisma.helpdeskMessage.count()).toBe(messagesBefore);
    await expect(realtimeApi.read(deskLive(c.id))).rejects.toMatchObject({
      messageKey: "realtime.live_kind_not_readable",
    });
    const liveKeys = await redis.keys(`*Live:${c.id}*`);
    expect(liveKeys, "a live topic left a key in Redis").toEqual([]);
  });

  it("🔒 a reconnect with a cursor replays none of the typing and viewers said while away", async () => {
    const { agent1, requester, c } = await world();
    const topics = [deskTopic(c.id), deskLive(c.id)];
    const first = await subscribed(agent1.cookie, topics);
    expect(first.admitted).toEqual(topics);

    // Typing seen live, then a logged message for a cursor; then away.
    await publishTyping(c, { side: "requester", senderId: requester.id }, { active: true });
    await appendMessage({
      conversationId: c.id,
      kind: "TEXT",
      visibility: "PUBLIC",
      author: { type: "REQUESTER", userId: requester.id },
      body: "one",
      channel: "portal",
      clientMessageId: crypto.randomUUID(),
    });
    let seen = await first.ws.nextOf("event");
    while (seen.topic !== deskTopic(c.id)) seen = await first.ws.nextOf("event");
    await first.ws.close();

    // Said while away: a stop, and viewers.
    await publishTyping(c, { side: "requester", senderId: requester.id }, { active: false });
    await setPresence(c, agent1.id, "viewing");

    const back = await connect(agent1.cookie);
    back.send({ op: "subscribe", topics, cursor: seen.cursor });
    await back.nextOf("rt.subscribed");
    await sentinel(deskLive(c.id));
    const replayed = await back.nextOf("event");
    expect(replayed.name, `a reconnect replayed a live event: ${JSON.stringify(replayed)}`).toBe(
      "__sentinel__",
    );
  });

  it("a viewer lapses after its TTL with no heartbeat: the next set leaves them out, and the key expires", async () => {
    const { a, t1, agent1, c } = await world();
    const colleague = await operator(app, a, ["helpdesk:work"], [t1]);
    const listener = await listenLive([deskLive(c.id)]);
    const now = Date.now();
    await setPresence(c, agent1.id, "viewing", now);
    expect((await listener.next()).data).toEqual({ viewing: [agent1.id], typing: [] });
    const ttl = await redis.ttl(`hd:attending:${c.id}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(ATTENDING_TTL_SECONDS);

    // A colleague's heartbeat past agent1's TTL: agent1 posted nothing since.
    await setPresence(c, colleague.id, "typing", now + (ATTENDING_TTL_SECONDS + 1) * 1000);
    expect((await listener.next()).data, "a viewer outlived their TTL").toEqual({
      viewing: [],
      typing: [colleague.id],
    });
    await listener.close();
  });

  it("the realtime layer off: typing and presence answer 204, nothing is said, the no-op is counted; helpdesk_tickets off silences only the requester's", async () => {
    const { agent1, requester, c } = await world();
    const listener = await listenLive([deskLive(c.id), threadLive(c.id)]);
    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    expect(
      (await post(`${c.id}/typing`, agent1.headers, { active: true, target: "reply" })).statusCode,
      "typing with realtime off failed the request",
    ).toBe(204);
    expect(
      (await post(`${c.id}/presence`, agent1.headers, { state: "viewing" })).statusCode,
      "presence with realtime off failed the request",
    ).toBe(204);
    await expect(
      publishTyping(c, { side: "requester", senderId: requester.id }, { active: true }),
    ).resolves.toBeUndefined();
    // typing: desk + thread; viewers: desk + thread; the requester's: desk.
    expect(realtimeLosses().featureOff, "the no-ops were not counted").toBe(5);
    for (const topic of [deskLive(c.id), threadLive(c.id)]) {
      await listener.sentinel(topic);
      expect(isSentinel(await listener.next()), `said on ${topic} with realtime off`).toBe(true);
    }

    await setFeature("realtime", true);
    await setFeature("helpdesk_tickets", false);
    resetRealtimeLossesForTests();
    expect(
      (await post(`${c.id}/typing`, agent1.headers, { active: false, target: "reply" })).statusCode,
    ).toBe(204);
    expect((await listener.next()).topic).toBe(deskLive(c.id));
    await listener.sentinel(threadLive(c.id));
    expect(isSentinel(await listener.next()), "threadLive spoke with helpdesk_tickets off").toBe(
      true,
    );
    await listener.close();
  });
});

describe("in the instance's own organisation (`org_root`)", () => {
  it("🔒 an operator of the root organisation's team reads its deskLive and is told a colleague's typing; a root operator of another team is refused", async () => {
    // Every account is enrolled at the root by a trigger, and an id with `_`
    // there (`org_root`) must parse like any other conversation's topic.
    const [t, other] = [await team(ROOT_ORGANIZATION_ID), await team(ROOT_ORGANIZATION_ID)];
    const agent = await rootOperator(app, ["helpdesk:work"]);
    const colleague = await rootOperator(app, ["helpdesk:work"]);
    const outsider = await rootOperator(app, ["helpdesk:work"]);
    for (const who of [agent, colleague]) {
      await prisma.departmentMember.create({ data: { departmentId: t.id, userId: who.id } });
    }
    await prisma.departmentMember.create({ data: { departmentId: other.id, userId: outsider.id } });
    const c = await conversation(ROOT_ORGANIZATION_ID, { departmentId: t.id });
    expect(
      await admittedTo(outsider.cookie, [deskLive(c.id)]),
      "another team's operator read org_root's deskLive",
    ).toEqual([]);

    const { ws, admitted } = await subscribed(agent.cookie, [deskLive(c.id)]);
    expect(admitted, "an operator of org_root was refused its deskLive").toEqual([deskLive(c.id)]);
    expect(
      (await post(`${c.id}/typing`, colleague.headers, { active: true, target: "note" }))
        .statusCode,
    ).toBe(204);
    expect((await ws.nextOf("event")).data).toEqual({
      side: "agent",
      userId: colleague.id,
      active: true,
      target: "note",
    });
  });
});
