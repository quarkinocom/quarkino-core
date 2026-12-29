import type { FastifyReply, FastifyRequest } from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  linkCheckQueue,
  mediaRegenerationQueue,
  mediaScanQueue,
  scheduleLinkCheck,
  scheduleMediaScan,
  scheduleStaleScanSweep,
  STALE_SCAN_SWEEP_JOB,
} from "../../src/lib/queue/queues.js";
import { processMediaRegeneration } from "../../src/lib/queue/workers/media-regeneration.worker.js";
import { regenerationStatus } from "../../src/services/media/regeneration-status.js";
import { postUploadPolicyRegeneration } from "../../src/controllers/media/upload-policy.controller.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { requeueStalePendingScans } from "../../src/services/media/scan/scan.service.js";
import { processMediaScan } from "../../src/lib/queue/workers/media-scan.worker.js";
import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../../src/lib/queue/connection.js";
import { QueueName } from "../../src/lib/queue/queue-names.js";

/**
 * The three producers whose job ids BullMQ refused (F-196, F-197, F-198), run
 * against a real queue on a real Redis.
 *
 * Every earlier test of them mocked `src/lib/queue/queues.js`, so a `vi.fn()`
 * took the refused id and BullMQ's own validation never ran: the link check,
 * a policy's regeneration and the virus scan had never been queued once. This
 * file mocks nothing; `test/setup/per-worker-env.ts` points it at a test
 * logical database of Redis, never the app's.
 *
 * Scenarios:
 *   Q1. a link check is queued, once per run however often it is asked for;
 *   Q2. a policy's regeneration is queued from its endpoint's handler, once
 *       per policy;
 *   Q3. a scan is queued, once per asset;
 *   Q4. the stale-scan pass queues the scan of an asset that has waited, and
 *       leaves a fresh one, a settled one, and everything while scanning is off;
 *   Q5. the pass is installed as a scheduler on the scan queue, and the scan
 *       worker runs it by name instead of treating it as a scan.
 */

const queues = [linkCheckQueue, mediaRegenerationQueue, mediaScanQueue];

async function waiting(queue: (typeof queues)[number]) {
  return queue.getJobs(["wait", "delayed", "prioritized"]);
}

async function enableScanning(on: boolean) {
  await prisma.setting.upsert({
    where: { key: "media_scan_enabled" },
    update: { value: on },
    create: {
      key: "media_scan_enabled",
      group: "media",
      label: "Scan uploaded files for malware before serving them",
      type: "BOOLEAN",
      value: on,
      isPublic: false,
    },
  });
}

