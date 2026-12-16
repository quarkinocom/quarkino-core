import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");

/**
 * What a hijacked reply does behind this application's global hooks (M81 T81.1).
 *
 * The real-time layer (M81 T81.3) writes an open-ended response to the raw
 * socket. The breakdown asserted two things about that from reading Fastify's
 * documentation and `src/app.ts`, and ran neither. This file runs them, on the
 * application as it is built, listening on a real port: `inject` buffers a
 * whole response, so it cannot tell a stream from a body that arrived at once.
 *
 * These are characterisation tests. They record what happens today; T81.3
 * builds on what they found and keeps them as the floor under its transport.
 */
describe("a hijacked reply behind the application's hooks (T81.1)", () => {
  const apps: FastifyInstance[] = [];
  afterAll(async () => {
    await Promise.allSettled(apps.map((app) => app.close()));
  });

  async function listen(register: (app: FastifyInstance) => void): Promise<{
    app: FastifyInstance;
    url: string;
  }> {
    const app = await buildApp();
    register(app);
    await app.listen({ port: 0, host: "127.0.0.1" });
    apps.push(app);
    const { port } = app.server.address() as AddressInfo;
    return { app, url: `http://127.0.0.1:${port}` };
  }

  // Both applications are built here, under the hook's limit. Building one is
  // most of what a case of this file costs (5 of its 5 seconds here, 13 of 15
  // on the runner of !326), and it is not what either case measures.
  const GAP_MS = 300;
  const writtenAt: number[] = [];
  let streaming: { app: FastifyInstance; url: string };
  const order: string[] = [];
  let release: () => void = () => undefined;
  let holding: { app: FastifyInstance; url: string };
  beforeAll(async () => {
    streaming = await listen((app) => {
      app.get("/__raw-stream", { schema: { hide: true } }, async (_request, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
        });
        for (let piece = 1; piece <= 3; piece += 1) {
          writtenAt.push(Date.now());
          reply.raw.write(`data: ${piece}\n\n`);
          await new Promise((resolve) => setTimeout(resolve, GAP_MS));
        }
        reply.raw.end();
      });
    });
    holding = await listen((instance) => {
      instance.addHook("preClose", async () => {
        order.push("preClose");
      });
      instance.get("/__raw-open", { schema: { hide: true } }, async (_request, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, { "content-type": "text/event-stream" });
        reply.raw.write(": open\n\n");
        release = () => {
          order.push("response ended");
          reply.raw.end();
        };
      });
    });
  });

  it("AC2 — each chunk reaches the client before the next is written", async () => {
    const response = await fetch(`${streaming.url}/__raw-stream`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const arrived: { text: string; at: number }[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arrived.push({ text: decoder.decode(value), at: Date.now() });
    }

    // Three reads, one per write: nothing joined them on the way.
    expect(arrived.map((chunk) => chunk.text)).toEqual([
      "data: 1\n\n",
      "data: 2\n\n",
      "data: 3\n\n",
    ]);
    // And each was in the client's hands before the server wrote the next.
    expect(arrived[0]!.at).toBeLessThan(writtenAt[1]!);
    expect(arrived[1]!.at).toBeLessThan(writtenAt[2]!);
  });

  it("AC2 — close() waits for a hijacked response, preClose runs first, and since T81.4 an ended response's socket no longer holds it", async () => {
    const { app, url } = holding;
    const response = await fetch(`${url}/__raw-open`);
    const reader = response.body!.getReader();
    await reader.read();

    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
      order.push("closed");
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    // Still open: nothing forces an active connection shut, so a transport that
    // does not end its own responses holds the process until the grace period.
    expect(closed).toBe(false);
    expect(order).toEqual(["preClose"]);

    // What T81.1 found here: ending the response was not enough. The socket
    // was busy when close() swept the idle ones and a keep-alive socket
    // afterwards, and the server waited for the client to let go of it; this
    // test had to destroy the socket itself for close() to return. T81.4 looks
    // again while the server closes (`sweepIdleConnectionsWhileClosing`), so
    // the socket is closed as it comes to rest, with the client still holding
    // its end.
    release();
    await closing;
    expect(order).toEqual(["preClose", "response ended", "closed"]);
    await reader.cancel().catch(() => undefined);
  });
});
