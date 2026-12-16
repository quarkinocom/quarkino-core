import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { ModuleChoice } from "../../src/modules/selection.js";

/**
 * The job schedulers of a module the build no longer contains (#1283).
 *
 * The worker records the schedulers it installs from module manifests, and
 * whatever the record holds that no enabled module declares any more is
 * removed, from Redis and from the record: at the worker's start and by
 * `quarkino upgrade`. On the suite's own Redis, since a scheduler is state
 * there. BullMQ's `Worker` is a stand-in, as in `worker-start.test.ts`, so no
 * job runs; `unscheduleJob` passes through unless a case makes Redis fail.
 */

const redis = vi.hoisted(() => ({ down: false }));

vi.mock("bullmq", async (importOriginal) => {
  const original = await importOriginal<typeof import("bullmq")>();
  class Worker {
    readonly name: string;
    constructor(
      name: string,
      _processor: unknown,
      options?: { connection?: { disconnect?: () => void } },
    ) {
      this.name = name;
      options?.connection?.disconnect?.();
    }
    on() {
      return this;
    }
    async close() {}
  }
  return { ...original, Worker };
});

vi.mock("../../src/lib/queue/queues.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/lib/queue/queues.js")>();
  return {
    ...original,
    unscheduleJob: async (queue: string, key: string) => {
      if (redis.down) throw new Error("connect ECONNREFUSED 127.0.0.1:6379");
      return original.unscheduleJob(queue, key);
    },
  };
});

vi.mock("dotenv/config", () => ({}));

const { startWorker } = await import("../../src/worker/start.js");
const { FIRST_PARTY_MODULES } = await import("../../src/modules/index.js");
const { removeUndeclaredSchedulers } = await import("../../src/data/installed-schedulers.js");
const { bootstrapInstance } = await import("../../src/data/bootstrap/bootstrap.js");
const { inFirstParty } = await import("../helpers/composition.js");
const { SAMPLE_QUEUE, sampleModule } = await import("../fixtures/modules/sample/module.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cli } = await import("../helpers/cli.js");

const FIRST_PARTY = FIRST_PARTY_MODULES.map((module) => module.id);
const quiet = { info: () => {}, warn: () => {} };

/** The suite's own Redis, as `worker-start.test.ts` reads it. */
const connection = () => new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });

/** A release that renames the sample's scheduler: the same module, the key changed. */
const RENAMED = "sample-sweep-v2";
const sampleRenamed = {
  ...sampleModule,
  schedules: [
    {
      ...sampleModule.schedules[0]!,
      key: RENAMED,
      async install() {
        const queue = new Queue(SAMPLE_QUEUE, { connection: connection() });
        try {
          await queue.upsertJobScheduler(RENAMED, { every: 60 * 60 * 1000 }, { name: "sweep" });
        } finally {
          await queue.close();
        }
      },
    },
  ],
};

const readers = new Map<string, Queue>();
function reader(name: string): Queue {
  let queue = readers.get(name);
  if (!queue) {
    queue = new Queue(name, { connection: connection() });
    readers.set(name, queue);
  }
  return queue;
}

const scheduled = async (queue: string, key: string) =>
  Boolean(await reader(queue).getJobScheduler(key));

/** The record, as `queue/key module`. */
const recorded = async () =>
  (await prisma.installedScheduler.findMany({ orderBy: [{ queue: "asc" }, { key: "asc" }] })).map(
    (row) => `${row.queue}/${row.key} ${row.module}`,
  );

async function runWorker(modules: ModuleChoice) {
  await (await startWorker({ modules, log: quiet })).close();
}

const upgrade = () =>
  cli(["upgrade", "--json"], {
    env: { ...process.env, QUARKINO_VERSION: "9.9.1" },
    client: prisma,
    modules: FIRST_PARTY,
  });

beforeAll(async () => {
  await resetDatabase();
  // Installed in a composition, as `quarkino install` installs an instance.
  const installed = await inFirstParty(() =>
    bootstrapInstance(
      prisma,
      { owner: { email: "owner@schedulers.example.test" } },
      { modules: "all" },
    ),
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
}, 120_000);

beforeEach(async () => {
  redis.down = false;
  await prisma.installedScheduler.deleteMany();
  // Each upgrade starts from the bootstrap version, so none of them is a restart.
  await prisma.instanceUpgrade.deleteMany();
  await reader(SAMPLE_QUEUE).obliterate({ force: true });
  await reader("report-run").removeJobScheduler("report:runtime-1");
});

afterAll(async () => {
  await reader(SAMPLE_QUEUE).obliterate({ force: true });
  await reader("report-run").removeJobScheduler("report:runtime-1");
  for (const queue of readers.values()) await queue.close();
});

describe("the record of what the worker installed (#1283)", () => {
  it("holds every schedule an enabled unit declares, under that unit", async () => {
    const handle = await startWorker({ modules: [...FIRST_PARTY, sampleModule], log: quiet });
    const declared = handle.selection.units.flatMap((unit) =>
      unit.schedules.map((schedule) => `${schedule.queue}/${schedule.key} ${unit.id}`),
    );
    await handle.close();
    expect(await recorded()).toEqual([...declared].sort());
    expect(await recorded()).toEqual(
      expect.arrayContaining([
        `${SAMPLE_QUEUE}/sample-sweep sample`,
        "reservation-release/reservation-release commerce",
        "security-retention/security-retention kernel",
      ]),
    );
  });

  it("is written again by a second start, without a duplicate or an error", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    const first = await recorded();
    await runWorker([...FIRST_PARTY, sampleModule]);
    expect(await recorded()).toEqual(first);
  });
});

