import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

// Redis is real: what a stopping process owes the store (the places it held)
// is part of what is asserted.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { setFeature } = await import("../helpers/features.js");
const { baseUrl, closeSockets, closeStreams, openSse, openWs } =
  await import("../helpers/realtime.js");
const { realtimeApi } = await import("../../src/services/realtime/api.js");
const { SHUTDOWN_RETRY_MS, shutdownRetryMs } = await import("../../src/services/realtime/hub.js");
const { realtimeRedis } = await import("../../src/services/realtime/log.js");
const { DEFAULT_SHUTDOWN_GRACE_SECONDS } = await import("../../src/lib/shutdown.js");
const { ANSWER_READERS, PROBE_MODULES, answerKind, boardKind, freshId } =
  await import("../endpoint/realtime/_fixtures.js");

/**
 * A process that stops with live connections (M81 T81.4).
 *
 * Against a listening app, with real clients: this is the file that hung
 * before the task. `close()` used to wait on every open stream for as long as
 * its client stayed, then on the socket of every stream that had ended
 * (T81.1), and a socket was closed by the WebSocket plugin with no word.
 */

const GRACE_MS = DEFAULT_SHUTDOWN_GRACE_SECONDS * 1_000;

describe("shutdown with live connections (T81.4)", () => {
  let app: FastifyInstance;
  let closed = false;

  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
    ANSWER_READERS.clear();
    app = await buildApp({ modules: PROBE_MODULES });
    await app.ready();
    closed = false;
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    if (!closed) await app.close();
  });

  const close = async (): Promise<number> => {
    const before = Date.now();
    await app.close();
    closed = true;
    return Date.now() - before;
  };

  const answerFor = (userId: string) => {
    const id = freshId();
    ANSWER_READERS.set(id, userId);
    return realtimeApi.topic(answerKind, id);
  };

  it("AC4 — close() with ten connections open: each is told rt.shutdown and a retry between 1000 and 5000, every response ends, and close() returns within the grace period", async () => {
    await prisma.setting.create({
      data: {
        key: "realtime_max_connections_per_user",
        group: "realtime",
        label: "per user",
        type: "NUMBER",
        value: 10,
      },
    });
    const user = await asUser(app);
    const streams = await Promise.all(
      Array.from({ length: 6 }, () =>
        openSse(app, { topics: [answerFor(user.id)], headers: { cookie: user.cookie } }),
      ),
    );
    const guest = await openSse(app, { topics: [realtimeApi.topic(boardKind, freshId())] });
    streams.push(guest);
    for (const stream of streams) expect((await stream.nextEvent()).event).toBe("rt.subscribed");
    const sockets = await Promise.all(
      Array.from({ length: 3 }, () => openWs(app, { headers: { cookie: user.cookie } })),
    );
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(10);
    expect(await realtimeRedis()!.zcard(`rt:conns:${user.id}`)).toBe(9);

    const took = await close();
    expect(took).toBeLessThan(GRACE_MS);

    const retries: number[] = [];
    for (const stream of streams) {
      // The last two things on the response, in this order, and then its end.
      const said = await stream.nextEvent();
      expect(said.event).toBe("rt.shutdown");
      const { retryMs } = said.data as { retryMs: number };
      expect(await stream.next()).toEqual(
        expect.objectContaining({ event: "retry", data: retryMs }),
      );
      await stream.ended();
      retries.push(retryMs);
    }
    for (const socket of sockets) {
      const frame = await socket.nextOf("rt.shutdown");
      const retryMs = (frame as unknown as { retryMs: number }).retryMs;
      // RFC 6455's registry: 1012, the service is restarting.
      expect(await socket.closed()).toEqual({ code: 1012, reason: `retry:${retryMs}` });
      retries.push(retryMs);
    }
    expect(retries).toHaveLength(10);
    for (const retryMs of retries) {
      expect(Number.isInteger(retryMs)).toBe(true);
      expect(retryMs).toBeGreaterThanOrEqual(1_000);
      expect(retryMs).toBeLessThanOrEqual(5_000);
    }
    // Spread: ten clients told one number would all come back in one instant.
    expect(new Set(retries).size).toBeGreaterThan(1);

    expect(app.realtimeHub.stats().connections).toBe(0);
    // The places are given back before close() returns: a client that comes
    // back within its second, to another process, is not refused as a sixth.
    expect(await realtimeRedis()!.zcard(`rt:conns:${user.id}`)).toBe(0);
  });

  it("AC4 — a reader that takes nothing is not waited for: its socket is destroyed a second after the response was ended", async () => {
    const user = await asUser(app);
    const stalled = await openSse(app, {
      topics: [answerFor(user.id)],
      headers: { cookie: user.cookie },
      stalled: true,
    });
    expect(stalled.status).toBe(200);
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(1);
    const took = await close();
    expect(took).toBeLessThan(GRACE_MS / 2);
  });

  it("AC4 — a connection that has sent nothing, and one resting between two requests, do not hold close()", async () => {
    const base = await baseUrl(app);
    const { port } = new URL(base);
    // Opened and silent, as a browser's speculative connection is.
    const silent = connect(Number(port), "127.0.0.1");
    await new Promise<void>((resolve) => silent.once("connect", () => resolve()));
    let silentClosed = false;
    silent.once("close", () => (silentClosed = true));
    silent.on("error", () => undefined);
    // Used once and kept alive by its client, with the body unread.
    const resting = await fetch(`${base}/health`);
    expect(resting.status).toBe(200);

    const took = await close();
    expect(took).toBeLessThan(GRACE_MS / 2);
    await expect.poll(() => silentClosed).toBe(true);
    await resting.body?.cancel();
  });

  it("AC4 — an open probe is ended with the connections, not waited out", async () => {
    const response = await fetch(`${await baseUrl(app)}/realtime/probe`);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: rt.probe");
    const took = await close();
    // Its three seconds were not sat through.
    expect(took).toBeLessThan(2_000);
    expect((await reader.read()).done).toBe(true);
  });

  it("the retry told to a connection is drawn between one and five seconds", () => {
    expect(SHUTDOWN_RETRY_MS).toEqual({ min: 1_000, max: 5_000 });
    expect(shutdownRetryMs(() => 0)).toBe(1_000);
    expect(shutdownRetryMs(() => 0.5)).toBe(3_000);
    expect(shutdownRetryMs(() => 0.999_999)).toBe(5_000);
    const drawn = new Set(Array.from({ length: 50 }, () => shutdownRetryMs()));
    expect(drawn.size).toBeGreaterThan(10);
    for (const retryMs of drawn) {
      expect(retryMs).toBeGreaterThanOrEqual(1_000);
      expect(retryMs).toBeLessThanOrEqual(5_000);
    }
  });
});
