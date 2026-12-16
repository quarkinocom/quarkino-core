import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

// Redis is real: the view is read from it, and the hub it counts is two
// connections to it.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { closeSockets, closeStreams, openSse, openWs } = await import("../../helpers/realtime.js");
const { realtimeApi, resetRealtimeLossesForTests } =
  await import("../../../src/services/realtime/api.js");
const { realtimeRedis } = await import("../../../src/services/realtime/log.js");
const { REPORT_STALE_MS, resetRealtimeStatsForTests } =
  await import("../../../src/services/realtime/stats.js");
const { ANSWER_READERS, PROBE_MODULES, answerKind, boardKind, freshId, publish } =
  await import("../realtime/_fixtures.js");

/**
 * GET /admin/realtime (M81 T81.4): what an operator reads of the layer.
 *
 * One app, so that "this process" is one hub and its figures can be compared
 * with the hub's own. Another process is a report written to the store by
 * hand, which is all another process is to this one.
 */

interface ProcessView {
  id: string;
  role: string;
  current: boolean;
  connections: number;
  byTransport: { sse: number; ws: number };
  byKind: { kind: string; subscriptions: number }[];
  topics: number;
  queue: { events: number; bytes: number; highWaterBytes: number };
  redisConnections: number;
  lastHour: Record<string, number>;
}
interface Overview {
  enabled: boolean;
  complete: boolean;
  settings: Record<string, number>;
  totals: {
    processes: number;
    connections: number;
    byTransport: { sse: number; ws: number };
    byKind: { kind: string; subscriptions: number }[];
    lastHour: Record<string, number>;
  };
  processes: ProcessView[];
}

const URL = "/admin/realtime/";

