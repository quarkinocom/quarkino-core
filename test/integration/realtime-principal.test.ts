import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

// A handler that enqueues is given a double. Redis is real: tickets, seats and
// the hub are the layer's, and a double of them would test the double.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { closeSockets, closeStreams, handshakeWs, openSse, openWs } =
  await import("../helpers/realtime.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { defineStreamKind, definePrincipalType, issuePrincipalTicket, realtimeApi } =
  await import("../../src/modules/kernel/public/realtime.js");
const { resetRealtimeLossesForTests } = await import("../../src/services/realtime/api.js");

/**
 * Somebody who connects and is not a user (#181 B3, D-011 K3): the helpdesk
 * widget's visitor, played here by a probe module that declares a principal
 * type and one kind per audience.
 *
 * Every case is a real handshake or a real stream against a listening app,
 * with the tickets, the seats and the hub in Redis. What is asserted is what a
 * visitor's page is told, and what it is not let into.
 */

const DATA = (properties: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties,
});
const NOTE = DATA({ text: { type: "string", maxLength: 200 } });

/** Which visitor's conversation each thread is: what the module's `authorize` asks. */
const THREADS = new Map<string, string>();
/** The visitors that still stand. */
const STANDING = new Set<string>();
const VISITOR = "probe_vis.visitor";

const visitorType = definePrincipalType({
  type: VISITOR,
  description: "A visitor of the probe's widget.",
  stillStands: (id) => Promise.resolve(STANDING.has(id)),
  maxConnections: 2,
});

const threadKind = defineStreamKind({
  key: "probe_vis.thread",
  since: "1.0.0",
  description: "A visitor's conversation.",
  audience: {
    type: "authorize",
    authorize: (subject, id) =>
      Promise.resolve(
        subject.principal?.type === VISITOR && THREADS.get(id) === subject.principal.id,
      ),
  },
  events: { note: NOTE },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});
/** The same conversation's typing (#181 B4): live, behind the same door. */
const threadLiveKind = defineStreamKind({
  key: "probe_vis.threadLive",
  since: "1.0.0",
  description: "Who is typing in a visitor's conversation.",
  audience: threadKind.audience,
  events: { typing: DATA({ on: { type: "boolean" } }) },
  delivery: "live",
});
const mineKind = defineStreamKind({
  key: "probe_vis.mine",
  since: "1.0.0",
  description: "A person's own stream.",
  audience: { type: "owner" },
  events: { note: NOTE },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});
const opsKind = defineStreamKind({
  key: "probe_vis.ops",
  since: "1.0.0",
  description: "What operators read.",
  audience: { type: "capability", capability: "users:manage" },
  events: { note: NOTE },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "disconnect",
});
const boardKind = defineStreamKind({
  key: "probe_vis.board",
  since: "1.0.0",
  description: "What anybody reads.",
  audience: { type: "public" },
  events: { note: NOTE },
  terminal: [],
  retention: { maxEvents: 100, ttlSeconds: 120 },
  slowConsumer: "drop_oldest",
});

const probeVisitorModule = defineModule({
  id: "probe_vis",
  label: "Probe visitors",
  description: "Declares a principal type and a kind per audience, for the principal's tests.",
  dependsOn: [],
  contributes: {
    streamKinds: [threadKind, threadLiveKind, mineKind, opsKind, boardKind],
    realtimePrincipals: [visitorType],
  },
});
const MODULES = [probeVisitorModule];
const COMPOSITION = composeUnits(selectModules(MODULES).units);
const inProbe = <T>(work: () => T): T => runInComposition(COMPOSITION, work);

/** The widget's page: not on the instance's list of origins. */
const WIDGET = "https://shop.example";

let run = 0;
const freshId = () => `v${process.pid}x${Date.now().toString(36)}x${(run += 1)}`;