describe("a module gone from the build (AC1)", () => {
  it("loses its scheduler when the upgrade runs, from Redis and from the record", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    expect(await scheduled(SAMPLE_QUEUE, "sample-sweep")).toBe(true);

    const run = await upgrade();
    expect(run.code, run.stderr.join("\n")).toBe(0);
    expect(run.json().result).toMatchObject({
      status: "completed",
      schedulersRemoved: [{ queue: SAMPLE_QUEUE, key: "sample-sweep", module: "sample" }],
    });
    expect(run.stderr).toContain(
      `✓ removed the job scheduler ${SAMPLE_QUEUE}/sample-sweep, which sample declared and this build does not`,
    );
    expect(await scheduled(SAMPLE_QUEUE, "sample-sweep")).toBe(false);
    expect(await recorded()).not.toContain(`${SAMPLE_QUEUE}/sample-sweep sample`);
  }, 120_000);

  it("loses it at the worker's next start too", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    await runWorker(FIRST_PARTY);
    expect(await scheduled(SAMPLE_QUEUE, "sample-sweep")).toBe(false);
    expect((await recorded()).filter((row) => row.startsWith(`${SAMPLE_QUEUE}/`))).toEqual([]);
  });
});

describe("a release that renames a scheduler key (AC2)", () => {
  it("removes the old key and installs the new one", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    await runWorker([...FIRST_PARTY, sampleRenamed]);
    expect(await scheduled(SAMPLE_QUEUE, "sample-sweep")).toBe(false);
    expect(await scheduled(SAMPLE_QUEUE, RENAMED)).toBe(true);
    expect((await recorded()).filter((row) => row.startsWith(`${SAMPLE_QUEUE}/`))).toEqual([
      `${SAMPLE_QUEUE}/${RENAMED} sample`,
    ]);
  });
});

describe("a scheduler created at runtime (AC3)", () => {
  it("is never removed: it is not in the record", async () => {
    await reader("report-run").upsertJobScheduler(
      "report:runtime-1",
      { every: 24 * 60 * 60 * 1000 },
      { name: "run" },
    );
    await reader(SAMPLE_QUEUE).upsertJobScheduler(
      "sample-runtime",
      { every: 60 * 60 * 1000 },
      { name: "run" },
    );
    await runWorker([...FIRST_PARTY, sampleModule]);
    await runWorker(FIRST_PARTY);
    const run = await upgrade();
    expect(run.code, run.stderr.join("\n")).toBe(0);
    expect(await scheduled("report-run", "report:runtime-1")).toBe(true);
    expect(await scheduled(SAMPLE_QUEUE, "sample-runtime")).toBe(true);
  }, 120_000);
});

describe("the record and Redis disagreeing (AC4)", () => {
  it("does not fail the upgrade: the row goes, and the output says Redis no longer had it", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    await reader(SAMPLE_QUEUE).removeJobScheduler("sample-sweep");

    const run = await upgrade();
    expect(run.code, run.stderr.join("\n")).toBe(0);
    expect(run.stderr).toContain(
      `✓ removed the job scheduler ${SAMPLE_QUEUE}/sample-sweep, which sample declared and this build does not (Redis no longer had it)`,
    );
    expect(await recorded()).not.toContain(`${SAMPLE_QUEUE}/sample-sweep sample`);
  }, 120_000);

  it("reports what Redis still had, and what it had not", async () => {
    await prisma.installedScheduler.createMany({
      data: [
        { queue: SAMPLE_QUEUE, key: "gone-by-hand", module: "sample" },
        { queue: SAMPLE_QUEUE, key: "still-there", module: "sample" },
      ],
    });
    await reader(SAMPLE_QUEUE).upsertJobScheduler("still-there", { every: 60_000 }, { name: "x" });
    const removed = await removeUndeclaredSchedulers(prisma, []);
    expect(removed).toEqual([
      { queue: SAMPLE_QUEUE, key: "gone-by-hand", module: "sample", wasScheduled: false },
      { queue: SAMPLE_QUEUE, key: "still-there", module: "sample", wasScheduled: true },
    ]);
    expect(await scheduled(SAMPLE_QUEUE, "still-there")).toBe(false);
    expect(await recorded()).toEqual([]);
  });
});

describe("Redis failing while the upgrade removes them", () => {
  it("warns, succeeds, and leaves the record for the worker to finish", async () => {
    await runWorker([...FIRST_PARTY, sampleModule]);
    redis.down = true;
    const run = await upgrade();
    redis.down = false;
    expect(run.code, run.stderr.join("\n")).toBe(0);
    expect(run.json().result).toMatchObject({ status: "completed", schedulersRemoved: [] });
    expect(run.stderr.join("\n")).toMatch(
      /⚠ The job schedulers no module declares were not removed: connect ECONNREFUSED .*\. The worker removes them when it starts\./,
    );
    expect(await recorded()).toContain(`${SAMPLE_QUEUE}/sample-sweep sample`);

    await runWorker(FIRST_PARTY);
    expect(await scheduled(SAMPLE_QUEUE, "sample-sweep")).toBe(false);
    expect(await recorded()).not.toContain(`${SAMPLE_QUEUE}/sample-sweep sample`);
  }, 120_000);
});
