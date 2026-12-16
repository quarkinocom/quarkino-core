import { UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { asAdmin, asDeveloper } = await import("../../helpers/actors.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { linkCheckQueue: queue } = await import("../../../src/lib/queue/queues.js");

/**
 * The background queues at the desk (D9 of #1470), against real BullMQ queues:
 * what failed is whatever the queue says failed, and a double would only say
 * what this file told it to.
 *
 * Scenarios: docs/endpoints/scenarios/admin-system/GET_admin_system_queues.md,
 * GET_admin_system_queues_failed.md, POST_admin_system_queues_failed_retry.md
 */

const BASE = "/admin/system/queues";
const FAILED = `${BASE}/${queue.name}/failed`;
const SECRET = "a-private-sentence-in-the-data";

/** Put one job on the queue and let a worker fail it for good. */
async function fail(id: string) {
  await queue.add("check", { note: SECRET }, { jobId: id, attempts: 3 });
  const worker = new Worker(
    queue.name,
    async () => {
      throw new UnrecoverableError(
        "the site said no to maria@example.com\n    at somewhere (deep/in/a/stack.ts:1:1)",
      );
    },
    { connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }) },
  );
  await new Promise<void>((resolve) => worker.on("failed", () => resolve()));
  await worker.close();
}

let app: FastifyInstance;
let developer: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
beforeEach(async () => {
  // Another file's settings decide whether a write asks for a step-up.
  await resetDatabase();
  await queue.obliterate({ force: true });
  developer = (await asDeveloper(app)).cookie!;
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await app.close();
});

const get = (url: string, cookie = developer) =>
  app.inject({ method: "GET", url, headers: cookie ? { cookie } : {} });
const retry = (id: string, cookie = developer) =>
  app.inject({ method: "POST", url: `${FAILED}/${id}/retry`, headers: cookie ? { cookie } : {} });
const retries = (jobId: string) =>
  prisma.auditLog.findMany({
    where: { action: "queue.job_retried", metadata: { path: ["jobId"], equals: jobId } },
  });

/** A guest, an ordinary admin and a super_admin: none of them the developer. */
async function refused(ask: (cookie: string) => ReturnType<typeof get>) {
  const admin = await asAdmin(app, ["settings:manage"]);
  const superAdmin = await asAdmin(app);
  const answers = [];
  for (const cookie of ["", admin.cookie, superAdmin.cookie]) {
    answers.push((await ask(cookie)).statusCode);
  }
  expect(answers).toEqual([401, 403, 403]);
}

describe("GET /admin/system/queues", () => {
  it("S1 names every queue a unit has a worker for, and counts what is on each", async () => {
    await fail("dead-1");
    await queue.add("check", { note: SECRET }, { jobId: "next" });
    const res = await get(BASE);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const { queues } = res.json();
    const expected = app.moduleSelection.units.flatMap((unit) =>
      unit.workers.map((worker) => `${worker.queue} of ${unit.id}`),
    );
    expect(
      queues.map((row: { name: string; owner: string }) => `${row.name} of ${row.owner}`).sort(),
    ).toEqual([...expected].sort());
    expect(expected.length).toBeGreaterThan(10);
    expect(queues.find((row: { name: string }) => row.name === queue.name)).toMatchObject({
      paused: false,
      counts: { waiting: 1, active: 0, delayed: 0, failed: 1 },
      oldestWaitingAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(res.body).not.toContain(SECRET);
  });

  it("S2 is the developer's only", () => refused((cookie) => get(BASE, cookie)));
});

describe("GET /admin/system/queues/{queue}/failed", () => {
  it("S1 S2 pages the failed jobs, newest first, without their data or stack", async () => {
    await fail("older");
    await fail("newer");
    const first = await get(`${FAILED}?pageSize=1`);
    expect(first.statusCode, first.body.slice(0, 300)).toBe(200);
    expect(first.json()).toEqual({
      jobs: [
        {
          id: "newer",
          name: "check",
          attempts: 1,
          error: "the site said no to m***@example.com",
          createdAt: expect.stringMatching(/Z$/),
          failedAt: expect.stringMatching(/Z$/),
        },
      ],
      total: 2,
      page: 1,
      pageSize: 1,
    });
    const second = await get(`${FAILED}?pageSize=1&page=2`);
    expect(second.json().jobs.map((job: { id: string }) => job.id)).toEqual(["older"]);
    expect(first.body + second.body).not.toContain(SECRET);
    expect(first.body + second.body).not.toContain("stack.ts");
  });

  it("S3 S4 refuses a queue nobody consumes and a query it does not take", async () => {
    const none = await get(`${BASE}/no-such-queue/failed`);
    expect(none.statusCode).toBe(404);
    expect(none.json().error).toMatchObject({ key: "system.queue_not_found" });
    expect((await get(`${FAILED}?pageSize=101`)).statusCode).toBe(400);
    expect((await get(`${FAILED}?status=failed`)).statusCode).toBe(400);
  });

  it("S5 is the developer's only", () => refused((cookie) => get(FAILED, cookie)));
});

describe("POST /admin/system/queues/{queue}/failed/{jobId}/retry", () => {
  it("S1 S2 S3 puts the job back once, and says so in the audit log once", async () => {
    await fail("dead-1");
    const res = await retry("dead-1");
    expect(res.statusCode, res.body.slice(0, 300)).toBe(202);
    expect(res.json().job).toMatchObject({
      id: "dead-1",
      attempts: 1,
      error: "the site said no to m***@example.com",
    });
    const job = await queue.getJob("dead-1");
    expect(await job!.getState()).toBe("waiting");
    expect(job!.data).toEqual({ note: SECRET });
    expect((await get(FAILED)).json().total).toBe(0);

    const again = await retry("dead-1");
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ key: "system.job_not_failed" });
    const entries = await retries("dead-1");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      targetType: "queue",
      targetId: queue.name,
      metadata: { jobId: "dead-1", jobName: "check", attempts: 1 },
    });
    expect(JSON.stringify(entries)).not.toContain(SECRET);
  });

  it("S4 S5 refuses a job or a queue that is none", async () => {
    const job = await retry("no-such-job");
    expect(job.statusCode).toBe(404);
    expect(job.json().error).toMatchObject({ key: "system.job_not_found" });
    const other = await app.inject({
      method: "POST",
      url: `${BASE}/no-such-queue/failed/x/retry`,
      headers: { cookie: developer },
    });
    expect(other.statusCode).toBe(404);
    expect(other.json().error).toMatchObject({ key: "system.queue_not_found" });
    expect((await retry("x".repeat(257))).statusCode).toBe(400);
  });

  it("S6 is the developer's only", async () => {
    await fail("untouched");
    await refused((cookie) => retry("untouched", cookie));
    expect(await (await queue.getJob("untouched"))!.isFailed()).toBe(true);
    expect(await retries("untouched")).toEqual([]);
  });
});