/** A visitor who stands, and one conversation of theirs. */
function visitor() {
  const id = freshId();
  STANDING.add(id);
  const thread = freshId();
  THREADS.set(thread, id);
  return { principal: { type: VISITOR, id }, thread: realtimeApi.topic(threadKind, thread) };
}
const ticketFor = (
  principal: { type: string; id: string },
  topics: string[],
  origin: string | null = WIDGET,
) => inProbe(() => issuePrincipalTicket(principal, topics, { origin })).then((t) => t.ticket);
const publish = (topic: string, text: string) =>
  inProbe(() => realtimeApi.publish(topic, { name: "note", data: { text } }, { strict: true }));
const errorKey = (body: string) => (JSON.parse(body) as { error: { key: string } }).error.key;
const setSetting = (key: string, value: number) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "realtime", label: key, type: "NUMBER", value },
  });

describe("a realtime principal (#181 B3)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: MODULES });
    await app.ready();
  });
  afterAll(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    THREADS.clear();
    STANDING.clear();
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
  });

  it("P1 — connects over a WebSocket from the page it was issued to, and reads its conversation", async () => {
    const { principal, thread } = visitor();
    const socket = await openWs(app, {
      ticket: await ticketFor(principal, [thread]),
      origin: WIDGET,
    });
    expect(await socket.next()).toEqual({ type: "rt.subscribed", topics: [] });
    socket.send({ op: "subscribe", topics: [thread] });
    expect(await socket.next()).toMatchObject({
      type: "rt.subscribed",
      topics: [{ topic: thread, closed: false }],
    });
    await publish(thread, "hello");
    expect(await socket.next()).toMatchObject({
      type: "event",
      topic: thread,
      name: "note",
      offset: 1,
      data: { text: "hello" },
    });
  });

  it("🔒 P2 — the ticket fixes the topics: one it does not name is denied, as is another visitor's", async () => {
    const mine = visitor();
    const theirs = visitor();
    const socket = await openWs(app, {
      // Another visitor's conversation is named: the ticket does not make it theirs.
      ticket: await ticketFor(mine.principal, [mine.thread, theirs.thread]),
      origin: WIDGET,
    });
    await socket.next();
    const unnamed = realtimeApi.topic(boardKind, "lobby");
    socket.send({ op: "subscribe", topics: [mine.thread, theirs.thread, unnamed] });
    expect(await socket.nextOf("rt.subscribed")).toMatchObject({
      topics: [{ topic: mine.thread }],
    });
    const denied = [await socket.nextOf("rt.denied"), await socket.nextOf("rt.denied")];
    expect(denied.map((frame) => frame.topic).sort()).toEqual([theirs.thread, unnamed].sort());
  });

  it("🔒 P3 — owner and capability audiences refuse a principal; a public kind admits it", async () => {
    const { principal } = visitor();
    // The owner topic carries the principal's own id: still nobody's to read.
    const own = realtimeApi.topic(mineKind, principal.id);
    const ops = realtimeApi.topic(opsKind, "all");
    const board = realtimeApi.topic(boardKind, "lobby");
    const socket = await openWs(app, {
      ticket: await ticketFor(principal, [own, ops, board]),
      origin: WIDGET,
    });
    await socket.next();
    socket.send({ op: "subscribe", topics: [own, ops, board] });
    expect(await socket.nextOf("rt.subscribed")).toMatchObject({ topics: [{ topic: board }] });
    const denied = [await socket.nextOf("rt.denied"), await socket.nextOf("rt.denied")];
    expect(denied.map((frame) => frame.topic).sort()).toEqual([own, ops].sort());
  });

  it("🔒 P4 — a ticket is spent once: presented again it is refused, as an unknown one is", async () => {
    const { principal, thread } = visitor();
    const ticket = await ticketFor(principal, [thread]);
    expect((await handshakeWs(app, { ticket, origin: WIDGET })).status).toBe(101);
    const again = await handshakeWs(app, { ticket, origin: WIDGET });
    expect(again.status).toBe(401);
    expect(errorKey((again as { body: string }).body)).toBe("realtime.ticket_invalid");
    const unknown = await handshakeWs(app, { ticket: "not-a-ticket", origin: WIDGET });
    expect(errorKey((unknown as { body: string }).body)).toBe("realtime.ticket_invalid");
  });

  it("🔒 P5 — the Origin must be the one the ticket was issued to, on the list or not", async () => {
    const { principal, thread } = visitor();
    const ours = new URL(app.config.PUBLIC_APP_URL).origin;
    const refused = async (origin: string | undefined, issuedTo: string | null = WIDGET) => {
      const answer = await handshakeWs(app, {
        ticket: await ticketFor(principal, [thread], issuedTo),
        ...(origin !== undefined ? { origin } : {}),
      });
      expect(answer.status, `from ${origin} with a ticket for ${issuedTo}`).toBe(403);
      expect(errorKey((answer as { body: string }).body)).toBe("auth.origin_not_allowed");
    };
    await refused("https://elsewhere.example");
    // A page of the instance's own is not the widget's page either.
    await refused(ours);
    // Nor is a client that names no page.
    await refused(undefined);
    // A ticket for a client with no page is good only without one.
    await refused(WIDGET, null);
    // The controls.
    const matched = await handshakeWs(app, {
      ticket: await ticketFor(principal, [thread], null),
    });
    expect(matched.status).toBe(101);
  });

  it("🔒 P6 — a person's ticket from a page not on the list is still refused, and a session riding along is not who connects", async () => {
    const user = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: "/realtime/tickets",
      headers: { cookie: user.cookie },
      payload: {},
    });
    const answer = await handshakeWs(app, {
      ticket: (res.json() as { ticket: string }).ticket,
      origin: WIDGET,
    });
    expect(answer.status).toBe(403);

    // A principal's ticket with somebody's cookie beside it: the connection is
    // the principal's, and an owner topic of that person is not opened by it.
    const { principal, thread } = visitor();
    const own = realtimeApi.topic(mineKind, user.id);
    const socket = await openWs(app, {
      ticket: await ticketFor(principal, [thread, own]),
      origin: WIDGET,
      headers: { cookie: user.cookie },
    });
    await socket.next();
    socket.send({ op: "subscribe", topics: [own] });
    expect(await socket.nextOf("rt.denied")).toEqual({ type: "rt.denied", topic: own });
  });

  it("🔒 P7 — a principal that no longer stands is refused at spend, and ends an open connection at the next recheck", async () => {
    await setSetting("realtime_recheck_seconds", 1);
    const { principal, thread } = visitor();
    const later = await ticketFor(principal, [thread]);
    const socket = await openWs(app, {
      ticket: await ticketFor(principal, [thread]),
      origin: WIDGET,
    });
    await socket.next();
    socket.send({ op: "subscribe", topics: [thread] });
    await socket.nextOf("rt.subscribed");

    STANDING.delete(principal.id);
    expect(await socket.nextOf("rt.reauth", 5_000)).toMatchObject({ type: "rt.reauth" });
    await socket.closed(3_000);
    const refused = await handshakeWs(app, { ticket: later, origin: WIDGET });
    expect(refused.status).toBe(401);
    expect(errorKey((refused as { body: string }).body)).toBe("realtime.ticket_invalid");
  });

  it("🔒 P8 — a principal holds its type's ceiling of connections, counted apart from any person", async () => {
    const { principal, thread } = visitor();
    const open = async () =>
      handshakeWs(app, { ticket: await ticketFor(principal, [thread]), origin: WIDGET });
    expect((await open()).status).toBe(101);
    expect((await open()).status).toBe(101);
    const third = await open();
    expect(third.status).toBe(429);
    const body = JSON.parse((third as { body: string }).body) as {
      error: { key: string; params?: { max?: number } };
    };
    expect(body.error.key).toBe("realtime.too_many_connections");
    // Another visitor is counted for themselves.
    const other = visitor();
    expect(
      (
        await handshakeWs(app, {
          ticket: await ticketFor(other.principal, [other.thread]),
          origin: WIDGET,
        })
      ).status,
    ).toBe(101);
  });

  it("🔒 P13 — a cookie riding along with a principal's ticket is not charged for the connection", async () => {
    await setSetting("realtime_max_connections_per_user", 1);
    const user = await asUser(app);
    const held = await openWs(app, { headers: { cookie: user.cookie } });
    await held.next();
    // The person is at their ceiling; the visitor on the same browser is not.
    const { principal, thread } = visitor();
    const answer = await handshakeWs(app, {
      ticket: await ticketFor(principal, [thread]),
      origin: WIDGET,
      headers: { cookie: user.cookie },
    });
    expect(answer.status).toBe(101);
  });

  it("P9 — the event stream admits the ticket from its page, answers CORS for exactly that page, and refuses another", async () => {
    const { principal, thread } = visitor();
    const ticket = await ticketFor(principal, [thread]);
    const stream = await openSse(app, {
      path: `/realtime/sse?ticket=${encodeURIComponent(ticket)}`,
      topics: [thread],
      headers: { origin: WIDGET },
    });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("access-control-allow-origin")).toBe(WIDGET);
    expect(stream.headers.get("access-control-allow-credentials")).toBeNull();
    expect(stream.headers.get("vary")).toContain("Origin");
    expect((await stream.nextEvent()).event).toBe("rt.subscribed");
    await publish(thread, "over a stream");
    const event = await stream.nextEvent();
    expect(event.event).toBe("note");
    expect((event.data as { data: unknown }).data).toEqual({ text: "over a stream" });

    const elsewhere = await openSse(app, {
      path: `/realtime/sse?ticket=${encodeURIComponent(await ticketFor(principal, [thread]))}`,
      topics: [thread],
      headers: { origin: "https://elsewhere.example" },
    });
    expect(elsewhere.status).toBe(403);
    expect(errorKey(await elsewhere.body())).toBe("auth.origin_not_allowed");
  });

  it("P10 — a reconnect with a new ticket and the cursor resumes where the last connection was", async () => {
    const { principal, thread } = visitor();
    const first = await openWs(app, {
      ticket: await ticketFor(principal, [thread]),
      origin: WIDGET,
    });
    await first.next();
    first.send({ op: "subscribe", topics: [thread] });
    await first.nextOf("rt.subscribed");
    await publish(thread, "one");
    const seen = await first.next();
    await first.close();

    await publish(thread, "two");
    const second = await openWs(app, {
      ticket: await ticketFor(principal, [thread]),
      origin: WIDGET,
    });
    await second.next();
    second.send({ op: "subscribe", topics: [thread], cursor: seen.cursor });
    await second.nextOf("rt.subscribed");
    expect(await second.next()).toMatchObject({ offset: 2, data: { text: "two" } });
  });

  it("P11 — a module's mistake is said at the issue: an undeclared type, a bad id, no topic", async () => {
    const { thread } = visitor();
    await expect(ticketFor({ type: "probe_vis.stranger", id: "abc" }, [thread])).rejects.toThrow(
      /declares "probe_vis.stranger"/,
    );
    await expect(ticketFor({ type: VISITOR, id: "has space" }, [thread])).rejects.toThrow(/id/);
    await expect(ticketFor({ type: VISITOR, id: "abc" }, [])).rejects.toThrow(/1 to 16 topics/);
    await expect(ticketFor({ type: VISITOR, id: "abc" }, ["no-kind"])).rejects.toThrow(/<kind>/);
  });

  it("P14 — a visitor reads its conversation's live topic beside the logged one, and is told typing with offset 0", async () => {
    const { principal, thread } = visitor();
    const live = realtimeApi.topic(threadLiveKind, thread.slice(thread.lastIndexOf(":") + 1));
    const socket = await openWs(app, {
      ticket: await ticketFor(principal, [thread, live]),
      origin: WIDGET,
    });
    expect(await socket.next()).toEqual({ type: "rt.subscribed", topics: [] });
    socket.send({ op: "subscribe", topics: [thread, live] });
    expect(await socket.next()).toEqual({
      type: "rt.subscribed",
      topics: [
        { topic: thread, cursor: ":0", closed: false },
        { topic: live, cursor: ":0", closed: false },
      ],
    });
    await inProbe(() =>
      realtimeApi.publish(live, { name: "typing", data: { on: true } }, { strict: true }),
    );
    const frame = await socket.next();
    expect(frame).toMatchObject({ type: "event", topic: live, name: "typing", offset: 0 });
    expect(frame.data).toEqual({ on: true });
    // Another visitor's typing is behind the same door as its messages.
    const other = visitor();
    const theirs = realtimeApi.topic(
      threadLiveKind,
      other.thread.slice(other.thread.lastIndexOf(":") + 1),
    );
    socket.send({ op: "subscribe", topics: [theirs] });
    expect(await socket.nextOf("rt.denied")).toEqual({ type: "rt.denied", topic: theirs });
  });

  it("🔒 P15 — a handshake refused for its Origin spends the ticket, and neither refusal says more than its status", async () => {
    const { principal, thread } = visitor();
    const ticket = await ticketFor(principal, [thread]);
    const foreign = await handshakeWs(app, { ticket, origin: "https://elsewhere.example" });
    expect(foreign.status).toBe(403);
    // Spent by the refusal: from the page it was issued to, it is no ticket any more.
    const retried = await handshakeWs(app, { ticket, origin: WIDGET });
    expect(retried.status).toBe(401);
    expect(errorKey((retried as { body: string }).body)).toBe("realtime.ticket_invalid");

    // A person's ticket from a page not on the list: refused, and spent the same way.
    const user = await asUser(app);
    const res = await app.inject({
      method: "POST",
      url: "/realtime/tickets",
      headers: { cookie: user.cookie },
      payload: {},
    });
    const own = (res.json() as { ticket: string }).ticket;
    expect((await handshakeWs(app, { ticket: own, origin: WIDGET })).status).toBe(403);
    expect((await handshakeWs(app, { ticket: own })).status).toBe(401);

    // The two answers are the error envelope and nothing else: no ticket, no
    // origin, no principal, no topic in either.
    const bodies = [foreign, retried].map(
      (answer) =>
        JSON.parse((answer as { body: string }).body) as { error: Record<string, unknown> },
    );
    expect(Object.keys(bodies[0]!).sort()).toEqual(Object.keys(bodies[1]!).sort());
    expect(Object.keys(bodies[0]!.error).sort()).toEqual(Object.keys(bodies[1]!.error).sort());
    for (const answer of [foreign, retried]) {
      const body = (answer as { body: string }).body;
      for (const secret of [ticket, "elsewhere.example", WIDGET, principal.id, thread]) {
        expect(body).not.toContain(secret);
      }
    }
  });

  it("P12 — a type is keyed for the unit that declares it", () => {
    const stray = defineModule({
      id: "probe_stray",
      label: "Stray",
      description: "Declares another unit's principal type.",
      dependsOn: [],
      contributes: { realtimePrincipals: [visitorType] },
    });
    expect(() => composeUnits(selectModules([stray]).units)).toThrow(
      /keyed for the unit that mints its tickets/,
    );
    expect(() =>
      definePrincipalType({
        type: "probe_vis.visitor",
        description: "x",
        stillStands: () => Promise.resolve(true),
        maxConnections: 0,
      }),
    ).toThrow(/maxConnections/);
  });
});
