import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

/**
 * GET /health — the limiter on the REAL Redis store, Redis up (F-326).
 *
 * Under NODE_ENV=test the limiter uses the memory store, so nothing else runs
 * the wrapped Redis store while Redis answers. A wrapper that dropped a script's
 * reply would pass every other limiter test and break production.
 */
const original = process.env.REDIS_URL;
afterEach(() => {
  process.env.REDIS_URL = original;
  vi.resetModules();
});

describe("GET /health — the limiter on the Redis store counts, and refuses past the limit", () => {
  it("counts down x-ratelimit-remaining, then answers 429 with the registered body", async () => {
    process.env.REDIS_URL = original ?? "redis://localhost:6398";
    vi.resetModules();
    const { default: rateLimitPlugin } = await import("../../../src/plugins/rateLimit.plugin.js");
    const app = Fastify();
    app.decorate("config", { NODE_ENV: "production", RATE_LIMIT_MAX: 3 } as never);
    app.setErrorHandler((error, _request, reply) => {
      const e = error as { statusCode?: number; code?: string };
      return reply.code(e.statusCode ?? 500).send({ code: e.code });
    });
    await app.register(rateLimitPlugin);
    app.get("/ping", { schema: { response: { 200: { type: "object" } } } }, async () => ({}));
    await app.ready();
    const remoteAddress = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
    try {
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await app.inject({ method: "GET", url: "/ping", remoteAddress });
        expect(res.statusCode).toBe(200);
        expect(res.headers["x-ratelimit-limit"]).toBe("3");
        seen.push(String(res.headers["x-ratelimit-remaining"]));
      }
      expect(seen).toEqual(["2", "1", "0"]);
      const refused = await app.inject({ method: "GET", url: "/ping", remoteAddress });
      expect(refused.statusCode).toBe(429);
      expect(refused.json().code).toBe("RATE_LIMITED");
    } finally {
      await app.close();
    }
  }, 15_000);
});
