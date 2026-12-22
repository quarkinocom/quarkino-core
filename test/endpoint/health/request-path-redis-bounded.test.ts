import net from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

/**
 * F-326 — GET /health/ready and the rest of the request path, against a Redis
 * that accepts the connection and never answers.
 *
 * A closed port is the easy case and the readiness probe already handles it
 * (`readiness-bounded.test.ts`). This is the hard one: the socket opens, nothing
 * is ever said, and a command queued on a connection built without a bound
 * waits for as long as the outage lasts. Two things on EVERY request wait on
 * Redis: the rate limiter (an `onRequest` hook) and the language header (the
 * locale config read in `onSend`).
 */

let silent: net.Server;
let url: string;
const sockets = new Set<net.Socket>();
beforeAll(async () => {
  silent = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  url = `redis://127.0.0.1:${(silent.address() as net.AddressInfo).port}`;
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => silent.close(resolve));
});

const original = process.env.REDIS_URL;
afterEach(() => {
  process.env.REDIS_URL = original;
  vi.resetModules();
});

/** What a request resolves to, or "hung" after `ms`. */
const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), ms))]);

describe("GET /health/ready — F-326: the language header does not wait on a Redis that is silent", () => {
  it("🔴 F-326: the locale config read gives up on the cache within the bound", async () => {
    process.env.REDIS_URL = url;
    vi.resetModules();
    const { getCachedLocaleConfig } = await import("../../../src/lib/cache/locale-cache.js");
    const started = Date.now();
    const answer = await within(getCachedLocaleConfig(), 4000);
    expect(answer, "the locale cache waited on Redis without a bound").toBeNull();
    expect(Date.now() - started).toBeLessThan(3000);
  }, 10_000);
});

describe("GET /health/ready — F-326: the rate limiter fails closed, and the probe is exempt", () => {
  async function appOnSilentRedis() {
    process.env.REDIS_URL = url;
    vi.resetModules();
    const { default: rateLimitPlugin } = await import("../../../src/plugins/rateLimit.plugin.js");
    const app = Fastify();
    app.decorate("config", { NODE_ENV: "production", RATE_LIMIT_MAX: 100 } as never);
    app.setErrorHandler((error, _request, reply) => {
      const e = error as { statusCode?: number; messageKey?: string };
      return reply.code(e.statusCode ?? 500).send({ key: e.messageKey ?? "error.internal" });
    });
    await app.register(rateLimitPlugin);
    app.get(
      "/health/ready",
      { config: { rateLimit: false }, schema: { response: { 200: { type: "object" } } } },
      async () => ({ status: "ok" }),
    );
    app.post(
      "/auth/otp/request",
      { schema: { response: { 200: { type: "object" } } } },
      async () => ({
        sent: true,
      }),
    );
    await app.ready();
    return app;
  }

  it("🔴 F-326: the readiness route answers within its bound, not held by the limiter", async () => {
    const app = await appOnSilentRedis();
    try {
      const started = Date.now();
      const res = await within(app.inject({ method: "GET", url: "/health/ready" }), 4000);
      expect(res, "the limiter held the probe on a Redis that never answers").not.toBe("hung");
      if (res === "hung") return;
      expect(res.statusCode).toBe(200);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await app.close();
    }
  }, 15_000);

  it("🔴 F-326: a limited route is refused 503 with its key, within the bound — never let through", async () => {
    const app = await appOnSilentRedis();
    try {
      const started = Date.now();
      const res = await within(app.inject({ method: "POST", url: "/auth/otp/request" }), 5000);
      expect(res, "the limiter held the request on a Redis that never answers").not.toBe("hung");
      if (res === "hung") return;
      // 200 here would be `skipOnError` back: sign-in and codes running with no limit.
      expect(res.statusCode).toBe(503);
      expect(res.json().key).toBe("common.temporarily_unavailable");
      expect(Date.now() - started).toBeLessThan(2500);
    } finally {
      await app.close();
    }
  }, 15_000);
});
