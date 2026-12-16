import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// A handler that enqueues is given a double. Redis itself is real: the hub is
// two connections to it, and a double of them would test the double.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { closeSockets, closeStreams, decodeId, handshakeWs, openSse, openWs } =
  await import("../../helpers/realtime.js");
const { realtimeApi, resetRealtimeLossesForTests } =
  await import("../../../src/services/realtime/api.js");
const { encodeConnectionCursor } = await import("../../../src/services/realtime/cursor.js");
const { parseCursor } = await import("../../../src/services/realtime/keys.js");
const { WS_MAX_FRAME_BYTES, setWsPingIntervalForTests } =
  await import("../../../src/services/realtime/ws.js");
const {
  ANSWER_READERS,
  PROBE_MODULES,
  answerKind,
  boardKind,
  freshId,
  inProbe,
  noteKind,
  publish,
} = await import("./_fixtures.js");

/**
 * GET /realtime/ws (M81 T81.5).
 *
 * Every case is a real handshake against a listening app, with the `ws` client
 * the WebSocket plugin brings: `injectWS` skips the HTTP answer a refused
 * handshake is, and a refusal is half of what this route is for.
 *
 * ## What this file is for
 *
 * The transport is thin, and the ways it is wrong are quiet. A socket that
 * frames an event differently from the event stream is two contracts; a
 * `subscribe` that restarts the other topics shows a word twice; a handshake
 * that trusts the cookie and not the page that sent it lends one site's
 * session to another's script and answers 101 as usual. So the cases here hold
 * the socket to the stream beside it (AC1), to what it was reading before a
 * late `subscribe` (AC2), and to who opened it (AC5, AC9).
 */

const setSetting = (key: string, value: number) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "realtime", label: key, type: "NUMBER", value },
  });

const tokenOf = (cookie: string) => cookie.replace(/^access_token=/, "");
const errorKey = (body: string) => (JSON.parse(body) as { error: { key: string } }).error.key;

