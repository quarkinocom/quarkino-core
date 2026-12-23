import { UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * The storage-migration queue against a real Redis (#158 C).
 *
 *   Q1. 🔴 a step asked for again after its job failed for good is queued again.
 *       BullMQ keeps a failed job (`removeOnFail`) and ignores an add under an
 *       id it still holds, so without clearing it the second request would be
 *       claimed and queue nothing.
 */
const {
  storageMigrationQueue: queue,
  enqueueStorageMigration,
  STORAGE_DELETE_SOURCE_JOB,
} = await import("../../src/lib/queue/queues.js");

beforeEach(async () => {
  await queue.obliterate({ force: true });
});
afterAll(async () => {
  await queue.obliterate({ force: true });
});

describe("storage-migration queue — Q1, asking again", () => {
  it("🔴 queues a delete step again after its job failed for good", async () => {
    await enqueueStorageMigration(STORAGE_DELETE_SOURCE_JOB, "m1");
    const worker = new Worker(
      queue.name,
      async () => {
        throw new UnrecoverableError("the store said no");
      },
      { connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }) },
    );
    await new Promise<void>((resolve) => worker.on("failed", () => resolve()));
    await worker.close();
    expect(await (await queue.getJob("delete-source-m1"))!.isFailed()).toBe(true);

    await enqueueStorageMigration(STORAGE_DELETE_SOURCE_JOB, "m1");

    const again = await queue.getJob("delete-source-m1");
    expect(await again!.getState()).toBe("waiting");
  });
});
