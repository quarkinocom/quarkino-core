import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import type { ModuleChoice } from "../../src/modules/selection.js";
import { giveSystemRole } from "../helpers/actors.js";
import { SAMPLE_QUEUE, sampleEvents, sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The module contract, from the outside (M70 T70.8).
 *
 * `test/fixtures/modules/sample/module.ts` is a module that is not in `src/`:
 * a public route behind its own feature, an admin route, a worker on a queue of
 * its own, a schedule, and a lifecycle hook. Nothing in the core names it.
 * Composing it in, and each first-party module out in turn, is what this pins.
 *
 * BullMQ's `Worker` is the real one for the sample's queue, so its job is
 * really consumed, and a stand-in for every core queue, so no core job runs.
 */

type Route = { method: string | string[]; url: string };

const recorded = vi.hoisted(() => ({ routes: new Map<object, Route[]>() }));

vi.mock("fastify", async (importOriginal) => {
  const original = await importOriginal<typeof import("fastify")>();
  const create = original.default;
  const recording = ((options: Parameters<typeof create>[0]) => {
    const app = create(options);
    const routes: Route[] = [];
    recorded.routes.set(app, routes);
    app.addHook("onRoute", (route) => {
      routes.push(route as unknown as Route);
    });
    return app;
  }) as typeof create;
  return { ...original, default: recording, fastify: recording };
});

vi.mock("bullmq", async (importOriginal) => {
  const original = await importOriginal<typeof import("bullmq")>();
  const Real = original.Worker;
  class Worker {
    readonly name: string;
    constructor(
      name: string,
      processor: unknown,
      options?: { connection?: { disconnect?(): void } },
    ) {
      this.name = name;
      if (name === "sample-probe") {
        // The module's own worker, for real.
        return new Real(name, processor as never, options as never) as unknown as Worker;
      }
      options?.connection?.disconnect?.();
    }
    on() {
      return this;
    }
    async close() {}
  }
  return { ...original, Worker };
});

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { startWorker } = await import("../../src/worker/start.js");
const { groupOfRoute } = await import("../../src/modules/compose.js");
const { FIRST_PARTY_MODULES } = await import("../../src/modules/index.js");
const { extractEndpoints } = await import("../../scripts/endpoint-inventory/lib.js");
const { untieredEndpoints, misderivedTiers } = await import("../helpers/rate-limit-walk.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ADMIN_RESOURCES } = await import("../../src/services/admin/admin-resources.js");
const { allWidgets } = await import("../../src/services/dashboard/widgets/registry.js");

const FIRST_PARTY = FIRST_PARTY_MODULES.map((module) => module.id);
const quiet = { info: () => {} };

/** Declared routes per unit, `HEAD` twins not counted: the #1148 per-module measure. */
function routesPerUnit(app: FastifyInstance): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const route of recorded.routes.get(app)!) {
    if (route.method === "HEAD") continue;
    const unit = groupOfRoute(route)?.unit.id ?? "(plugin)";
    counts[unit] = (counts[unit] ?? 0) + 1;
  }
  return counts;
}

