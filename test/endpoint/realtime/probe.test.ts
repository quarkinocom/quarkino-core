import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { expectError } = await import("../../helpers/contract.js");
const { setFeature } = await import("../../helpers/features.js");
const { baseUrl, closeStreams, openSse } = await import("../../helpers/realtime.js");
const { readStream, STREAM_FIRST_EVENT_MS } = await import("../../../src/cli/doctor.js");
const { PROBE_HOLD_MS } = await import("../../../src/services/realtime/probe.js");
const { PROBE_MODULES } = await import("./_fixtures.js");

/**
 * GET /realtime/probe, and the doctor's reading of it (M81 T81.4).
 *
 * The check exists to tell a proxy that passes a stream on from one that holds
 * it back. So the proof is not that the probe answers: it is that the same
 * reader, pointed at the same app through something that buffers, reports the
 * other answer. The buffering proxy here is thirty lines and does what
 * `proxy_buffering on` does to a response that stays open: delivers it when it
 * ends.
 */
describe("GET /realtime/probe — a stream that tells whether a proxy buffers", () => {
  let app: FastifyInstance;
  let direct: string;
  const servers: Server[] = [];

  beforeAll(async () => {
    app = await buildApp({ modules: PROBE_MODULES });
    await app.ready();
    direct = await baseUrl(app);
  });
  afterAll(async () => {
    await closeStreams();
    for (const server of servers) server.close();
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    await setFeature("realtime", true);
  });
  afterEach(async () => {
    await closeStreams();
  });

  /** A proxy in front of the app: `buffer` holds the whole response until it ends. */
  const proxy = async (buffer: boolean): Promise<string> => {
    const server = createServer((incoming, outgoing) => {
      const upstream = httpRequest(
        `${direct}${incoming.url ?? "/"}`,
        { method: incoming.method, headers: { accept: "text/event-stream" }, agent: false },
        (answer) => {
          if (!buffer) {
            outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(outgoing);
            return;
          }
          const chunks: Buffer[] = [];
          answer.on("data", (chunk: Buffer) => chunks.push(chunk));
          answer.on("end", () => {
            outgoing.writeHead(answer.statusCode ?? 502, { "content-type": "text/event-stream" });
            outgoing.end(Buffer.concat(chunks));
          });
        },
      );
      upstream.on("error", () => outgoing.destroy());
      upstream.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  it("writes one event at once, holds the response open three seconds, and sends nothing else", async () => {
    const before = Date.now();
    const stream = await openSse(app, { path: "/realtime/probe" });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(stream.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(stream.headers.get("x-accel-buffering")).toBe("no");
    expect(await stream.next()).toMatchObject({ event: "rt.probe", data: { holdMs: 3000 } });
    expect(Date.now() - before).toBeLessThan(1_000);
    // It is not a connection of the hub: nobody's count holds it.
    expect(app.realtimeHub.stats().connections).toBe(0);

    await stream.ended(PROBE_HOLD_MS + 2_000);
    expect(Date.now() - before).toBeGreaterThanOrEqual(PROBE_HOLD_MS - 100);
    expect(stream.messages.map((message) => message.event)).toEqual(["rt.probe"]);
  });

  it("T81.4 — the doctor's reader has the event within two seconds directly and through a proxy that passes it on, and only at three through one that buffers", async () => {
    const straight = await readStream(`${direct}/realtime/probe`);
    expect(straight.status).toBe(200);
    expect(straight.firstEventMs).toBeLessThanOrEqual(STREAM_FIRST_EVENT_MS);

    const passing = await readStream(`${await proxy(false)}/realtime/probe`);
    expect(passing.status).toBe(200);
    expect(passing.firstEventMs).toBeLessThanOrEqual(STREAM_FIRST_EVENT_MS);

    const held = await readStream(`${await proxy(true)}/realtime/probe`);
    expect(held.status).toBe(200);
    expect(held.firstEventMs).toBeGreaterThan(STREAM_FIRST_EVENT_MS);
    expect(held.firstEventMs).toBeGreaterThanOrEqual(PROBE_HOLD_MS - 100);
  });

  it("the doctor's reader says what it met: the feature off, and nothing listening", async () => {
    await setFeature("realtime", false);
    expect(await readStream(`${direct}/realtime/probe`)).toEqual({
      status: 404,
      firstEventMs: null,
    });
    // A port nothing listens on.
    const nowhere = await readStream("http://127.0.0.1:9/realtime/probe");
    expect(nowhere.status).toBeNull();
    expect(nowhere.firstEventMs).toBeNull();
    expect(typeof nowhere.error).toBe("string");
  });

  it("with the feature off it is a 404, and opening is limited to ten a minute per address", async () => {
    await setFeature("realtime", false);
    expectError(await app.inject({ method: "GET", url: "/realtime/probe" }), 404);
    await setFeature("realtime", true);

    const from = "127.78.0.4";
    for (let index = 0; index < 10; index += 1) {
      const stream = await openSse(app, { path: "/realtime/probe", localAddress: from });
      expect(stream.status, `probe ${index + 1}`).toBe(200);
      await stream.close();
    }
    const eleventh = await openSse(app, { path: "/realtime/probe", localAddress: from });
    expect(eleventh.status).toBe(429);
    expect(JSON.parse(await eleventh.body()).error.key).toBe("error.rate_limited");
  });
});
