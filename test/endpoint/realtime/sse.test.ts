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
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { closeStreams, decodeId, openSse } = await import("../../helpers/realtime.js");
const { realtimeApi } = await import("../../../src/services/realtime/api.js");
const { resetRealtimeLossesForTests } = await import("../../../src/services/realtime/api.js");
const {
  ANSWER_READERS,
  PROBE_MODULES,
  answerKind,
  boardKind,
  freshId,
  inProbe,
  noteKind,
  opsKind,
  publish,
} = await import("./_fixtures.js");

/**
 * GET /realtime/sse (M81 T81.3).
 *
 * Every case reads a real response from a listening app: `inject` buffers, so
 * it cannot show that an event arrived before the next was written, and it
 * never returns for a response that stays open. Redis is real for the same
 * reason the log's tests use it.
 *
 * ## What this file is for
 *
 * A stream's failure is silent. A client that misses an event shows a shorter
 * answer; one that is handed an event twice shows a word twice; one that reads
 * another person's topic shows nothing wrong at all. So the cases here are the
 * ones where the wrong implementation still answers 200 and still sends events:
 * the reconnection (S2, S4), the window between the backlog and what is live
 * (S3), the refusal that must not say whether the topic exists (S6), and the
 * reader that stops reading (S9).
 */

const setSetting = (key: string, value: number) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: "realtime", label: key, type: "NUMBER", value },
  });

const text = (message: { data: unknown }) => (message.data as { data: { text: string } }).data.text;
const offsetOf = (message: { data: unknown }) => (message.data as { offset: number }).offset;

