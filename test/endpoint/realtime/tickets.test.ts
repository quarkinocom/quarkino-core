import { createHash } from "node:crypto";
import { pino, symbols, type LoggerOptions } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// A handler that enqueues is given a double. Redis itself is real: a ticket is
// a key with a lifetime, spent by one step, and a double would be neither.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { closeSockets, closeStreams, handshakeWs, openSse, openWs } =
  await import("../../helpers/realtime.js");
const { realtimeApi, resetRealtimeLossesForTests } =
  await import("../../../src/services/realtime/api.js");
const { realtimeRedis } = await import("../../../src/services/realtime/log.js");
const { TICKET_TTL_SECONDS } = await import("../../../src/services/realtime/tickets.js");
const { LOG_REDACT_CENSOR, LOG_REDACT_PATHS } = await import("../../../src/config/log-redact.js");
const { ANSWER_READERS, PROBE_MODULES, answerKind, freshId, noteKind, publish } =
  await import("./_fixtures.js");

/**
 * POST /realtime/tickets (M81 T81.5).
 *
 * A ticket is a credential that travels in a URL, so everything here is about
 * what it is worth to somebody who is not the client it was issued to: after
 * it was used, after its minute, to a second connection racing the first, and
 * in the log of the request that carried it.
 */

const keyOf = (ticket: string) => `rt:ticket:${createHash("sha256").update(ticket).digest("hex")}`;
const errorKey = (body: string) => (JSON.parse(body) as { error: { key: string } }).error.key;