async function superAdmin(app: FastifyInstance): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `modules-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  await giveSystemRole(user.id, "super_admin");
  return `access_token=${app.jwt.sign({ userId: user.id })}`;
}

const readers: Queue[] = [];
function reader(name: string): Queue {
  const queue = new Queue(name, {
    connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }),
  });
  readers.push(queue);
  return queue;
}

let withSample: FastifyInstance;
let everyModule: FastifyInstance;

beforeAll(async () => {
  everyModule = await buildApp({ modules: "all" });
  withSample = await buildApp({ modules: [...FIRST_PARTY, sampleModule] });
  await everyModule.ready();
  await withSample.ready();
});

afterAll(async () => {
  await withSample?.close();
  await everyModule?.close();
  for (const queue of readers) {
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

beforeEach(async () => {
  await resetDatabase();
});

describe("a module from outside the core (M70 T70.8)", () => {
  it("serves the sample's routes, publishes them, and guards them as declared (AC1)", async () => {
    const paths = Object.keys((withSample.swagger() as { paths: object }).paths);
    expect(paths).toEqual(expect.arrayContaining(["/sample/ping", "/admin/sample/ping"]));

    const open = await withSample.inject({ method: "GET", url: "/sample/ping" });
    expect(open.statusCode).toBe(200);
    expect(open.json()).toEqual({ data: { pong: true } });

    const anonymous = await withSample.inject({ method: "GET", url: "/admin/sample/ping" });
    expect(anonymous.statusCode).toBe(401);
    const cookie = await superAdmin(withSample);
    const operator = await withSample.inject({
      method: "GET",
      url: "/admin/sample/ping",
      headers: { cookie },
    });
    expect(operator.statusCode).toBe(200);

    // The tier each carries is the one it derives, like every core route's.
    const rows = extractEndpoints(withSample.swagger() as never);
    const tiers = Object.fromEntries(
      rows.filter((row) => row.path.includes("/sample/")).map((row) => [row.id, row.rateLimitTier]),
    );
    expect(tiers).toEqual({
      "GET /sample/ping": "public-unauthenticated",
      "GET /sample/probes/{id}": "public-unauthenticated",
      "GET /admin/sample/ping": "authenticated-read",
      "GET /admin/sample/probes": "authenticated-read",
    });
  });

  it("gates the sample's public route on its own feature, like any module's", async () => {
    const cookie = await superAdmin(withSample);
    const off = await withSample.inject({
      method: "PATCH",
      url: "/admin/features/sample_ping",
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect((await withSample.inject({ method: "GET", url: "/sample/ping" })).statusCode).toBe(404);
    // The app without the sample has no such feature at all.
    const absent = await everyModule.inject({
      method: "PATCH",
      url: "/admin/features/sample_ping",
      headers: { cookie },
      payload: { enabled: true },
    });
    expect(absent.statusCode).toBe(404);
  });

  it("puts every sample route through the rate-limit policy walk (AC4)", () => {
    // The walk `rate-limit-policy.test.ts` runs over the core, over the
    // composed app: a module outside `src/` cannot step around it.
    const rows = extractEndpoints(withSample.swagger() as never);
    expect(
      rows
        .filter((row) => row.path.includes("/sample/"))
        .map((row) => row.id)
        .sort(),
    ).toEqual([
      "GET /admin/sample/ping",
      "GET /admin/sample/probes",
      "GET /sample/ping",
      "GET /sample/probes/{id}",
    ]);
    expect(untieredEndpoints(rows)).toEqual([]);
    expect(misderivedTiers(rows)).toEqual([]);
  });

  it("consumes the job a test enqueues, and installs the sample's schedule (AC2)", async () => {
    const queue = reader(SAMPLE_QUEUE);
    await queue.obliterate({ force: true });
    sampleEvents.processed.length = 0;
    const worker = await startWorker({ modules: [...FIRST_PARTY, sampleModule], log: quiet });
    try {
      expect(worker.workers.map((w) => w.name)).toContain(SAMPLE_QUEUE);
      expect(await queue.getJobScheduler("sample-sweep")).toBeTruthy();
      await queue.add("probe", { n: 1 });
      await vi.waitFor(
        () => expect(sampleEvents.processed).toContainEqual({ name: "probe", data: { n: 1 } }),
        {
          timeout: 10_000,
          interval: 50,
        },
      );
    } finally {
      await worker.close();
    }
  });

  // Two whole apps built and booted: 15.1 s on the runner with nothing else on
  // it (7787), and timed out at 15 s in 7785 and 7786.
  it("runs the sample's onReady only when it is composed in (AC5)", async () => {
    const before = sampleEvents.ready;
    const without = await buildApp({ modules: FIRST_PARTY });
    await without.ready();
    await without.close();
    expect(sampleEvents.ready).toBe(before);

    const withIt = await buildApp({ modules: [...FIRST_PARTY, sampleModule] });
    await withIt.ready();
    await withIt.close();
    expect(sampleEvents.ready).toBe(before + 1);
  }, 60_000);
});

describe("each first-party module disabled in turn (M70 T70.8 AC3)", () => {
  const MATRIX: Array<[disabled: string, modules: ModuleChoice]> = [
    ["commerce", ["content", "engagement"]],
    ["engagement", ["content", "commerce"]],
    // Every first-party module needs content, so without it there is the
    // kernel alone: the sample stands in as the one module that selection
    // must name.
    ["content", [sampleModule]],
  ];

  it.each(MATRIX)(
    "without %s, the kernel's back office answers without a 5xx (a)",
    async (_, modules) => {
      const app = await buildApp({ modules });
      await app.ready();
      try {
        const cookie = await superAdmin(app);
        const urls = [
          "/admin/dashboard/",
          "/admin/dashboard/widgets",
          ...allWidgets().map((widget) => `/admin/dashboard/widgets/${widget.key}`),
          "/admin/navigation/",
          "/admin/search/?q=a",
          ...Object.keys(ADMIN_RESOURCES).map((resource) => `/admin/bulk/${resource}/actions`),
        ];
        const failed: string[] = [];
        const status = new Map<string, number>();
        for (const url of urls) {
          const response = await app.inject({ method: "GET", url, headers: { cookie } });
          status.set(url, response.statusCode);
          if (response.statusCode >= 500) {
            failed.push(`${url} → ${response.statusCode} ${response.body}`);
          }
        }
        expect(urls.length).toBeGreaterThan(20);
        expect(failed).toEqual([]);
        // Answered, not merely not failed: an operator who is refused everything
        // would pass the line above.
        for (const url of ["/admin/dashboard/", "/admin/navigation/", "/admin/search/?q=a"]) {
          expect(status.get(url), url).toBe(200);
        }
      } finally {
        await app.close();
      }
    },
    // 12.2 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
    60_000,
  );

  it.each(MATRIX)("without %s, the worker starts (b)", async (_, modules) => {
    const worker = await startWorker({ modules, log: quiet });
    expect(worker.workers.length).toBeGreaterThan(0);
    await worker.close();
  });

  it.each(MATRIX)(
    "without %s, every remaining unit declares the routes it does with every module (c)",
    async (disabled, modules) => {
      const app = await buildApp({ modules });
      try {
        const full = routesPerUnit(everyModule);
        const here = routesPerUnit(app);
        for (const unit of Object.keys(here)) {
          if (unit === "sample") continue;
          expect(here[unit], unit).toBe(full[unit]);
        }
        expect(Object.keys(here)).not.toContain(disabled);
      } finally {
        await app.close();
      }
    },
  );
});