describe("GET /realtime/sse — subscribe over Server-Sent Events", () => {
  let app: FastifyInstance;
  let other: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
    other = await buildApp({ modules: PROBE_MODULES });
    await Promise.all([app.ready(), other.ready()]);
  });
  afterAll(async () => {
    await closeStreams();
    await Promise.all([app.close(), other.close()]);
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    resetRealtimeLossesForTests();
    ANSWER_READERS.clear();
    app.realtimeHub.hooks = {};
    app.realtimeHub.limits = null;
  });
  afterEach(async () => {
    await closeStreams();
  });

  /** An answer's topic the person may read. */
  const answerFor = (userId: string) => {
    const id = freshId();
    ANSWER_READERS.set(id, userId);
    return realtimeApi.topic(answerKind, id);
  };

  it("S1 (AC1) — events published through another app arrive in order, each with its topic, offset and id", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    const here = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    const there = await openSse(other, { topics: [topic], headers: { cookie: user.cookie } });
    expect(here.status).toBe(200);
    expect(here.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(here.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(here.headers.get("x-accel-buffering")).toBe("no");

    expect(await here.next()).toMatchObject({ event: "retry", data: 3000 });
    expect(await here.next()).toMatchObject({
      event: "rt.subscribed",
      data: { topics: [{ topic, cursor: ":0", closed: false }] },
    });
    expect((await there.nextEvent()).event).toBe("rt.subscribed");

    for (const piece of ["Hel", "lo ", "there"]) await publish(topic, "delta", { text: piece });

    for (const stream of [here, there]) {
      const events = [await stream.nextEvent(), await stream.nextEvent(), await stream.nextEvent()];
      expect(events.map((event) => event.event)).toEqual(["delta", "delta", "delta"]);
      expect(events.map(text)).toEqual(["Hel", "lo ", "there"]);
      expect(events.map(offsetOf)).toEqual([1, 2, 3]);
      for (const event of events) {
        expect((event.data as { topic: string }).topic).toBe(topic);
        expect(decodeId(event.id!)[topic]).toMatch(new RegExp(`^[0-9a-f]{12}:${offsetOf(event)}$`));
      }
    }
  });

  it("S2 (AC2) — a reader that comes back with its Last-Event-ID has what it missed once, then what is live", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    const first = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    await first.nextEvent();
    await publish(topic, "delta", { text: "one" });
    await publish(topic, "delta", { text: "two" });
    expect(text(await first.nextEvent())).toBe("one");
    expect(text(await first.nextEvent())).toBe("two");
    const lastId = first.lastId()!;
    await first.close();

    await publish(topic, "delta", { text: "three" });
    await publish(topic, "delta", { text: "four" });

    const back = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      lastEventId: lastId,
    });
    expect((await back.nextEvent()).event).toBe("rt.subscribed");
    const missed = [await back.nextEvent(), await back.nextEvent()];
    expect(missed.map(offsetOf)).toEqual([3, 4]);
    expect(missed.map(text)).toEqual(["three", "four"]);

    await publish(topic, "delta", { text: "five" });
    expect(offsetOf(await back.nextEvent())).toBe(5);
    // Nothing twice: five events exist, and this reader was handed three of them.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(back.messages.filter((message) => message.event === "delta")).toHaveLength(3);

    // The same from a client that cannot set the header.
    const byQuery = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      cursor: lastId,
    });
    await byQuery.nextEvent();
    expect(
      [await byQuery.nextEvent(), await byQuery.nextEvent(), await byQuery.nextEvent()].map(
        offsetOf,
      ),
    ).toEqual([3, 4, 5]);
  });

  it("🔴 S3 (AC3) — an event published between the subscription and the backlog read arrives exactly once", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    await publish(topic, "delta", { text: "before" });

    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const inWindow = new Promise<void>((resolve) => (entered = resolve));
    app.realtimeHub.hooks = {
      beforeBacklogRead: async () => {
        entered();
        await held;
      },
    };

    const stream = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    // The hub is subscribed and has not read the log yet: the window.
    await inWindow;
    await publish(topic, "delta", { text: "in the window" });
    release();
    app.realtimeHub.hooks = {};
    await publish(topic, "delta", { text: "after" });

    await stream.nextEvent();
    const events = [await stream.nextEvent(), await stream.nextEvent(), await stream.nextEvent()];
    expect(events.map(text)).toEqual(["before", "in the window", "after"]);
    expect(events.map(offsetOf)).toEqual([1, 2, 3]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(stream.messages.filter((message) => message.event === "delta")).toHaveLength(3);
  });

  it("S4 (AC4) — two topics on one connection resume each from its own offset with one id", async () => {
    const user = await asUser(app);
    const answer = answerFor(user.id);
    const notes = realtimeApi.topic(noteKind, user.id);
    const first = await openSse(app, { topics: [answer, notes], headers: { cookie: user.cookie } });
    await first.nextEvent();
    await publish(answer, "delta", { text: "a1" });
    await publish(answer, "delta", { text: "a2" });
    await publish(notes, "note", { text: "n1" });
    await first.nextEvent();
    await first.nextEvent();
    await first.nextEvent();
    const lastId = first.lastId()!;
    expect(decodeId(lastId)).toMatchObject({
      [answer]: expect.stringMatching(/:2$/) as string,
      [notes]: expect.stringMatching(/:1$/) as string,
    });
    await first.close();

    await publish(notes, "note", { text: "n2" });
    await publish(answer, "delta", { text: "a3" });

    const back = await openSse(app, {
      topics: [answer, notes],
      headers: { cookie: user.cookie },
      lastEventId: lastId,
    });
    await back.nextEvent();
    const resumed = [await back.nextEvent(), await back.nextEvent()];
    expect(
      resumed.map((event) => [(event.data as { topic: string }).topic, offsetOf(event)]).sort(),
    ).toEqual(
      [
        [answer, 3],
        [notes, 2],
      ].sort(),
    );
  });

  it("S5 (AC5) — a cursor whose log is gone is answered rt.reset before the topic's events", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    const first = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    await first.nextEvent();
    await publish(topic, "delta", { text: "old" });
    await first.nextEvent();
    const lastId = first.lastId()!;
    await first.close();

    const redis = (await import("../../../src/services/realtime/log.js")).realtimeRedis()!;
    await redis.del(`rt:log:${topic}`, `rt:meta:${topic}`);
    await publish(topic, "delta", { text: "new" });

    const back = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      lastEventId: lastId,
    });
    await back.nextEvent();
    expect(await back.nextEvent()).toMatchObject({ event: "rt.reset", data: { topic } });
    const event = await back.nextEvent();
    expect([event.event, offsetOf(event), text(event)]).toEqual(["delta", 1, "new"]);
  });

  it("🔒 S6 (AC6) — a topic that is refused and one that does not exist are the same answer, and the others are served", async () => {
    const user = await asUser(app);
    const stranger = await asUser(app);
    const mine = realtimeApi.topic(noteKind, user.id);
    const refused = answerFor(stranger.id);
    const absent = realtimeApi.topic(answerKind, freshId());
    const undeclared = `nobody.declared:${freshId()}`;

    const answers: string[] = [];
    for (const topic of [refused, absent, undeclared]) {
      const stream = await openSse(app, {
        topics: [topic, mine],
        headers: { cookie: user.cookie },
      });
      expect(stream.status).toBe(200);
      const subscribed = await stream.nextEvent();
      expect(subscribed.data).toEqual({ topics: [{ topic: mine, cursor: ":0", closed: false }] });
      const denied = await stream.nextEvent();
      expect(denied).toMatchObject({ event: "rt.denied", data: { topic } });
      // Byte for byte but for the name it was asked.
      answers.push(`${subscribed.raw}\n\n${denied.raw}`.replaceAll(topic, "<topic>"));

      await publish(mine, "note", { text: "served" });
      expect(text(await stream.nextEvent())).toBe("served");
      await stream.close();
    }
    expect(answers[1]).toBe(answers[0]);
    expect(answers[2]).toBe(answers[0]);
    // And an event on the refused topic never reaches the one who was refused.
    const watching = await openSse(app, {
      topics: [refused, mine],
      headers: { cookie: user.cookie },
    });
    await watching.nextEvent();
    await watching.nextEvent();
    await inProbe(() => realtimeApi.publish(refused, { name: "delta", data: { text: "secret" } }));
    await publish(mine, "note", { text: "marker" });
    const next = await watching.nextEvent();
    expect((next.data as { topic: string }).topic).toBe(mine);
    expect(watching.messages.map((message) => message.raw).join("")).not.toContain("secret");
  });

  it("🔴 F-327 — a public topic asked for with a private one by nobody signed in is served, and the private one is denied", async () => {
    const owner = await asUser(app);
    const topic = realtimeApi.topic(noteKind, owner.id);
    const board = realtimeApi.topic(boardKind, freshId());

    const mixed = await openSse(app, { topics: [topic, board] });
    expect(mixed.status, "the private topic refused the public one with it").toBe(200);
    await mixed.nextEvent();
    expect(await mixed.nextEvent()).toMatchObject({ event: "rt.denied", data: { topic } });
    await publish(board, "tick", { n: 1 });
    expect((await mixed.nextEvent()).event).toBe("tick");
  });

  it("🔒 S7 (AC7) — an owner's topic is denied to another person, and 401 to nobody signed in", async () => {
    const owner = await asUser(app);
    const another = await asUser(app);
    const topic = realtimeApi.topic(noteKind, owner.id);
    const board = realtimeApi.topic(boardKind, freshId());

    const mixed = await openSse(app, {
      topics: [topic, board],
      headers: { cookie: another.cookie },
    });
    await mixed.nextEvent();
    expect(await mixed.nextEvent()).toMatchObject({ event: "rt.denied", data: { topic } });

    // Alone, there is nothing to stream.
    const alone = await openSse(app, { topics: [topic], headers: { cookie: another.cookie } });
    expect(alone.status).toBe(403);
    expect(JSON.parse(await alone.body()).error.key).toBe("realtime.no_topic_allowed");

    const guest = await openSse(app, { topics: [topic] });
    expect(guest.status).toBe(401);
    const garbage = await openSse(app, {
      topics: [topic],
      headers: { cookie: "access_token=nope" },
    });
    expect(garbage.status).toBe(401);
    // And for a topic nobody declares: nothing may be read and nobody is signed in.
    const unknown = await openSse(app, { topics: ["no_such_kind:1"] });
    expect(unknown.status).toBe(401);

    // A public topic needs nobody.
    const open = await openSse(app, { topics: [board] });
    expect(open.status).toBe(200);
    await open.nextEvent();
    await publish(board, "tick", { n: 1 });
    expect((await open.nextEvent()).event).toBe("tick");

    // And the owner reads their own.
    const own = await openSse(app, { topics: [topic], headers: { cookie: owner.cookie } });
    expect(own.status).toBe(200);
  });

  it("🔒 S8 — a capability kind is read by an operator who holds it, and by nobody else", async () => {
    const topic = realtimeApi.topic(opsKind, "all");
    const holder = await asAdmin(app, ["users:manage"]);
    const without = await asAdminWithout(app, "users:manage");
    const customer = await asUser(app);

    expect(
      (await openSse(app, { topics: [topic], headers: { cookie: holder.cookie } })).status,
    ).toBe(200);
    for (const actor of [without, customer]) {
      const refused = await openSse(app, { topics: [topic], headers: { cookie: actor.cookie } });
      expect(refused.status).toBe(403);
    }
  });

  it("S9 (AC8) — an idle connection is kept alive; a terminal event closes its topic, and the last topic ends the response", async () => {
    await setSetting("realtime_heartbeat_seconds", 1);
    const user = await asUser(app);
    const answer = answerFor(user.id);
    const second = answerFor(user.id);
    const stream = await openSse(app, {
      topics: [answer, second],
      headers: { cookie: user.cookie },
    });
    await stream.nextEvent();
    expect(await stream.next(3_500)).toMatchObject({ event: "comment", data: "hb" });

    await publish(answer, "delta", { text: "all of it" });
    await publish(answer, "done", {});
    expect((await stream.nextEvent()).event).toBe("delta");
    expect((await stream.nextEvent()).event).toBe("done");
    expect(await stream.nextEvent()).toMatchObject({ event: "rt.closed", data: { topic: answer } });

    // The other topic is still served.
    await publish(second, "delta", { text: "still here" });
    expect(text(await stream.nextEvent())).toBe("still here");
    await publish(second, "done", {});
    expect((await stream.nextEvent()).event).toBe("done");
    expect(await stream.nextEvent()).toMatchObject({ event: "rt.closed", data: { topic: second } });
    await stream.ended();
    expect(app.realtimeHub.stats().connections).toBe(0);

    // A reader that arrives after the end is handed all of it, told, and let go.
    const late = await openSse(app, { topics: [answer], headers: { cookie: user.cookie } });
    await late.nextEvent();
    expect([
      (await late.nextEvent()).event,
      (await late.nextEvent()).event,
      (await late.nextEvent()).event,
    ]).toEqual(["delta", "done", "rt.closed"]);
    await late.ended();
  });

  it("🔴 S10 (AC9) — a reader that stops reading is told rt.lagging and closed, and what waits for it is bounded", async () => {
    const user = await asUser(app);
    const topic = realtimeApi.topic(noteKind, user.id);
    const limits = { maxEvents: 50, maxBytes: 128 * 1024 };
    app.realtimeHub.limits = limits;
    const stream = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      stalled: true,
    });
    expect(stream.status).toBe(200);
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(1);
    const connection = app.realtimeHub.openConnections()[0]!;

    // Far more than the socket's buffers hold: the reader takes none of it.
    const pad = "x".repeat(7_000);
    for (let index = 0; index < 4_000 && !connection.closed; index += 1) {
      await publish(topic, "note", { text: pad });
    }
    await expect.poll(() => connection.closed, { timeout: 10_000 }).toBe(true);
    expect(app.realtimeHub.stats().connections).toBe(0);
    // Bounded: the limit, and the one frame that crossed it.
    expect(connection.queue.peakBytes).toBeGreaterThan(0);
    expect(connection.queue.peakBytes).toBeLessThanOrEqual(limits.maxBytes + 8_000);
    expect(connection.queue.queuedBytes).toBe(0);

    // What it was told, once it reads: the events it could take, then why it was let go.
    const tail = await stream.drain();
    expect(tail.at(-1)).toMatchObject({ event: "rt.lagging" });
  }, 30_000);

  it("S11 (AC10) — pieces that waited for a late reader arrive joined, and add up to what was published", async () => {
    const user = await asUser(app);
    const topic = answerFor(user.id);
    // Room to wait in: this case is about joining, not about the limit.
    app.realtimeHub.limits = { maxEvents: 100_000, maxBytes: 512 * 1024 * 1024 };
    const stream = await openSse(app, {
      topics: [topic],
      headers: { cookie: user.cookie },
      stalled: true,
    });
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(1);
    const connection = app.realtimeHub.openConnections()[0]!;

    let published = "";
    let count = 0;
    for (; count < 4_000 && connection.queue.joined < 20; count += 1) {
      const piece = `${count}:`.padEnd(6_000, String.fromCharCode(97 + (count % 26)));
      published += piece;
      await publish(topic, "delta", { text: piece });
    }
    expect(connection.queue.joined).toBeGreaterThanOrEqual(20);
    await publish(topic, "done", {});

    const all = await stream.drain(20_000);
    const deltas = all.filter((message) => message.event === "delta");
    expect(deltas.length).toBeLessThan(count);
    expect(deltas.map(text).join("")).toBe(published);
    expect(all.at(-1)).toMatchObject({ event: "rt.closed" });
    // A joined piece carries the offset of the last one in it, so a reader that
    // resumes from its id misses nothing and repeats nothing.
    expect(offsetOf(deltas.at(-1)!)).toBe(count);
  }, 40_000);

  it("🔒 S12 (AC11) — a connection ends when its access token does, and when its account is deactivated", async () => {
    const user = await asUser(app);
    const topic = realtimeApi.topic(noteKind, user.id);
    const shortLived = `access_token=${app.jwt.sign({ userId: user.id }, { expiresIn: "2s" })}`;
    const opened = Date.now();
    const brief = await openSse(app, { topics: [topic], headers: { cookie: shortLived } });
    await brief.nextEvent();
    expect(await brief.nextEvent(4_500)).toMatchObject({ event: "rt.reauth" });
    await brief.ended();
    expect(Date.now() - opened).toBeGreaterThanOrEqual(1_000);

    await setSetting("realtime_recheck_seconds", 1);
    const stream = await openSse(app, { topics: [topic], headers: { cookie: user.cookie } });
    await stream.nextEvent();
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });
    expect(await stream.nextEvent(4_500)).toMatchObject({ event: "rt.reauth" });
    await stream.ended();
    // And it cannot come back.
    expect((await openSse(app, { topics: [topic], headers: { cookie: user.cookie } })).status).toBe(
      401,
    );
  }, 20_000);

  it("🔒 S13 (AC11) — a person a module stops letting in is told rt.denied at the next recheck, and keeps the rest", async () => {
    await setSetting("realtime_recheck_seconds", 1);
    const user = await asUser(app);
    const id = freshId();
    ANSWER_READERS.set(id, user.id);
    const answer = realtimeApi.topic(answerKind, id);
    const notes = realtimeApi.topic(noteKind, user.id);
    const stream = await openSse(app, {
      topics: [answer, notes],
      headers: { cookie: user.cookie },
    });
    await stream.nextEvent();

    ANSWER_READERS.delete(id);
    expect(await stream.nextEvent(4_500)).toMatchObject({
      event: "rt.denied",
      data: { topic: answer },
    });
    await inProbe(() =>
      realtimeApi.publish(answer, { name: "delta", data: { text: "not for them" } }),
    );
    await publish(notes, "note", { text: "still mine" });
    expect(text(await stream.nextEvent())).toBe("still mine");
    expect(stream.messages.map((message) => message.raw).join("")).not.toContain("not for them");
  }, 15_000);

  it("S14 (AC12) — the stream carries the CORS headers a JSON route answers an allowed origin with, and none for another", async () => {
    const allowed = app.config.CORS_ORIGIN.split(",")[0]!.trim();
    const board = realtimeApi.topic(boardKind, freshId());
    const cors = (headers: Headers) => ({
      origin: headers.get("access-control-allow-origin"),
      credentials: headers.get("access-control-allow-credentials"),
    });
    const json = await app.inject({ method: "GET", url: "/config/", headers: { origin: allowed } });
    expect(json.headers["access-control-allow-origin"]).toBe(allowed);

    const stream = await openSse(app, { topics: [board], headers: { origin: allowed } });
    expect(cors(stream.headers)).toEqual({
      origin: json.headers["access-control-allow-origin"],
      credentials: json.headers["access-control-allow-credentials"],
    });
    expect(stream.headers.get("vary")).toContain("Origin");
    expect(stream.headers.get("vary")).toContain("Accept-Language");
    expect(stream.headers.get("content-language")).toBe(json.headers["content-language"]);
    // The security headers the other routes carry, too.
    expect(stream.headers.get("x-content-type-options")).toBe(
      json.headers["x-content-type-options"],
    );

    // An origin that is not allowed is answered as the JSON route answers it:
    // no origin is named, so no page of that origin may read the stream.
    const foreignOrigin = "https://evil.example";
    const refusedJson = await app.inject({
      method: "GET",
      url: "/config/",
      headers: { origin: foreignOrigin },
    });
    const foreign = await openSse(app, { topics: [board], headers: { origin: foreignOrigin } });
    expect(foreign.status).toBe(200);
    expect(cors(foreign.headers).origin).toBeNull();
    expect(refusedJson.headers["access-control-allow-origin"]).toBeUndefined();
    expect(cors(foreign.headers).credentials).toBe(
      refusedJson.headers["access-control-allow-credentials"] ?? null,
    );
  });

  it("S15 (AC13) — a module's route answers with the stream where the client asked for one, and with JSON otherwise", async () => {
    const user = await asUser(app);
    const id = freshId();
    ANSWER_READERS.set(id, user.id);
    const topic = realtimeApi.topic(answerKind, id);
    await publish(topic, "delta", { text: "already said" });

    const stream = await openSse(app, {
      path: `/probe-rt/answers/${id}`,
      method: "POST",
      headers: { cookie: user.cookie },
    });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    await stream.nextEvent();
    expect(text(await stream.nextEvent())).toBe("already said");

    const json = await app.inject({
      method: "POST",
      url: `/probe-rt/answers/${id}`,
      headers: { cookie: user.cookie, accept: "application/json" },
    });
    expect(json.statusCode).toBe(200);
    expect(json.json()).toEqual({ topic });

    // With the layer off the same request is the route's JSON, not a failure.
    await setFeature("realtime", false);
    const off = await openSse(app, {
      path: `/probe-rt/answers/${id}`,
      method: "POST",
      headers: { cookie: user.cookie },
    });
    expect(off.status).toBe(200);
    expect(JSON.parse(await off.body())).toEqual({ topic });
  });

  it("S16 (AC14) — with the feature off the route is a 404", async () => {
    const board = realtimeApi.topic(boardKind, freshId());
    await setFeature("realtime", false);
    const stream = await openSse(app, { topics: [board] });
    expect(stream.status).toBe(404);
    expectError(await app.inject({ method: "GET", url: `/realtime/sse?topics=${board}` }), 404);
  });

  it("S17 — more than sixteen topics, no topic, and a cursor nobody issued are each a 400", async () => {
    const board = realtimeApi.topic(boardKind, freshId());
    const many = Array.from({ length: 17 }, () => realtimeApi.topic(boardKind, freshId()));
    const tooMany = await openSse(app, { topics: many });
    expect(tooMany.status).toBe(400);
    expect(JSON.parse(await tooMany.body()).error.key).toBe("realtime.too_many_topics");

    expectError(await app.inject({ method: "GET", url: "/realtime/sse" }), 400);

    const forged = await openSse(app, { topics: [board], cursor: "bm90IGEgY3Vyc29y" });
    expect(forged.status).toBe(400);
    expect(JSON.parse(await forged.body()).error.key).toBe("realtime.invalid_cursor");

    // Sixteen is served.
    expect((await openSse(app, { topics: many.slice(0, 16) })).status).toBe(200);
  });

  it("S18 — a hub holds two Redis connections with one client, and with five hundred", async () => {
    const board = realtimeApi.topic(boardKind, freshId());
    const one = await openSse(app, { topics: [board] });
    await one.nextEvent();
    expect(app.realtimeHub.stats()).toMatchObject({ connections: 1, redisConnections: 2 });

    const received: number[] = [];
    const fake = (index: number) => ({
      name: "sse" as const,
      send: (frame: { type: string }) => {
        if (frame.type === "event") received.push(index);
        return true;
      },
      heartbeat: () => true,
      close: () => undefined,
      onDrain: () => undefined,
      onClose: () => undefined,
    });
    const opened = await Promise.all(
      Array.from({ length: 499 }, (_unused, index) =>
        app.realtimeHub.open({
          transport: fake(index),
          topics: [{ topic: board, kind: boardKind, cursor: { epoch: "", offset: 0 } }],
          denied: [],
          expiresAt: null,
          heartbeatMs: 60_000,
          recheckMs: 60_000,
        }),
      ),
    );
    expect(app.realtimeHub.stats()).toMatchObject({
      connections: 500,
      topics: 1,
      redisConnections: 2,
    });

    await publish(board, "tick", { n: 1 });
    expect((await one.nextEvent()).event).toBe("tick");
    await expect.poll(() => received.length).toBe(499);
    for (const connection of opened) app.realtimeHub.close(connection);
    expect(app.realtimeHub.stats().connections).toBe(1);
  });
});
