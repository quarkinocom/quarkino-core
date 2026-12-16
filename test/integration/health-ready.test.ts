import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Control the Redis probe without a live Redis: the readiness service pings the
// connection this factory returns.
const mockRedis = vi.hoisted(() => ({ ping: vi.fn() }));
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => mockRedis }));

const { buildApp } = await import("../../src/app.js");

// T9.1 — readiness probe (DB + Redis) vs cheap liveness.

describe("readiness probe (T9.1)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 with db + redis true when both respond", async () => {
    mockRedis.ping.mockResolvedValue("PONG");
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", db: true, redis: true });
  });

  it("returns 503 naming the failed dependency when Redis is down", async () => {
    mockRedis.ping.mockRejectedValue(new Error("ECONNREFUSED"));
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: "unavailable", db: true, redis: false });
    // No connection detail / stack leaks.
    expect(res.body).not.toMatch(/ECONNREFUSED/);
  });

  it("keeps /health as a cheap liveness check (never touches Redis)", async () => {
    mockRedis.ping.mockRejectedValue(new Error("down"));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    expect(mockRedis.ping).not.toHaveBeenCalled();
  });

  it("is tokenless", async () => {
    mockRedis.ping.mockResolvedValue("PONG");
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});