let seq = 0;
async function asset(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.asset.create({
    data: {
      kind: "RAW",
      storageKey: `media/queue-ids-${seq}-${Math.random()}.bin`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      originalName: "report.pdf",
      checksum: `sum-${seq}-${Math.random()}`,
      ...overrides,
    },
  });
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeEach(async () => {
  await resetDatabase();
  for (const queue of queues) await queue.obliterate({ force: true });
});

afterAll(async () => {
  for (const queue of queues) await queue.obliterate({ force: true });
  await resetDatabase();
});

describe("Q1 F-196: the link check", () => {
  it("is queued, and a second ask for the same run is the same job", async () => {
    await scheduleLinkCheck("run-1");
    await scheduleLinkCheck("run-1");

    const jobs = await waiting(linkCheckQueue);
    expect(jobs.map((job) => job.id)).toEqual(["link-check-run-1"]);
    expect(jobs[0]!.data).toEqual({ runId: "run-1" });
  });
});

describe("Q2 F-197: a policy's regeneration", () => {
  async function rebuild() {
    const policy = await prisma.uploadPolicy.create({
      data: { key: `policy_${Date.now()}`, name: "Passports", maxBytes: 5_242_880 },
    });
    let status = 0;
    const reply = {
      code(value: number) {
        status = value;
        return this;
      },
      send(body: unknown) {
        return body;
      },
    } as unknown as FastifyReply;
    const request = {
      params: { id: policy.id },
      user: { userId: "actor-1" },
      adminUser: { id: "actor-1", organization: { id: ROOT_ORGANIZATION_ID }, grants: [] },
      headers: {},
      query: {},
    } as unknown as FastifyRequest<{ Params: { id: string } }>;

    return {
      policyId: policy.id,
      press: async () => {
        await postUploadPolicyRegeneration(request, reply);
        expect(status).toBe(202);
      },
    };
  }
  const waitingFor = async () =>
    (await waiting(mediaRegenerationQueue)).map((job) => job.data.policyId);

  it("is queued by the endpoint's handler, once per policy", async () => {
    const { policyId, press } = await rebuild();
    await press();
    await press();
    expect(await waitingFor()).toEqual([policyId]);
  });

  it("🔴 #349: asked for again after it finished, it runs again", async () => {
    const { policyId, press } = await rebuild();
    // No processor: the test takes the job and ends it, as a worker does.
    const worker = new Worker(mediaRegenerationQueue.name, null, {
      connection: { url: process.env.REDIS_URL!, maxRetriesPerRequest: null },
    });
    try {
      await press();
      const first = (await worker.getNextJob("token"))!;
      expect(first.data.policyId).toBe(policyId);

      // Pressed twice while it runs: one more pass, for a rule changed since.
      await press();
      await press();
      expect(await waitingFor()).toEqual([]);
      await first.moveToCompleted(null, "token", false);
      expect(await waitingFor()).toEqual([policyId]);

      const second = (await worker.getNextJob("token"))!;
      await second.moveToCompleted(null, "token", false);
      expect(await waitingFor()).toEqual([]);
      await press();
      expect(await waitingFor()).toEqual([policyId]);
    } finally {
      await worker.close();
    }
  });
});

describe("#349: how a policy's rebuild stands is read off the queue", () => {
  it("🔴 none, queued, running, done with its counts, failed; and never another policy's", async () => {
    const add = (policyId: string) =>
      mediaRegenerationQueue.add("regenerate", { policyId }, { attempts: 1 });
    const worker = new Worker(mediaRegenerationQueue.name, null, {
      connection: { url: process.env.REDIS_URL!, maxRetriesPerRequest: null },
    });
    try {
      expect(await regenerationStatus("p1")).toBeNull();
      await add("p1");
      expect(await regenerationStatus("p1")).toMatchObject({
        status: "queued",
        startedAt: null,
        finishedAt: null,
        counts: null,
      });
      expect(await regenerationStatus("p2")).toBeNull();

      const first = (await worker.getNextJob("token"))!;
      const running = await regenerationStatus("p1");
      expect(running).toMatchObject({ status: "running", finishedAt: null, counts: null });
      expect(running!.startedAt).not.toBeNull();

      // What the worker answers is what the queue keeps: a policy with no file yet.
      const { id: policyId } = await prisma.uploadPolicy.create({
        data: { key: `policy_${Date.now()}`, name: "Passports", maxBytes: 5_242_880 },
      });
      const counts = await processMediaRegeneration({ data: { policyId } } as never);
      expect(counts).toEqual({ processed: 0, skipped: 0, failed: 0 });
      await first.moveToCompleted(counts, "token", false);
      const done = await regenerationStatus("p1");
      expect(done).toMatchObject({ status: "done", counts });
      expect(done!.finishedAt).not.toBeNull();

      await new Promise((resolve) => setTimeout(resolve, 5));
      await add("p1");
      const second = (await worker.getNextJob("token"))!;
      await second.moveToFailed(new Error("no storage"), "token", false);
      expect(await regenerationStatus("p1")).toMatchObject({ status: "failed", counts: null });
    } finally {
      await worker.close();
    }
  });
});

describe("Q3 F-198: a scan", () => {
  it("is queued, once per asset", async () => {
    await scheduleMediaScan("asset-1");
    await scheduleMediaScan("asset-1");

    const jobs = await waiting(mediaScanQueue);
    expect(jobs.map((job) => job.id)).toEqual(["scan-asset-1"]);
  });

  it("🔴 is queued again after one that failed for good, whose job is kept", async () => {
    await mediaScanQueue.add(
      "scan",
      { assetId: "asset-2" },
      { jobId: "scan-asset-2", attempts: 1 },
    );
    const worker = new Worker(QueueName.MediaScan, () => Promise.reject(new Error("no verdict")), {
      connection: createRedisConnection()!,
    });
    try {
      await vi.waitFor(async () => expect(await mediaScanQueue.getFailedCount()).toBe(1), {
        timeout: 10_000,
      });
    } finally {
      await worker.close();
    }
    await scheduleMediaScan("asset-2");
    expect((await waiting(mediaScanQueue)).map((job) => job.id)).toEqual(["scan-asset-2"]);
  });
});

describe("Q4 F-198: the scans that never ran are queued again", () => {
  it("queues an asset that has waited, and leaves fresh and settled ones alone", async () => {
    await enableScanning(true);
    const stale = await asset({ scanStatus: "PENDING", createdAt: minutesAgo(60) });
    await asset({ scanStatus: "PENDING", createdAt: minutesAgo(1) });
    await asset({ scanStatus: "CLEAN", createdAt: minutesAgo(60) });
    await asset({ scanStatus: "SKIPPED", createdAt: minutesAgo(60) });

    expect(await requeueStalePendingScans()).toBe(1);

    const jobs = await waiting(mediaScanQueue);
    expect(jobs.map((job) => job.id)).toEqual([`scan-${stale.id}`]);
  });

  it("asks again without a second job while the first still waits", async () => {
    await enableScanning(true);
    const stale = await asset({ scanStatus: "PENDING", createdAt: minutesAgo(60) });
    await scheduleMediaScan(stale.id);

    await requeueStalePendingScans();

    expect((await waiting(mediaScanQueue)).map((job) => job.id)).toEqual([`scan-${stale.id}`]);
  });

  it("does nothing while scanning is off: what was never scanned stays withheld", async () => {
    await enableScanning(false);
    await asset({ scanStatus: "PENDING", createdAt: minutesAgo(60) });

    expect(await requeueStalePendingScans()).toBe(0);
    expect(await waiting(mediaScanQueue)).toEqual([]);
  });
});

describe("Q5 F-198: the pass runs on its own", () => {
  it("is installed as a scheduler on the scan queue", async () => {
    await scheduleStaleScanSweep(60 * 60 * 1000);

    const schedulers = await mediaScanQueue.getJobSchedulers();
    expect(schedulers.map((scheduler) => scheduler.key)).toEqual(["media-scan-requeue"]);
    // The job it enqueues is the one the scan worker runs as the sweep.
    expect(schedulers.map((scheduler) => scheduler.name)).toEqual([STALE_SCAN_SWEEP_JOB]);
  });

  it("is run by the scan worker by its name, not scanned as an asset", async () => {
    await enableScanning(true);
    const stale = await asset({ scanStatus: "PENDING", createdAt: minutesAgo(60) });

    await processMediaScan({ name: STALE_SCAN_SWEEP_JOB, data: {} } as unknown as Job<{
      assetId: string;
    }>);

    expect((await waiting(mediaScanQueue)).map((job) => job.id)).toEqual([`scan-${stale.id}`]);
  });
});
