import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-329: a queue's failed jobs and the retry wait on a Redis connection that
 * never answers. The queues are replaced by ones whose every call stays pending,
 * which is what a connection to a Redis that is away does.
 */
const never = <T>() => new Promise<T>(() => {});
const silent = vi.hoisted(() => ({ on: false }));
vi.mock("../../../src/lib/queue/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/lib/queue/queues.js")>();
  return {
    ...actual,
    queueNamed: (name: string) =>
      silent.on
        ? ({
            name,
            getFailed: () => never(),
            getFailedCount: () => never(),
            getJob: () => never(),
            getJobCounts: () => never(),
            isPaused: () => never(),
            getJobs: () => never(),
          } as never)
        : actual.queueNamed(name),
  };
});

const { buildApp } = await import("../../../src/app.js");
const { asDeveloper } = await import("../../helpers/actors.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { linkCheckQueue: queue } = await import("../../../src/lib/queue/queues.js");

let app: FastifyInstance;
let developer: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
beforeEach(async () => {
  await resetDatabase();
  developer = (await asDeveloper(app)).cookie!;
  silent.on = true;
});
afterAll(async () => {
  silent.on = false;
  await app.close();
});

const BASE = "/admin/system/queues";
const ask = async (method: "GET" | "POST", url: string) => {
  const started = Date.now();
  const res = await Promise.race([
    app.inject({ method, url, headers: { cookie: developer } }),
    new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 8000)),
  ]);
  return { res, ms: Date.now() - started };
};

describe("GET /admin/system/queues/{queue}/failed — F-329: Redis does not answer", () => {
  it("🔴 F-329: answers 503 system.queues_unavailable within the bound", async () => {
    const { res, ms } = await ask("GET", `${BASE}/${queue.name}/failed`);
    expect(res, "the failed jobs waited on Redis without a bound").not.toBe("hung");
    if (res === "hung") return;
    expect(res.statusCode).toBe(503);
    expect(res.json().error.key).toBe("system.queues_unavailable");
    expect(ms).toBeLessThan(5000);
  }, 15_000);
});

describe("POST /admin/system/queues/{queue}/failed/{id}/retry — F-329: Redis does not answer", () => {
  it("🔴 F-329: answers 503 system.queues_unavailable within the bound", async () => {
    const { res, ms } = await ask("POST", `${BASE}/${queue.name}/failed/some-job/retry`);
    expect(res, "the retry waited on Redis without a bound").not.toBe("hung");
    if (res === "hung") return;
    expect(res.statusCode).toBe(503);
    expect(res.json().error.key).toBe("system.queues_unavailable");
    // Nothing was retried, so nothing is on the audit trail.
    expect(await prisma.auditLog.count({ where: { action: "queue.job_retried" } })).toBe(0);
    expect(ms).toBeLessThan(5000);
  }, 15_000);
});
