import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { mountedAt } from "../../scripts/modules/render.js";
import type { CompositionUnit, RouteGroup } from "../../src/modules/types.js";

/**
 * The manifests own everything the app registers, each thing once (M70 T70.2
 * AC4).
 *
 * Routes are registered FROM the manifests (T70.4), so for them this reads the
 * built app: every route it serves was declared by a manifest group and is
 * served where that group is mounted, and every group serves something. The
 * worker process starts from them too (T70.5), so for workers and schedules
 * this holds each manifest entry to what the code under it really does: every
 * worker file's starter is owned once and builds its `Worker` on the queue its
 * entry names, and every job scheduler in `queues.ts` is installed once, on
 * the key and queue its entry names. Features are held to the registry.
 *
 * The parsers are checked against a raw count of what they parse, so a parser
 * that silently matched nothing cannot pass by finding no members.
 */

/** What each manifest schedule's `install` actually calls, captured by stand-ins. */
const scheduled = vi.hoisted(() => [] as Array<{ fn: string; arg: unknown }>);

vi.mock("../../src/lib/queue/queues.js", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const replaced: Record<string, unknown> = { ...original };
  for (const [name, value] of Object.entries(original)) {
    if (name.startsWith("schedule") && typeof value === "function") {
      replaced[name] = async (arg: unknown) => {
        scheduled.push({ fn: name, arg });
      };
    }
  }
  return replaced;
});

/** The queue each worker starter builds its `Worker` on, captured by a stand-in. */
const constructed = vi.hoisted(() => [] as string[]);

vi.mock("bullmq", async (importOriginal) => {
  const original = await importOriginal<typeof import("bullmq")>();
  class Worker {
    constructor(
      name: string,
      _processor: unknown,
      options?: { connection?: { disconnect?(): void } },
    ) {
      constructed.push(name);
      options?.connection?.disconnect?.();
    }
    on() {
      return this;
    }
  }
  return { ...original, Worker };
});

/** Every route the composed app registers, as its `onRoute` options. */
const recorded = vi.hoisted(() => ({ routes: [] as Array<{ method: unknown; url: string }> }));

vi.mock("fastify", async (importOriginal) => {
  const original = await importOriginal<typeof import("fastify")>();
  const create = original.default;
  const recording = ((options: Parameters<typeof create>[0]) => {
    const app = create(options);
    app.addHook("onRoute", (route) => {
      recorded.routes.push(route as unknown as { method: unknown; url: string });
    });
    return app;
  }) as typeof create;
  return { ...original, default: recording, fastify: recording };
});

const REPO = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(REPO, path), "utf8");

let units: readonly CompositionUnit[];
let app: FastifyInstance;
let groupOfRoute: (route: object) => { unit: CompositionUnit; group: RouteGroup } | undefined;