describe("GET /admin/realtime — the operator's view of the live connections", () => {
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
    resetRealtimeStatsForTests();
    ANSWER_READERS.clear();
    await realtimeRedis()!.del("rt:procs");
  });
  afterEach(async () => {
    await Promise.all([closeSockets(), closeStreams()]);
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(0);
  });

  const read = async (cookie: string) => {
    const res = await app.inject({ method: "GET", url: URL, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<Overview>();
  };
  const answerFor = (userId: string) => {
    const id = freshId();
    ANSWER_READERS.set(id, userId);
    return realtimeApi.topic(answerKind, id);
  };

  it("🔒 AC6 — without realtime:view it is 403, whatever else the operator holds; nobody is 401, and a customer is not let in", async () => {
    const without = await asAdminWithout(app, "realtime:view");
    expectError(
      await app.inject({ method: "GET", url: URL, headers: { cookie: without.cookie } }),
      403,
    );
    // Configuring the instance is not reading its connections.
    const settings = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(
      await app.inject({ method: "GET", url: URL, headers: { cookie: settings.cookie } }),
      403,
    );
    expectError(await app.inject({ method: "GET", url: URL }), 401);
    const customer = await asUser(app);
    const refused = await app.inject({
      method: "GET",
      url: URL,
      headers: { cookie: customer.cookie },
    });
    expect([401, 403]).toContain(refused.statusCode);

    // The narrow grant alone opens it, and so does the super-admin's role.
    const viewer = await asAdminWithCapability(app, ["realtime:view"]);
    expect((await read(viewer.cookie)).enabled).toBe(true);
    expect((await read((await asAdmin(app)).cookie)).enabled).toBe(true);
  });

  it("AC6 — with realtime:view the counts equal the hub's: connections by transport, subscriptions by kind, and the last hour", async () => {
    const viewer = await asAdminWithCapability(app, ["realtime:view"]);
    const user = await asUser(app);
    const answer = answerFor(user.id);
    const board = realtimeApi.topic(boardKind, freshId());

    // Two streams (one carrying two topics) and a socket reading one.
    const both = await openSse(app, { topics: [answer, board], headers: { cookie: user.cookie } });
    const guest = await openSse(app, { topics: [board] });
    await both.nextEvent();
    await guest.nextEvent();
    const socket = await openWs(app, { headers: { cookie: user.cookie } });
    socket.send({ op: "subscribe", topics: [answer] });
    await socket.nextOf("rt.subscribed");
    await publish(answer, "delta", { text: "one" });
    await publish(board, "tick", { n: 1 });
    await publish(board, "tick", { n: 2 });
    await both.nextEvent();

    const hub = app.realtimeHub.stats();
    expect(hub).toMatchObject({
      connections: 3,
      byTransport: { sse: 2, ws: 1 },
      byKind: { "probe_rt.answer": 2, "probe_rt.board": 2 },
      topics: 2,
      redisConnections: 2,
    });

    const view = await read(viewer.cookie);
    expect(view.complete).toBe(true);
    const [current] = view.processes;
    expect(current).toMatchObject({
      current: true,
      role: "api",
      connections: hub.connections,
      byTransport: hub.byTransport,
      byKind: [
        { kind: "probe_rt.answer", subscriptions: 2 },
        { kind: "probe_rt.board", subscriptions: 2 },
      ],
      topics: hub.topics,
      queue: {
        events: hub.queuedEvents,
        bytes: hub.queuedBytes,
        highWaterBytes: hub.queueHighWaterBytes,
      },
      redisConnections: hub.redisConnections,
    });
    expect(current!.lastHour).toEqual({
      published: 3,
      droppedFeatureOff: 0,
      droppedStoreUnreachable: 0,
      droppedSlowReader: 0,
      laggingDisconnects: 0,
      refusedPerPerson: 0,
      refusedPerProcess: 0,
    });
    // One process: the totals are its own.
    expect(view.totals).toMatchObject({
      processes: 1,
      connections: 3,
      byTransport: { sse: 2, ws: 1 },
      byKind: current!.byKind,
      lastHour: current!.lastHour,
    });
    // 🔒 Counts, and nobody: no topic's id, no person's.
    const text = JSON.stringify(view);
    expect(text).not.toContain(user.id);
    expect(text).not.toContain(answer);
    expectNoPii(view);

    // A connection that closes is gone from the next answer.
    await guest.close();
    await expect.poll(() => app.realtimeHub.stats().connections).toBe(2);
    const after = await read(viewer.cookie);
    expect(after.processes[0]).toMatchObject({ connections: 2, byTransport: { sse: 1, ws: 1 } });
  });

  it("AC6 — what could not be said and who was refused are counted, and the settings are the ones in effect", async () => {
    const viewer = await asAdminWithCapability(app, ["realtime:view"]);
    const user = await asUser(app);
    await prisma.setting.create({
      data: {
        key: "realtime_max_connections_per_user",
        group: "realtime",
        label: "per user",
        type: "NUMBER",
        value: 1,
      },
    });
    const first = await openSse(app, {
      topics: [answerFor(user.id)],
      headers: { cookie: user.cookie },
    });
    await first.nextEvent();
    const second = await openSse(app, {
      topics: [answerFor(user.id)],
      headers: { cookie: user.cookie },
    });
    expect(second.status).toBe(429);

    await setFeature("realtime", false);
    resetRealtimeLossesForTests();
    await realtimeApi
      .publish(answerFor(user.id), { name: "delta", data: { text: "x" } })
      .catch(() => undefined);

    const view = await read(viewer.cookie);
    // Readable with the layer off: that is when somebody looks.
    expect(view.enabled).toBe(false);
    expect(view.settings).toEqual({
      heartbeatSeconds: 15,
      recheckSeconds: 60,
      maxConnectionsPerUser: 1,
      maxConnectionsPerProcess: 2000,
      maxTopicsPerConnection: 16,
      maxConnectionMinutes: 60,
    });
    expect(view.processes[0]!.lastHour.refusedPerPerson).toBe(1);
    expect(view.processes[0]!.lastHour.published).toBe(0);
  });

  it("another process is listed while its report is fresh, added into the totals, and dropped once it is stale", async () => {
    const viewer = await asAdminWithCapability(app, ["realtime:view"]);
    const report = (id: string, reportedAt: Date, connections: number) =>
      JSON.stringify({
        id,
        role: "api",
        host: "api-2",
        pid: 77,
        startedAt: "2026-10-13T00:00:00.000Z",
        reportedAt: reportedAt.toISOString(),
        connections,
        byTransport: { sse: connections, ws: 0 },
        byKind: { "probe_rt.board": connections },
        topics: 1,
        queuedEvents: 0,
        queuedBytes: 0,
        queueHighWaterBytes: 4096,
        redisConnections: 2,
        lastHour: {
          published: 40,
          droppedFeatureOff: 0,
          droppedStoreUnreachable: 2,
          droppedSlowReader: 0,
          laggingDisconnects: 1,
          refusedPerPerson: 0,
          refusedPerProcess: 0,
        },
      });
    const redis = realtimeRedis()!;
    await redis.hset("rt:procs", "fresh", report("fresh", new Date(), 7));
    await redis.hset(
      "rt:procs",
      "gone",
      report("gone", new Date(Date.now() - REPORT_STALE_MS - 1_000), 900),
    );
    await redis.hset("rt:procs", "garbage", "not a report");

    const view = await read(viewer.cookie);
    expect(view.processes.map((process) => process.id)).toHaveLength(2);
    expect(view.processes[0]!.current).toBe(true);
    expect(view.processes[1]).toMatchObject({
      id: "fresh",
      current: false,
      connections: 7,
      byKind: [{ kind: "probe_rt.board", subscriptions: 7 }],
      queue: { events: 0, bytes: 0, highWaterBytes: 4096 },
    });
    expect(view.totals).toMatchObject({
      processes: 2,
      connections: 7,
      byTransport: { sse: 7, ws: 0 },
    });
    expect(view.totals.lastHour).toMatchObject({
      published: 40,
      droppedStoreUnreachable: 2,
      laggingDisconnects: 1,
    });
    // The process that died, and the entry that was never a report, are removed.
    await expect.poll(() => redis.hkeys("rt:procs").then((keys) => keys.sort())).toEqual(["fresh"]);

    // The dashboard's tile is the same total. A hard refresh: the tile is
    // cached for ten seconds, and another file's run may have just resolved it.
    const tile = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets/kernel.realtime?refresh=hard",
      headers: { cookie: viewer.cookie },
    });
    expect(tile.statusCode, tile.body).toBe(200);
    expect(JSON.stringify(tile.json())).toContain('"value":7');
    const hidden = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets/kernel.realtime",
      headers: { cookie: (await asAdminWithout(app, "realtime:view")).cookie },
    });
    expect(hidden.statusCode).not.toBe(200);
  });
});
