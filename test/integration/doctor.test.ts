import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { cli } from "../helpers/cli.js";

const { domainEventQueue } = await import("../../src/lib/queue/queues.js");
const { QueueName } = await import("../../src/lib/queue/queue-names.js");
const { DELIVER_JOB } = await import("../../src/services/events/dispatch.js");
const { readQueues } = await import("../../src/cli/doctor.js");

/**
 * `quarkino doctor` against this worker's own Postgres and Redis: that the
 * real probes are the ones it asks. Its judgement of each fact is
 * `test/unit/doctor.test.ts`.
 */

beforeEach(async () => {
  await domainEventQueue.obliterate({ force: true });
});
afterAll(async () => {
  await domainEventQueue.obliterate({ force: true });
});

interface Check {
  check: string;
  status: string;
  message: string;
}

describe("quarkino doctor, against real servers", () => {
  it("reads every queue of the build, and reports a job a worker failed", async () => {
    const before = await cli(["doctor", "--json"]);
    const first = before.json() as { result: { checks: Check[] } };
    const of = (doc: typeof first, name: string) =>
      doc.result.checks.find((check) => check.check === name)!;
    expect(of(first, "postgres").status).toBe("ok");
    expect(of(first, "redis").status).toBe("ok");
    // Another file's jobs may be waiting in this worker's Redis, so the worker
    // check's verdict is not this test's; that every queue was read is.
    expect(of(first, "worker").status).not.toBe("skipped");
    const queues = await readQueues(process.env.REDIS_URL!);
    expect(queues.map((queue) => queue.name)).toEqual(Object.values(QueueName).sort());
    expect(queues.find((queue) => queue.name === QueueName.DomainEvents)).toMatchObject({
      waiting: 0,
      failed: 0,
      oldestWaitingMs: null,
    });
    expect(of(first, "failed jobs").message).not.toContain("domain-events");

    await domainEventQueue.add(DELIVER_JOB, {}, { jobId: "d1", attempts: 1, removeOnFail: false });
    const worker = new Worker(
      QueueName.DomainEvents,
      async () => {
        throw new Error("the handler threw");
      },
      { connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }) },
    );
    await new Promise<void>((resolve) => worker.on("failed", () => resolve()));
    await worker.close();

    const after = await cli(["doctor", "--json"]);
    const second = after.json() as typeof first;
    expect(of(second, "failed jobs")).toMatchObject({ status: "warn" });
    expect(of(second, "failed jobs").message).toContain("domain-events: 1");
    // A warning is not a failure: the exit code is the schema's to decide here.
    expect(after.code).toBe(before.code);
  });
});