beforeAll(async () => {
  ({ units } = (await import("../../src/modules/index.js")).MODULES);
  ({ groupOfRoute } = await import("../../src/modules/compose.js"));
  const { buildApp } = await import("../../src/app.js");
  // Every module the core knows, as the manifests are read below: the opt-in
  // one's group is served only where it is composed (M81 T81.16).
  app = await buildApp({ modules: "all" });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

const owned = () => units.flatMap((unit) => unit.routes.map((group) => ({ unit: unit.id, group })));

/**
 * Routes no manifest declares, because a plugin does: the API documentation
 * and the CORS preflight. Anything else unowned is a route that escaped the
 * manifests.
 */
const PLUGIN_ROUTES = /^(\/docs(\/|$)|\*$)/;

describe("route groups (AC4)", () => {
  it("serves only routes a manifest group declared, each where its group is mounted", () => {
    const problems: string[] = [];
    const seen = new Set<RouteGroup>();
    for (const route of recorded.routes) {
      const owner = groupOfRoute(route);
      const where = `${String(route.method)} ${route.url}`;
      if (!owner) {
        if (!PLUGIN_ROUTES.test(route.url)) {
          problems.push(`${where} is served and no manifest group declared it`);
        }
        continue;
      }
      seen.add(owner.group);
      const mount = mountedAt(owner.group);
      if (route.url !== mount && !route.url.startsWith(mount === "/" ? "/" : `${mount}/`)) {
        problems.push(`${where} is declared by "${owner.unit.id}" for ${mount}`);
      }
    }
    for (const { unit, group } of owned()) {
      if (!seen.has(group)) {
        problems.push(`"${unit}" declares ${group.plugin.name}, which registered no route`);
      }
    }
    expect(recorded.routes.length).toBeGreaterThan(700);
    expect(problems).toEqual([]);
  });
});

describe("workers and schedules (AC4)", () => {
  it("owns every worker file's starter exactly once, on the queue it really consumes", async () => {
    const dir = resolve(REPO, "src/lib/queue/workers");
    const files = readdirSync(dir)
      .filter((file) => file.endsWith(".worker.ts"))
      .sort();
    const raw = files.map((file) => read(`src/lib/queue/workers/${file}`)).join("\n");
    const entries = units.flatMap((unit) => unit.workers.map((w) => ({ unit: unit.id, w })));
    const problems: string[] = [];
    let starters = 0;
    for (const file of files) {
      const mod = (await import(resolve(dir, file))) as Record<string, unknown>;
      for (const [name, start] of Object.entries(mod)) {
        if (!/^start\w+Worker$/.test(name) || typeof start !== "function") continue;
        starters += 1;
        const owners = entries.filter((entry) => entry.w.start === start);
        if (owners.length !== 1) {
          problems.push(`${file}: ${name} is owned ${owners.length} times`);
          continue;
        }
        // Run it against the stand-in Worker: the queue it really builds on.
        constructed.length = 0;
        owners[0]!.w.start();
        if (constructed.length !== 1 || constructed[0] !== owners[0]!.w.queue) {
          problems.push(
            `${name}: "${owners[0]!.unit}" declares ${owners[0]!.w.queue}, and it builds a ` +
              `Worker on ${constructed.join(", ") || "nothing"}`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
    expect(starters).toBeGreaterThan(20);
    expect(starters).toBe(raw.split(/export function start\w+Worker/).length - 1);
    // …and no manifest owns a worker that is not one of those files' starters.
    expect(entries).toHaveLength(starters);
  });

  it("installs every job scheduler exactly once, on the key and queue its entry declares", async () => {
    // The key and queue a manifest declares are what `unscheduleJob` removes
    // when the module is off (T70.5). An entry that names a scheduler other
    // than the one its `install` writes would leave the real one enqueuing.
    const { QueueName } = await import("../../src/lib/queue/queue-names.js");
    const constants = (await import("../../src/config/constants.js")) as Record<string, unknown>;
    const intervals = new Set(
      Object.entries(constants)
        .filter(([name]) => name.endsWith("_INTERVAL_MS"))
        .map(([, value]) => value),
    );
    const queues = read("src/lib/queue/queues.ts");
    const queueOf = new Map(
      [...queues.matchAll(/export const (\w+) = defineQueue\(QueueName\.(\w+)\)/g)].map((m) => [
        m[1]!,
        QueueName[m[2] as keyof typeof QueueName],
      ]),
    );
    const schedulerOf = new Map(
      [
        ...queues.matchAll(
          /export async function (schedule\w+)\(everyMs: number\): Promise<void> \{\s*await (\w+)\.upsertJobScheduler\(\s*"([^"]+)"/g,
        ),
      ].map((m) => [m[1]!, { queue: queueOf.get(m[2]!), key: m[3]! }]),
    );
    expect(schedulerOf.size).toBeGreaterThan(15);
    expect(schedulerOf.size).toBe(queues.split(".upsertJobScheduler(").length - 1);

    const entries = units.flatMap((unit) => unit.schedules.map((s) => ({ unit: unit.id, s })));
    const problems: string[] = [];
    const installed = new Map<string, number>();
    for (const { unit, s } of entries) {
      scheduled.length = 0;
      await s.install();
      if (scheduled.length !== 1) {
        problems.push(`"${unit}" ${s.key}: install called ${JSON.stringify(scheduled)}`);
        continue;
      }
      const { fn, arg } = scheduled[0]!;
      installed.set(fn, (installed.get(fn) ?? 0) + 1);
      const writes = schedulerOf.get(fn);
      if (!writes?.queue) {
        problems.push(`"${unit}" ${s.key}: ${fn} upserts no job scheduler in queues.ts`);
      } else if (writes.key !== s.key || writes.queue !== s.queue) {
        problems.push(
          `"${unit}" declares ${s.queue}/${s.key}, and its install writes ${writes.queue}/${writes.key}`,
        );
      }
      if (!intervals.has(arg)) {
        problems.push(`"${unit}" ${s.key}: ${fn}(${String(arg)}) is not an *_INTERVAL_MS constant`);
      }
    }
    for (const fn of schedulerOf.keys()) {
      const times = installed.get(fn) ?? 0;
      if (times !== 1) problems.push(`${fn} is installed by ${times} manifest schedules`);
    }
    expect(problems).toEqual([]);
  });
});

describe("jobs on another unit's queue (M76 T76.2)", () => {
  it("a schedule riding another unit's queue brings the handler for the job it enqueues", () => {
    // A queue has one worker. A schedule whose queue another unit's worker
    // consumes enqueues a job that worker knows nothing of, unless the
    // schedule's unit declares its handler: without one the job is dropped on
    // every run, and nothing fails.
    const queues = read("src/lib/queue/queues.ts");
    const jobOf = new Map(
      [
        ...queues.matchAll(
          /await (\w+)\.upsertJobScheduler\(\s*"([^"]+)",\s*\{[^}]*\},\s*\{\s*name: "([^"]+)"/g,
        ),
      ].map((m) => [m[2]!, m[3]!]),
    );
    // Every scheduler names its job, or this reads nothing.
    expect(jobOf.size).toBe(queues.split(".upsertJobScheduler(").length - 1);

    const workerOf = new Map(units.flatMap((u) => u.workers.map((w) => [w.queue, u.id] as const)));
    const riders: string[] = [];
    const problems: string[] = [];
    for (const unit of units) {
      for (const schedule of unit.schedules) {
        if (workerOf.get(schedule.queue) === unit.id) continue;
        const name = jobOf.get(schedule.key);
        riders.push(`${unit.id}: ${schedule.queue}/${name}`);
        const handled = unit.jobs.some((job) => job.queue === schedule.queue && job.name === name);
        if (!handled) {
          problems.push(`"${unit.id}" schedules ${schedule.queue}/${name} and declares no handler`);
        }
      }
    }
    expect(problems).toEqual([]);
    // The riders it found, named: an empty list would pass the rule above.
    expect(riders.sort()).toEqual([
      "commerce: notification-reminder/campaign-edges",
      "commerce: notification-reminder/claim-sla",
      "commerce: notification-reminder/invoice-overdue",
      "commerce: notification-reminder/price-sample",
      "commerce: notification-reminder/product-rankings",
      "commerce: notification-reminder/unit-offers",
      "commerce: notification-reminder/watchlist-alerts",
      "payments: notification-reminder/payment-recheck",
      "wallet: notification-reminder/wallet-hold-sweep",
      "wallet: notification-reminder/wallet-reconciliation",
      "wallet: notification-reminder/wallet-top-up-refund-recheck",
    ]);
  });
});

describe("features (AC4)", () => {
  it("owns every registered feature exactly once", async () => {
    const { allFeatures } = await import("../../src/services/features/registry.js");
    const owned = units.flatMap((unit) => unit.features.map((feature) => feature.key)).sort();
    expect(owned).toEqual(
      allFeatures()
        .map((feature) => feature.key)
        .sort(),
    );
    expect(new Set(owned).size).toBe(owned.length);
  });
});