describe("GET /realtime/ws — subscribe over a WebSocket", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
    await app.ready();
  });
  afterAll(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    setWsPingIntervalForTests(null);
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    ANSWER_READERS.clear();
    app.realtimeHub.hooks = {};
    app.realtimeHub.limits = null;
    setWsPingIntervalForTests(null);
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
  });

  /** An answer's topic the person may read. */
  const answerFor = (userId: string) => {
    const id = freshId();
    ANSWER_READERS.set(id, userId);
    return realtimeApi.topic(answerKind, id);
  };
  const ticketFor = async (cookie: string, topics?: string[]) => {
    const res = await app.inject({
      method: "POST",
      url: "/realtime/tickets",
      headers: { cookie },
      payload: topics ? { topics } : {},
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { ticket: string }).ticket;
  };

  it("W1 (AC1) — a socket receives what an event stream of the same topic receives, with the same offsets and an equal cursor", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    // A connection opens with no topic, and says so.
    expect(await socket.next()).toEqual({ type: "rt.subscribed", topics: [] });
    socket.send({ op: "subscribe", topics: [topic] });
    expect(await socket.next()).toEqual({
      type: "rt.subscribed",
      topics: [{ topic, cursor: ":0", closed: false }],
    });
    const stream = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    expect((await stream.nextEvent()).event).toBe("rt.subscribed");

    for (const piece of ["Hel", "lo ", "there"]) await publish(topic, "delta", { text: piece });
    await publish(topic, "done", {});

    for (const name of ["delta", "delta", "delta", "done"]) {
      const frame = await socket.next();
      const event = await stream.nextEvent();
      expect(event.event).toBe(name);
      const sent = event.data as { topic: string; offset: number; data: unknown };
      // The same event, framed for a socket: nothing added but the envelope.
      expect(frame).toEqual({
        type: "event",
        name,
        topic: sent.topic,
        offset: sent.offset,
        data: sent.data,
        cursor: event.id,
      });
      expect(decodeId(frame.cursor as string)[topic]).toBe(decodeId(event.id!)[topic]);
    }
    expect(socket.frames.filter((frame) => frame.type === "event").map((f) => f.offset)).toEqual([
      1, 2, 3, 4,
    ]);

    // The topic ended. The stream ends with it; the socket is told and stays,
    // because it may ask for another.
    expect(await socket.next()).toEqual({ type: "rt.closed", topic });
    expect((await stream.nextEvent()).event).toBe("rt.closed");
    await stream.ended();
    socket.send({ op: "ping" });
    expect(await socket.next()).toEqual({ type: "rt.pong" });
  });

  it("W2 (AC2) — a second topic subscribed later with a cursor resumes from it, and the first is undisturbed", async () => {
    const user = await asUser(app);
    const first = answerFor(user.id);
    const second = answerFor(user.id);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [first] });
    await socket.nextOf("rt.subscribed");
    await publish(first, "delta", { text: "a1" });
    expect(await socket.next()).toMatchObject({ topic: first, offset: 1, data: { text: "a1" } });

    // Three events on the second, of which the reader already has the first.
    for (const piece of ["b1", "b2", "b3"]) await publish(second, "delta", { text: piece });
    const { cursor } = await inProbe(() => realtimeApi.read(second, { limit: 1 }));
    const held = encodeConnectionCursor(new Map([[second, parseCursor(cursor)!]]));

    socket.send({ op: "subscribe", topics: [second], cursor: held });
    expect(await socket.next()).toEqual({
      type: "rt.subscribed",
      topics: [{ topic: second, cursor, closed: false }],
    });
    const resumed = [await socket.next(), await socket.next()];
    expect(resumed.map((frame) => [frame.topic, frame.offset, frame.data])).toEqual([
      [second, 2, { text: "b2" }],
      [second, 3, { text: "b3" }],
    ]);

    // The first topic: not said again, not restarted, and still live.
    await publish(first, "delta", { text: "a2" });
    const next = await socket.next();
    expect(next).toMatchObject({ type: "event", topic: first, offset: 2, data: { text: "a2" } });
    expect(socket.frames.filter((f) => f.type === "event" && f.topic === first)).toHaveLength(2);
    // One cursor for the connection: where it is in both.
    expect(decodeId(next.cursor as string)).toMatchObject({
      [second]: expect.stringMatching(/:3$/) as unknown,
      [first]: expect.stringMatching(/:2$/) as unknown,
    });

    // Asking again for what is being read changes nothing: no event twice.
    socket.send({ op: "subscribe", topics: [first] });
    expect(await socket.next()).toMatchObject({
      type: "rt.subscribed",
      topics: [{ topic: first, cursor: expect.stringMatching(/:2$/) as unknown }],
    });
    await publish(first, "delta", { text: "a3" });
    expect(await socket.next()).toMatchObject({ topic: first, offset: 3 });
    expect(socket.frames.filter((f) => f.type === "event" && f.topic === first)).toHaveLength(3);
  });

  it("W3 — unsubscribe takes one topic off and leaves the other", async () => {
    const user = await asUser(app);
    const kept = answerFor(user.id);
    const left = answerFor(user.id);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [kept, left] });
    await socket.nextOf("rt.subscribed");
    socket.send({ op: "unsubscribe", topics: [left, "probe_rt.answer:never-read"] });
    expect(await socket.next()).toEqual({ type: "rt.unsubscribed", topics: [left] });

    await publish(left, "delta", { text: "unheard" });
    await publish(kept, "delta", { text: "heard" });
    expect(await socket.next()).toMatchObject({ topic: kept, data: { text: "heard" } });
    expect(socket.frames.some((frame) => frame.topic === left)).toBe(false);
    expect(app.realtimeHub.stats().topics).toBe(1);
  });

  it("🔒 W4 (AC4) — a ticket issued for a list of topics reads no other: a subscription outside it is rt.denied", async () => {
    const user = await asUser(app);
    const listed = answerFor(user.id);
    const own = realtimeApi.topic(noteKind, user.id);
    const ticket = await ticketFor(user.cookie, [listed]);
    const socket = await openWs(app, { ticket });
    await socket.next();
    // Their own notes, which their session reads: not on this ticket.
    socket.send({ op: "subscribe", topics: [listed, own] });
    expect(await socket.next()).toEqual({
      type: "rt.subscribed",
      topics: [{ topic: listed, cursor: ":0", closed: false }],
    });
    expect(await socket.next()).toEqual({ type: "rt.denied", topic: own });
    await inProbe(() => realtimeApi.publish(own, { name: "note", data: { text: "private" } }));
    await publish(listed, "delta", { text: "listed" });
    expect(await socket.next()).toMatchObject({ topic: listed });
    expect(socket.frames.some((frame) => frame.topic === own && frame.type === "event")).toBe(
      false,
    );

    // The control: the same person's session, with no ticket, reads both.
    const whole = await openWs(app, { headers: { cookie: user.cookie } });
    await whole.next();
    whole.send({ op: "subscribe", topics: [own] });
    expect(await whole.next()).toMatchObject({ type: "rt.subscribed", topics: [{ topic: own }] });
  });

  it("🔒 W5 (AC5) — a browser's handshake from an origin that is not allowed is refused before the upgrade", async () => {
    const user = await asUser(app);
    const opened = app.realtimeHub.stats().connections;
    const refused = await handshakeWs(app, {
      headers: { cookie: user.cookie },
      origin: "https://elsewhere.example",
    });
    // An HTTP answer: the socket was never upgraded, so no frame was read or sent.
    expect(refused.status).toBe(403);
    expect(errorKey((refused as { body: string }).body)).toBe("auth.origin_not_allowed");
    expect(app.realtimeHub.stats().connections).toBe(opened);
    // A ticket does not excuse the page that presents it.
    const ticket = await ticketFor(user.cookie);
    expect((await handshakeWs(app, { ticket, origin: "https://elsewhere.example" })).status).toBe(
      403,
    );

    // The controls: the same session from a page of ours, and from no page at all.
    const ours = await handshakeWs(app, {
      headers: { cookie: user.cookie },
      origin: new URL(app.config.PUBLIC_APP_URL).origin,
    });
    expect(ours.status).toBe(101);
    expect((await handshakeWs(app, { headers: { cookie: user.cookie } })).status).toBe(101);
  });

  it("🔒 W6 (AC9) — an access token in the URL is nobody: only a ticket is read from the query", async () => {
    const user = await asUser(app);
    const token = tokenOf(user.cookie);
    // The control: the token is a good one, where a token belongs.
    expect((await handshakeWs(app, { headers: { authorization: `Bearer ${token}` } })).status).toBe(
      101,
    );
    for (const name of ["access_token", "token", "authorization"]) {
      const refused = await handshakeWs(app, { query: { [name]: token } });
      expect(refused.status, name).toBe(401);
    }
    // And a session's token is not a ticket.
    const asTicket = await handshakeWs(app, { ticket: token });
    expect(asTicket.status).toBe(401);
    expect(errorKey((asTicket as { body: string }).body)).toBe("realtime.ticket_invalid");
  });

  it("🔒 W7 — a topic that is refused and one that does not exist are the same answer, and nobody is not upgraded", async () => {
    const user = await asUser(app);
    const stranger = await asUser(app);
    const theirs = answerFor(stranger.id);
    const absent = realtimeApi.topic(answerKind, freshId());
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({
      op: "subscribe",
      topics: [theirs, absent, "no_such.kind:x", realtimeApi.topic(noteKind, stranger.id)],
    });
    expect(await socket.next()).toEqual({ type: "rt.subscribed", topics: [] });
    const denied = [await socket.next(), await socket.next(), await socket.next()];
    expect(denied.map((frame) => frame.type)).toEqual(["rt.denied", "rt.denied", "rt.denied"]);
    expect(Object.keys(denied[0]!).sort()).toEqual(Object.keys(denied[1]!).sort());
    await publish(theirs, "delta", { text: "not yours" });
    socket.send({ op: "ping" });
    // The fourth refusal, then the pong: no event of the stranger's in between.
    expect(await socket.next()).toMatchObject({ type: "rt.denied" });
    expect(await socket.next()).toEqual({ type: "rt.pong" });

    const nobody = await handshakeWs(app);
    expect(nobody.status).toBe(401);
    expect(errorKey((nobody as { body: string }).body)).toBe(
      "auth.missing_or_invalid_access_token",
    );
    // The same to an anonymous caller whose request is also malformed (BUG-AUTH-01).
    const malformed = await app.inject({ method: "GET", url: "/realtime/ws?zzUnknown=1" });
    expectError(malformed, 401);
    expect(malformed.json().error.details).toBeUndefined();
  });

  it("W8 — a frame the layer does not know is answered rt.error and the connection stays open", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [topic] });
    await socket.nextOf("rt.subscribed");

    for (const frame of [
      { op: "publish", topic, data: {} },
      { topics: [topic] },
      "not json",
      "[]",
    ]) {
      socket.send(frame);
      expect(await socket.next()).toEqual({ type: "rt.error", key: "realtime.unknown_op" });
    }
    // An op it knows, with arguments it cannot use: said, and nothing changes.
    socket.send({ op: "subscribe", topics: "all" });
    expect(await socket.next()).toEqual({ type: "rt.error", key: "realtime.invalid_frame" });
    socket.send({ op: "subscribe", topics: [topic], cursor: "!!" });
    expect(await socket.next()).toEqual({ type: "rt.error", key: "realtime.invalid_cursor" });
    const many = Array.from({ length: 16 }, () => realtimeApi.topic(boardKind, freshId()));
    socket.send({ op: "subscribe", topics: many });
    expect(await socket.next()).toEqual({
      type: "rt.error",
      key: "realtime.too_many_topics",
      max: 16,
    });

    // Still open, and still reading what it read.
    await publish(topic, "delta", { text: "still here" });
    expect(await socket.next()).toMatchObject({ type: "event", data: { text: "still here" } });
  });

  it("W9 — a frame over 4 kB closes the connection, and one just under it does not", async () => {
    // The number itself, not only the behaviour at whatever it is: the two
    // sends below are measured from the constant and would follow it anywhere.
    expect(WS_MAX_FRAME_BYTES).toBe(4096);
    const user = await asUser(app);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    const envelope = JSON.stringify({ op: "ping", pad: "" }).length;
    socket.send({ op: "ping", pad: "x".repeat(WS_MAX_FRAME_BYTES - envelope) });
    expect(await socket.next()).toEqual({ type: "rt.pong" });

    socket.send({ op: "ping", pad: "x".repeat(WS_MAX_FRAME_BYTES - envelope + 1) });
    const closed = await socket.closed();
    // 1009: a message too big to process (RFC 6455 §7.4.1).
    expect(closed.code).toBe(1009);
    expect(socket.frames.filter((frame) => frame.type === "rt.pong")).toHaveLength(1);
  });

  it("W10 — a ping is sent on the interval, and a peer that misses two is closed while one that answers stays", async () => {
    const user = await asUser(app);
    setWsPingIntervalForTests(60);
    // From before the deaf peer opens: its clock starts there, not after the
    // second socket is open.
    const before = Date.now();
    const deaf = await openWs(app, { headers: { cookie: user.cookie }, autoPong: false });
    const alive = await openWs(app, { headers: { cookie: user.cookie } });
    const closed = await deaf.closed(2_000);
    // Destroyed, not asked: a peer that is gone answers no close either.
    expect(closed.code).toBe(1006);
    // Two pings went unanswered before it was given up on, not one.
    // Counted by the helper from the handshake: a listener added here missed
    // the first ping wherever opening the second socket took longer than one
    // interval (the runner of pipeline 8755).
    expect(deaf.pings()).toBe(2);
    expect(Date.now() - before).toBeGreaterThanOrEqual(100);
    alive.send({ op: "ping" });
    expect(await alive.nextOf("rt.pong")).toEqual({ type: "rt.pong" });
    expect(app.realtimeHub.stats().connections).toBe(1);
  });

  it("🔒 W11 — a person a module stops letting in is told rt.denied at the next recheck, and keeps the rest", async () => {
    await setSetting("realtime_recheck_seconds", 1);
    const user = await asUser(app);
    const lost = answerFor(user.id);
    const kept = answerFor(user.id);
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    await socket.next();
    socket.send({ op: "subscribe", topics: [lost] });
    await socket.nextOf("rt.subscribed");
    // Subscribed later: the recheck asks about what the connection reads now.
    socket.send({ op: "subscribe", topics: [kept] });
    await socket.nextOf("rt.subscribed");

    ANSWER_READERS.delete(lost.split(":")[1]!);
    expect(await socket.nextOf("rt.denied", 5_000)).toEqual({ type: "rt.denied", topic: lost });
    await publish(lost, "delta", { text: "unheard" });
    await publish(kept, "delta", { text: "heard" });
    expect(await socket.next()).toMatchObject({ topic: kept, data: { text: "heard" } });
  });

  it("W12 — without an upgrade the route says what it is; with the feature off it is not there", async () => {
    const user = await asUser(app);
    const plain = await app.inject({
      method: "GET",
      url: "/realtime/ws",
      headers: { cookie: user.cookie },
    });
    expectError(plain, 400);
    expect(plain.json().error.key).toBe("realtime.websocket_expected");

    await setFeature("realtime", false);
    expect((await handshakeWs(app, { headers: { cookie: user.cookie } })).status).toBe(404);
  });

  it("W13 — app.close() does not wait on an open socket: each is closed, and the hub holds none", async () => {
    const closing = await buildApp({ modules: PROBE_MODULES });
    await closing.ready();
    const user = await asUser(closing);
    const sockets = await Promise.all(
      Array.from({ length: 5 }, () => openWs(closing, { headers: { cookie: user.cookie } })),
    );
    const before = Date.now();
    await closing.close();
    expect(Date.now() - before).toBeLessThan(5_000);
    for (const socket of sockets) await socket.closed();
    expect(closing.realtimeHub.stats().connections).toBe(0);
  });
});
