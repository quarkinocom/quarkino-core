import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { buildInfo } from "../../src/version.js";

/**
 * The worker process starts what its modules declare, and removes what the
 * modules that are off left behind in Redis (M70 T70.5).
 *
 * BullMQ's `Worker` is replaced by a stand-in that records the queue it was
 * built for and whether it was closed, so no job is ever consumed here. Its
 * `Queue` is the real one, on the suite's own Redis logical database: a job
 * scheduler is state in Redis, and "absent after" is only worth asserting
 * against the store that would keep it.
 */

interface FakeWorker {
  readonly name: string;
  closed: boolean;
}

const fakes = vi.hoisted(() => ({ started: [] as FakeWorker[] }));

vi.mock("bullmq", async (importOriginal) => {
  const original = await importOriginal<typeof import("bullmq")>();
  class Worker implements FakeWorker {
    readonly name: string;
    closed = false;
    constructor(
      name: string,
      _processor: unknown,
      options?: { connection?: { disconnect?: () => void } },
    ) {
      this.name = name;
      // Each starter opens its own connection; this stand-in never uses it.
      options?.connection?.disconnect?.();
      fakes.started.push(this);
    }
    on() {
      return this;
    }
    async close() {
      this.closed = true;
    }
  }
  return { ...original, Worker };
});

vi.mock("dotenv/config", () => ({}));

const { startWorker } = await import("../../src/worker/start.js");
const { isKnownJob, jobHandlerFor } = await import("../../src/lib/queue/job-handlers.js");
const { compositionCalls } = await import("../../src/modules/compose-registry.js");
const { preferenceDefinitions } =
  await import("../../src/services/account/preferences/registry.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const constants = (await import("../../src/config/constants.js")) as unknown as Record<
  string,
  number
>;

/**
 * The 23 queues `src/worker.ts` consumed before T70.5, in its order, and the
 * kernel's domain events (M76 T76.3).
 */
const WORKERS_BEFORE = [
  "reservation-release",
  "notification-delivery",
  "content-schedule",
  "content-revalidation",
  "security-retention",
  "exchange-rate",
  "order-auto-transition",
  "commerce-ops-alert",
  "grant-expiry",
  "data-export",
  "media-regeneration",
  "report-run",
  "content-translation",
  "notification-reminder",
  "content-engagement",
  "transfer-run",
  "invoice-render",
  "subscription-lifecycle",
  "order-close-sweep",
  "upload-grant-sweep",
  "media-scan",
  "link-check",
  "related-entries",
  "domain-events",
  // M81 T81.17: the kernel pages a broadcast's audience on a queue of its own.
  "broadcast-fan-out",
  // M81 T81.16: the chat_bots module's, started here because this worker is
  // asked for every module; an instance that does not name the module has none.
  "chat-bot-updates",
  // #1246: one attempt at one outbound webhook delivery.
  "webhooks",
  // B8: the sweep of postponed erasures.
  "deferred-erasure",
  // Division packs: install, update or uninstall one pack of places.
  "division-pack",
  // #158 C: migrations between storage locations, and clearing a migration's source.
  "storage-migration",
  // #182 C3: the helpdesk's one queue, started because this worker is asked
  // for every module; an instance that does not name the module has none.
  "helpdesk",
];

/**
 * The 18 job schedulers it installed, and commerce's claim sweep, which the
 * kernel's reminder scan enqueued on every tick until M76 T76.2 (#1314): queue,
 * scheduler id, and the interval constant. And the kernel's dispatch of domain
 * events (M76 T76.3).
 */
const SCHEDULES_BEFORE: Array<[queue: string, key: string, every: string]> = [
  ["reservation-release", "reservation-release", "RESERVATION_RELEASE_INTERVAL_MS"],
  ["subscription-lifecycle", "subscription-lifecycle", "SUBSCRIPTION_LIFECYCLE_INTERVAL_MS"],
  ["content-schedule", "content-schedule", "CONTENT_SCHEDULE_INTERVAL_MS"],
  ["security-retention", "security-retention", "SECURITY_RETENTION_INTERVAL_MS"],
  ["exchange-rate", "exchange-rate", "EXCHANGE_RATE_INTERVAL_MS"],
  ["order-auto-transition", "order-auto-transition", "ORDER_AUTO_TRANSITION_INTERVAL_MS"],
  ["order-close-sweep", "order-close-sweep", "ORDER_CLOSE_SWEEP_INTERVAL_MS"],
  ["upload-grant-sweep", "upload-grant-sweep", "UPLOAD_GRANT_SWEEP_INTERVAL_MS"],
  ["related-entries", "related-entries", "RELATED_ENTRIES_INTERVAL_MS"],
  ["commerce-ops-alert", "commerce-ops-alert", "COMMERCE_OPS_ALERT_INTERVAL_MS"],
  ["grant-expiry", "grant-expiry", "GRANT_EXPIRY_INTERVAL_MS"],
  ["data-export", "data-export-sweep", "DATA_EXPORT_SWEEP_INTERVAL_MS"],
  ["notification-reminder", "notification-reminder", "NOTIFICATION_REMINDER_INTERVAL_MS"],
  ["content-engagement", "content-engagement", "CONTENT_ENGAGEMENT_INTERVAL_MS"],
  ["notification-reminder", "price-sample", "PRICE_SAMPLE_INTERVAL_MS"],
  ["notification-reminder", "watchlist-alerts", "WATCHLIST_ALERT_INTERVAL_MS"],
  ["notification-reminder", "claim-sla", "CLAIM_SLA_INTERVAL_MS"],
  ["notification-reminder", "invoice-overdue", "INVOICE_OVERDUE_INTERVAL_MS"],
  ["transfer-run", "transfer-file-sweep", "TRANSFER_FILE_SWEEP_INTERVAL_MS"],
  ["invoice-render", "invoice-render-sweep", "INVOICE_RENDER_SWEEP_INTERVAL_MS"],
  ["domain-events", "domain-event-dispatch", "DOMAIN_EVENT_DISPATCH_INTERVAL_MS"],
  // #1246: the sweep of webhook deliveries due and not tried.
  ["webhooks", "webhook-sweep", "WEBHOOK_SWEEP_INTERVAL_MS"],
  // B8: the sweep of postponed erasures.
  ["deferred-erasure", "deferred-erasure", "DEFERRED_ERASURE_INTERVAL_MS"],
  // #182 C3: the helpdesk's republish sweep.
  ["helpdesk", "helpdesk-republish", "HELPDESK_REPUBLISH_INTERVAL_MS"],
];

/**
 * A queue opened here only to read what is scheduled on it, on the suite's own
 * Redis logical database (`test/setup/per-worker-env.ts` sets `REDIS_URL`).
 */
const readers = new Map<string, Queue>();
const reader = (name: string) => {
  let queue = readers.get(name);
  if (!queue) {
    queue = new Queue(name, {
      connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }),
    });
    readers.set(name, queue);
  }
  return queue;
};

