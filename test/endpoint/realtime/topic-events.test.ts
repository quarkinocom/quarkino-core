import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { realtimeApi } = await import("../../../src/services/realtime/api.js");
const { ANSWER_READERS, PROBE_MODULES, answerKind, boardKind, freshId, noteKind, publish } =
  await import("./_fixtures.js");

/**
 * GET /realtime/topics/{topic}/events (M81 T81.3): the log by HTTP.
 *
 * For a client that polls, and for what a stream cannot serve. It answers from
 * the same log under the same authorisation as the stream, so the cases that
 * matter are the same two: a cursor is continued without a gap or a repeat, and
 * a refusal does not say whether the topic exists.
 */
describe("GET /realtime/topics/{topic}/events — read a topic from a cursor", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    ANSWER_READERS.clear();
  });

  const read = (topic: string, cookie?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/realtime/topics/${encodeURIComponent(topic)}/events${query}`,
      headers: cookie ? { cookie } : {},
    });

  it("S1 — answers a topic's events from its start, with the cursor to go on from", async () => {
    const user = await asUser(app);
    const topic = realtimeApi.topic(noteKind, user.id);
    await publish(topic, "note", { text: "one" });
    const { epoch } = await publish(topic, "note", { text: "two" });

    const res = await read(topic, user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      events: [
        { name: "note", offset: 1, data: { text: "one" } },
        { name: "note", offset: 2, data: { text: "two" } },
      ],
      cursor: `${epoch}:2`,
      reset: false,
      closed: false,
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("S2 — continues a cursor without a gap or a repeat, bounded by limit; a closed topic says so at its end", async () => {
    const user = await asUser(app);
    const id = freshId();
    ANSWER_READERS.set(id, user.id);
    const topic = realtimeApi.topic(answerKind, id);
    for (const piece of ["a", "b", "c"]) await publish(topic, "delta", { text: piece });
    await publish(topic, "done", {});

    const first = (await read(topic, user.cookie, "?limit=2")).json();
    expect(first.events.map((event: { offset: number }) => event.offset)).toEqual([1, 2]);
    expect(first.closed).toBe(false);

    const rest = (await read(topic, user.cookie, `?after=${first.cursor}`)).json();
    expect(rest.events.map((event: { name: string }) => event.name)).toEqual(["delta", "done"]);
    expect(rest.events.map((event: { offset: number }) => event.offset)).toEqual([3, 4]);
    expect(rest).toMatchObject({ reset: false, closed: true });

    // A topic nobody has published on yet is empty, not missing.
    const quiet = (await read(realtimeApi.topic(noteKind, user.id), user.cookie)).json();
    expect(quiet).toEqual({ events: [], cursor: ":0", reset: false, closed: false });
    // And a cursor of a log that is not this one is answered reset.
    const stale = (await read(topic, user.cookie, "?after=0123456789ab:2")).json();
    expect(stale.reset).toBe(true);
    expect(stale.events).toHaveLength(4);
  });

  it("🔒 S3 — a topic that is refused and one that does not exist are the same 403", async () => {
    const user = await asUser(app);
    const stranger = await asUser(app);
    const refusedId = freshId();
    ANSWER_READERS.set(refusedId, stranger.id);
    const refused = realtimeApi.topic(answerKind, refusedId);
    await publish(refused, "delta", { text: "not theirs" });

    const answers = [];
    for (const topic of [
      refused,
      realtimeApi.topic(answerKind, freshId()),
      `nobody.declared:${freshId()}`,
      realtimeApi.topic(noteKind, stranger.id),
    ]) {
      const res = await read(topic, user.cookie);
      expectError(res, 403);
      expect(res.json().error.key).toBe("realtime.no_topic_allowed");
      expect(res.body).not.toContain("not theirs");
      answers.push(res.body);
    }
    expect(new Set(answers).size).toBe(1);
    // The one who may read it does.
    expect((await read(refused, stranger.cookie)).json().events).toHaveLength(1);
  });

  it("S4 — nobody signed in, and a garbage token, are 401 on a kind that is not public; a public one needs nobody", async () => {
    const user = await asUser(app);
    const topic = realtimeApi.topic(noteKind, user.id);
    expectError(await read(topic), 401);
    expectError(await read(topic, "access_token=garbage"), 401);
    // Nobody signed in is told to sign in for a topic nobody declares too: the
    // route declares a session, and a 403 would tell a guest which kinds exist.
    expectError(await read("no_such_kind:1"), 401);

    const board = realtimeApi.topic(boardKind, freshId());
    await publish(board, "tick", { n: 7 });
    const res = await read(board);
    expect(res.statusCode).toBe(200);
    expect(res.json().events).toEqual([{ name: "tick", offset: 1, data: { n: 7 } }]);
  });

  it("S5 — a cursor that is not one, a limit out of range and a stray parameter are each a 400 naming the field", async () => {
    const board = realtimeApi.topic(boardKind, freshId());
    expectValidationError(await read(board, undefined, "?after=nonsense"), "after");
    expectValidationError(await read(board, undefined, "?limit=0"), "limit");
    expectValidationError(await read(board, undefined, "?limit=1001"), "limit");
    expectValidationError(await read(board, undefined, "?from=now"), "from");
  });

  it("S6 — with the feature off the route is a 404", async () => {
    const board = realtimeApi.topic(boardKind, freshId());
    await setFeature("realtime", false);
    expectError(await read(board), 404);
  });
});
