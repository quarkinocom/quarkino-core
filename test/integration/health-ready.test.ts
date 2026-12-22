import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Control the Redis probe without a live Redis: the readiness service pings the
// connection this factory returns.
const mockRedis = vi.hoisted(() => ({ ping: vi.fn() }));
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => mockRedis }));

// Object storage is a memory fake: the readiness answer includes its probe
// (#158), and no test reaches a real bucket.
const store = vi.hoisted(() => ({ down: false, objects: new Map<string, Buffer>() }));
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const { memoryStorage } = await import("../helpers/storage.js");
  const fake = memoryStorage("health", store.objects);
  const flaky = {
    ...fake,
    headObject: (key: string) =>
      store.down ? Promise.reject(new Error("bucket unreachable")) : fake.headObject(key),
    put: (input: Parameters<typeof fake.put>[0]) =>
      store.down ? Promise.reject(new Error("bucket unreachable")) : fake.put(input),
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: () => flaky,
    storageForTarget: () => flaky,
    rawStorageFor: () => flaky,
  };
});

const { buildApp } = await import("../../src/app.js");
const { resetStorageProbe } = await import("../../src/services/health/storage-probe.js");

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
    store.down = false;
    store.objects.clear();
    resetStorageProbe();
  });

  it("returns 200 with db + redis true when both respond", async () => {
    mockRedis.ping.mockResolvedValue("PONG");
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", db: true, redis: true, storage: true });
  });

  it("🔴 reports storage false when the bucket is down, and stays ready (#158)", async () => {
    // Reported, not required: an API whose bucket is down still serves every
    // request that does not touch a file.
    mockRedis.ping.mockResolvedValue("PONG");
    store.down = true;
    const res = await app.inject({ method: "GET", url: "/health/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", db: true, redis: true, storage: false });
    expect(res.body).not.toMatch(/unreachable/);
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