/** Every scheduler of those nineteen that Redis holds now, as `queue/key`. */
async function scheduledNow(): Promise<string[]> {
  const present: string[] = [];
  for (const [queue, key] of SCHEDULES_BEFORE) {
    if (await reader(queue).getJobScheduler(key)) present.push(`${queue}/${key}`);
  }
  return present.sort();
}

const log = { lines: [] as Array<{ object: object; message: string }> };
const quiet = { info: (object: object, message: string) => log.lines.push({ object, message }) };

// The worker holds the stored workflow to its modules before it starts (M72
// T72.3), so it starts here on the reference data a fresh install has, not on
// whatever the previous file left in this worker's database.
beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  fakes.started.length = 0;
  log.lines.length = 0;
  for (const [queue] of SCHEDULES_BEFORE) await reader(queue).obliterate({ force: true });
});

afterAll(async () => {
  for (const queue of readers.values()) {
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

describe("startWorker", () => {
  it("starts exactly the 23 workers and 18 schedules of before, the claim sweep and the domain events (AC1)", async () => {
    const handle = await startWorker({ modules: "all", log: quiet });
    expect(fakes.started.map((worker) => worker.name).sort()).toEqual([...WORKERS_BEFORE].sort());
    expect(await scheduledNow()).toEqual(
      SCHEDULES_BEFORE.map(([queue, key]) => `${queue}/${key}`).sort(),
    );
    for (const [queue, key, every] of SCHEDULES_BEFORE) {
      expect((await reader(queue).getJobScheduler(key))?.every, `${queue}/${key}`).toBe(
        constants[every],
      );
    }
    await handle.close();
  });

  it("says a deprecated extension point still in use once, by point, and starts all the same (M76 T76.7 AC2)", async () => {
    const { defineModule } = await import("../../src/modules/define.js");
    const { defineFilterPoint, defineValueFilter } =
      await import("../../src/services/value-filters/define.js");
    const point = (id: string, lifecycle: object = {}) =>
      defineFilterPoint<string, object>({
        id,
        since: "1.0.0",
        description: "A word.",
        accepts: (value) => typeof value === "string",
        ...lifecycle,
      });
    const old = point("probe_dep.word.build", {
      stability: "deprecated",
      deprecatedIn: "1.2.0",
      replacement: "probe_dep.word.compose",
    });
    const owner = defineModule({
      id: "probe_dep",
      label: "Probe deprecation",
      description: "Renamed a point.",
      contributes: { filterPoints: [old, point("probe_dep.word.compose")] },
    });
    const user = defineModule({
      id: "probe_dep_user",
      label: "Probe user",
      description: "Still names the old point, twice.",
      dependsOn: ["probe_dep"],
      contributes: {
        valueFilters: [
          defineValueFilter(old, { key: "probe_dep_user.a", order: 10, apply: (word) => word }),
          defineValueFilter(old, { key: "probe_dep_user.b", order: 20, apply: (word) => word }),
        ],
      },
    });
    const warned: string[] = [];
    const handle = await startWorker({
      modules: ["content", owner, user],
      log: { ...quiet, warn: (_object: object, message: string) => warned.push(message) },
    });
    expect(warned.filter((message) => message.includes("deprecated"))).toEqual([
      'The filter "probe_dep.word.build" is deprecated since 1.2.0, and probe_dep_user still ' +
        'contributes to it (2 entries). They are handed to "probe_dep.word.compose"; move them there.',
    ]);
    expect(fakes.started.length).toBeGreaterThan(0);
    await handle.close();
  });

  it("with content alone, starts no commerce or engagement worker and REMOVES their schedulers (AC2)", async () => {
    await (await startWorker({ modules: "all", log: quiet })).close();
    const commerce = [
      "commerce-ops-alert/commerce-ops-alert",
      "invoice-render/invoice-render-sweep",
      "notification-reminder/claim-sla",
      "notification-reminder/invoice-overdue",
      "notification-reminder/price-sample",
      "notification-reminder/watchlist-alerts",
      "order-auto-transition/order-auto-transition",
      "order-close-sweep/order-close-sweep",
      "reservation-release/reservation-release",
      "subscription-lifecycle/subscription-lifecycle",
    ];
    expect(await scheduledNow()).toEqual(expect.arrayContaining(commerce));

    fakes.started.length = 0;
    const handle = await startWorker({ modules: ["content"], log: quiet });
    const started = fakes.started.map((worker) => worker.name);
    for (const queue of [
      "reservation-release",
      "order-auto-transition",
      "commerce-ops-alert",
      "invoice-render",
      "subscription-lifecycle",
      "order-close-sweep",
    ]) {
      expect(started, queue).not.toContain(queue);
    }
    const now = await scheduledNow();
    expect(now.filter((entry) => commerce.includes(entry))).toEqual([]);
    // What is still enabled is untouched, including the kernel's own
    // reminder scheduler on the queue commerce's two rode.
    expect(now).toContain("notification-reminder/notification-reminder");
    expect(now).toContain("content-schedule/content-schedule");
    // The exchange-rate refresh is the kernel's since M76 T76.2 (IDEA-76.4):
    // it runs, and stays scheduled, without commerce.
    expect(started).toContain("exchange-rate");
    expect(now).toContain("exchange-rate/exchange-rate");
    await handle.close();
  });

  it("installs its enabled units' job handlers, and knows a disabled module's job (M76 T76.2)", async () => {
    const all = await startWorker({ modules: "all", log: quiet });
    expect(jobHandlerFor("notification-reminder", "price-sample")).toBeDefined();
    await all.close();

    const alone = await startWorker({ modules: ["content"], log: quiet });
    expect(jobHandlerFor("notification-reminder", "price-sample")).toBeUndefined();
    expect(isKnownJob("notification-reminder", "price-sample")).toBe(true);
    await alone.close();
  });

  it("composes every open registry once, and a job reads the worker's own (M72 T72.1 AC6)", async () => {
    const before = compositionCalls().get("preferences") ?? 0;
    const handle = await startWorker({ modules: ["content"], log: quiet });
    // Once for what it runs, and once for every unit it knows, enabled or not
    // (M76 D76.4): both at boot, so a refused entry stops it before a job runs.
    expect(compositionCalls().get("preferences")).toBe(before + 2);
    // Outside any request, as a job runs: content alone contributes no preference.
    expect(preferenceDefinitions()).toEqual([]);
    await handle.close();
  });

  it("refuses to start a job while the stored workflow names an effect nobody registered (M72 T72.3 AC4)", async () => {
    await seedOrderWorkflowForTest();
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { effectKeys: { push: "effect.probe_missing" } },
    });
    try {
      await expect(startWorker({ modules: "all", log: quiet })).rejects.toThrow(
        /order hand_to_courier: effect\.probe_missing/,
      );
      expect(fakes.started).toEqual([]);
      // Without commerce, its workflow is not this worker's to hold.
      await (await startWorker({ modules: ["content"], log: quiet })).close();
    } finally {
      await resetDatabase();
    }
  });

  it("refuses to start on a failed migration, naming it, before it reads the stored workflow (M74 T74.8 AC10)", async () => {
    // The stored workflow alone would stop it too: the schema's refusal is the
    // one said, so the schema is read first.
    await seedOrderWorkflowForTest();
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { effectKeys: { push: "effect.probe_missing" } },
    });
    await prisma.$executeRaw`
      INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count)
      VALUES (${randomUUID()}, 'boot-check', '29990101000020_worker_failed', now(), 0)`;
    try {
      const refused = startWorker({ modules: "all", log: quiet });
      await expect(refused).rejects.toThrow(
        "the database is behind this image: run `quarkino upgrade`\n  29990101000020_worker_failed failed halfway",
      );
      await expect(refused).rejects.not.toThrow(/effect\.probe_missing/);
      expect(fakes.started).toEqual([]);
    } finally {
      await prisma.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = '29990101000020_worker_failed'`;
      await resetDatabase();
    }
  });

  it("starts on a database ahead of it, saying rollback mode on its logger (M74 T74.8 AC5)", async () => {
    await prisma.$executeRaw`
      INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
      VALUES (${randomUUID()}, 'boot-check', '29990101000021_worker_ahead', now(), now(), 1)`;
    const warned: string[] = [];
    try {
      await (
        await startWorker({
          modules: ["content"],
          log: { ...quiet, warn: (_object: object, message: string) => warned.push(message) },
        })
      ).close();
      expect(warned).toEqual(["schema ahead of code by 1 (rollback mode)"]);
    } finally {
      await prisma.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = '29990101000021_worker_ahead'`;
    }
  });

  it("re-installs a re-enabled module's schedulers (AC3)", async () => {
    // From a full install, so "absent" below is a removal, not a scheduler
    // that was never there.
    // Commerce's ops alert: the exchange-rate refresh this case used is the
    // kernel's since M76 T76.2, and stays through the three.
    await (await startWorker({ modules: "all", log: quiet })).close();
    expect(await scheduledNow()).toContain("commerce-ops-alert/commerce-ops-alert");
    await (await startWorker({ modules: ["content"], log: quiet })).close();
    expect(await scheduledNow()).not.toContain("commerce-ops-alert/commerce-ops-alert");
    await (await startWorker({ modules: ["content", "commerce"], log: quiet })).close();
    expect(await scheduledNow()).toContain("commerce-ops-alert/commerce-ops-alert");
  });

  it("closes every worker it started, and holds no other (AC4)", async () => {
    const handle = await startWorker({ modules: ["content"], log: quiet });
    // The handle's workers are exactly the ones built — a disabled module's
    // were never constructed (AC2), so there is nothing of it to close.
    expect(handle.workers).toEqual(fakes.started);
    expect(fakes.started.some((worker) => worker.closed)).toBe(false);
    await handle.close();
    expect(fakes.started.every((worker) => worker.closed)).toBe(true);
  });

  it("says what it runs and which modules on its logger, as the API does (T70.3 AC7, T74.5 AC8)", async () => {
    await (await startWorker({ modules: ["content", "engagement"], log: quiet })).close();
    const { version, commit } = buildInfo();
    expect(log.lines[0]).toEqual({
      object: { version, commit, modules: ["content", "engagement"] },
      message: `version=${version} commit=${commit.slice(0, 12)} modules=[content,engagement]`,
    });
  });

  it("refuses a selection that cannot run before it touches Redis", async () => {
    await expect(startWorker({ modules: ["commerce"], log: quiet })).rejects.toThrow(
      "commerce requires content",
    );
    expect(fakes.started).toEqual([]);
  });
});

describe("src/worker.ts", () => {
  it("starts nothing when imported: the side effect is only in main (AC5)", async () => {
    const module = await import("../../src/worker.js");
    expect(typeof module.main).toBe("function");
    expect(fakes.started).toEqual([]);
  });
});