describe("POST /realtime/tickets — a single-use ticket for one connection", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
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
    ANSWER_READERS.clear();
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
  });

  const issue = (cookie: string | undefined, payload: unknown = {}) =>
    app.inject({
      method: "POST",
      url: "/realtime/tickets",
      headers: cookie ? { cookie } : {},
      payload: payload as Record<string, unknown>,
    });
  const ticketFor = async (cookie: string, topics?: string[]) => {
    const res = await issue(cookie, topics ? { topics } : {});
    expect(res.statusCode).toBe(200);
    return (res.json() as { ticket: string }).ticket;
  };
  const store = () => realtimeRedis()!;

  it("T1 — answers a ticket of 256 random bits and its lifetime, and stores only its hash", async () => {
    const user = await asUser(app);
    const res = await issue(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json() as { ticket: string; expiresInSeconds: number };
    expect(Object.keys(body).sort()).toEqual(["expiresInSeconds", "ticket"]);
    expect(body.expiresInSeconds).toBe(60);
    expect(TICKET_TTL_SECONDS).toBe(60);
    // 32 bytes, base64url: 43 characters.
    expect(body.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(body.ticket, "base64url")).toHaveLength(32);
    expect((await issue(user.cookie)).json().ticket).not.toBe(body.ticket);

    // 🔒 At rest: under its SHA-256, holding who it is for and never itself.
    const held = await store().get(keyOf(body.ticket));
    expect(held).not.toBeNull();
    expect(held).not.toContain(body.ticket);
    expect(JSON.parse(held!)).toMatchObject({ userId: user.id, topics: null });
    expect(await store().exists(`rt:ticket:${body.ticket}`)).toBe(0);
    const ttl = await store().ttl(keyOf(body.ticket));
    expect(ttl).toBeGreaterThan(55);
    expect(ttl).toBeLessThanOrEqual(60);
    // Issuing writes no row: the person is who they were.
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
  });

  it("🔒 T2 (AC3) — the first connection that presents a ticket is the person it was issued to, and a second presentation is 401", async () => {
    const user = await asUser(app);
    const stranger = await asUser(app);
    const ticket = await ticketFor(user.cookie);
    // No cookie and no header: the ticket is all the connection has.
    const socket = await openWs(app, { ticket });
    await socket.next();
    const own = realtimeApi.topic(noteKind, user.id);
    const theirs = realtimeApi.topic(noteKind, stranger.id);
    socket.send({ op: "subscribe", topics: [own, theirs] });
    // An `owner` kind: served to the person the topic names, and to nobody else.
    expect(await socket.next()).toEqual({
      type: "rt.subscribed",
      topics: [{ topic: own, cursor: ":0", closed: false }],
    });
    expect(await socket.next()).toEqual({ type: "rt.denied", topic: theirs });
    expect(await store().exists(keyOf(ticket))).toBe(0);

    const again = await handshakeWs(app, { ticket });
    expect(again.status).toBe(401);
    expect(errorKey((again as { body: string }).body)).toBe("realtime.ticket_invalid");
    // The same answer for one nobody ever issued, and on the other transport.
    const unknown = await handshakeWs(app, { ticket: "A".repeat(43) });
    expect(unknown.status).toBe(401);
    expect((unknown as { body: string }).body).toBe((again as { body: string }).body);
    const stream = await openSse(app, { topics: [own], path: `/realtime/sse?ticket=${ticket}` });
    expect(stream.status).toBe(401);
    expect(errorKey(await stream.body())).toBe("realtime.ticket_invalid");
  });

  it("🔒 T3 (AC3) — eight connections presenting one ticket at once: one is opened", async () => {
    const user = await asUser(app);
    const ticket = await ticketFor(user.cookie);
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => handshakeWs(app, { ticket })),
    );
    const statuses = answers.map((answer) => answer.status).sort();
    expect(statuses).toEqual([101, 401, 401, 401, 401, 401, 401, 401]);
    expect(app.realtimeHub.stats().connections).toBe(1);
  });

  it("🔒 T4 (AC3) — an unused ticket is refused once its minute is over, as a spent one is", async () => {
    const user = await asUser(app);
    const ticket = await ticketFor(user.cookie);
    // The minute is the store's: the key's own lifetime, brought forward here.
    expect(await store().ttl(keyOf(ticket))).toBeLessThanOrEqual(60);
    expect(await store().pexpire(keyOf(ticket), 1)).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const late = await handshakeWs(app, { ticket });
    expect(late.status).toBe(401);
    expect(errorKey((late as { body: string }).body)).toBe("realtime.ticket_invalid");
  });

  it("T5 — a ticket opens an event stream too, once, limited to its topics", async () => {
    const user = await asUser(app);
    const id = freshId();
    ANSWER_READERS.set(id, user.id);
    const listed = realtimeApi.topic(answerKind, id);
    const own = realtimeApi.topic(noteKind, user.id);
    const ticket = await ticketFor(user.cookie, [listed]);
    const stream = await openSse(app, {
      topics: [listed, own],
      path: `/realtime/sse?ticket=${ticket}`,
    });
    expect(stream.status).toBe(200);
    expect(await stream.nextEvent()).toMatchObject({
      event: "rt.subscribed",
      data: { topics: [{ topic: listed }] },
    });
    expect(await stream.nextEvent()).toMatchObject({ event: "rt.denied", data: { topic: own } });
    await publish(listed, "delta", { text: "by ticket" });
    expect(await stream.nextEvent()).toMatchObject({ event: "delta" });

    const again = await openSse(app, { topics: [listed], path: `/realtime/sse?ticket=${ticket}` });
    expect(again.status).toBe(401);
  });

  it("🔒 T6 — a ticket of an account deactivated before it was used opens nothing, and is spent all the same", async () => {
    const user = await asUser(app);
    const ticket = await ticketFor(user.cookie);
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });
    const refused = await handshakeWs(app, { ticket });
    expect(refused.status).toBe(401);
    expect(errorKey((refused as { body: string }).body)).toBe("realtime.ticket_invalid");
    expect(await store().exists(keyOf(ticket))).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe(
      "DISABLED",
    );
  });

  it("T7 — nobody signed in is 401 whatever the body, a malformed body is 400, and the feature off is 404", async () => {
    const anonymous = await issue(undefined, { topics: "not-a-list" });
    expectError(anonymous, 401);
    expect(anonymous.json().error.details).toBeUndefined();

    const user = await asUser(app);
    expectValidationError(await issue(user.cookie, { topics: [] }));
    expectValidationError(await issue(user.cookie, { topics: ["x"] }));
    expectValidationError(await issue(user.cookie, { zzUnknown: true }));
    expectValidationError(
      await issue(user.cookie, { topics: Array.from({ length: 17 }, (_, n) => `k.s:${n}`) }),
    );
    // No ticket was stored for any of them.
    expect(await prisma.user.count()).toBe(1);

    await setFeature("realtime", false);
    expectError(await issue(user.cookie), 404);
  });

  describe("🔒 DoD — a ticket is in no log line", () => {
    /** Every line the app writes while `run` is under way, as pino would serialise it. */
    async function linesDuring(run: () => Promise<unknown>): Promise<string[]> {
      const lines: string[] = [];
      const real = app.log as unknown as Record<symbol, unknown>;
      const memory = pino(
        {
          level: "info",
          redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACT_CENSOR },
          // The app's own serialisers, so a line is what the app would have written.
          serializers: real[symbols.serializersSym] as NonNullable<LoggerOptions["serializers"]>,
        },
        { write: (line: string) => void lines.push(line) },
      );
      const spy = vi
        .spyOn(app.log, "child")
        .mockImplementation(((bindings: never, options: never) =>
          memory.child(bindings, options)) as never);
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
      return lines;
    }

    it("the request that presents one is logged with its URL, and the ticket censored in it", async () => {
      const user = await asUser(app);
      const good = await ticketFor(user.cookie);
      const spent = await ticketFor(user.cookie);
      await handshakeWs(app, { ticket: spent });
      const lines = await linesDuring(async () => {
        // Accepted on a socket, refused on a socket, and on the event stream.
        expect((await handshakeWs(app, { ticket: good })).status).toBe(101);
        expect((await handshakeWs(app, { ticket: spent })).status).toBe(401);
        const stream = await openSse(app, {
          topics: [realtimeApi.topic(noteKind, user.id)],
          path: `/realtime/sse?ticket=${spent}`,
        });
        expect(stream.status).toBe(401);
      });
      const all = lines.join("\n");
      // The instrument works: the requests were logged, with their URLs.
      const urls = lines
        .map((line) => (JSON.parse(line) as { req?: { url?: string } }).req?.url)
        .filter((url): url is string => typeof url === "string");
      expect(urls).toContain(`/realtime/ws?ticket=${LOG_REDACT_CENSOR}`);
      expect(urls.some((url) => url.startsWith("/realtime/sse?") && url.includes("topics="))).toBe(
        true,
      );
      expect(all).not.toContain(good);
      expect(all).not.toContain(spent);
    });

    it("the request that issues one logs nothing of it", async () => {
      const user = await asUser(app);
      let ticket = "";
      const lines = await linesDuring(async () => {
        ticket = await ticketFor(user.cookie);
      });
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join("\n")).not.toContain(ticket);
    });
  });
});
