import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UnrecoverableError } from "bullmq";
import type { FastifyInstance } from "fastify";

/**
 * Heavy reports as jobs (M43 T43.1d).
 *
 * The property worth the most here is AC2: three operators opening the same
 * screen must not start three identical year-wide aggregates. Asserted by
 * counting what reached the queue, not by looking at a response shape — a
 * handle that says "queued" while a second job runs behind it satisfies the
 * shape and none of the point.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  reportRunQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../helpers/actors.js");
const { defineReport } = await import("../../src/services/reports/define.js");
const { addTestReports, removeTestReports } =
  await import("../../src/services/reports/registry.js");
const { invalidateReportDataset, getCachedReport, setCachedReport } =
  await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { QUEUE_PRIORITY, readRunRecord, writeRunRecord } =
  await import("../../src/services/reports/report-jobs.js");
const { runReportJob } = await import("../../src/lib/queue/workers/report-run.worker.js");

let app: FastifyInstance;
const runs = { heavy: 0, light: 0, exploding: 0 };

/** Heavy by declaration: a request for it never runs inline. */
const heavy = defineReport({
  key: "commerce.test_heavy",
  label: "Heavy",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "scoped", permission: "orders.report", ownerNote: "no operator-owner column" },
  columns: [{ key: "n", label: "N", type: "integer" }],
  heavy: true,
  queuePriority: QUEUE_PRIORITY.Money,
  run() {
    runs.heavy += 1;
    return Promise.resolve({ rows: [{ n: 42 }] });
  },
});

/** Instant over a month, and not over five years — the runtime threshold. */
const wideOnly = defineReport({
  key: "commerce.test_wide_only",
  label: "Heavy only over a long window",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "scoped", permission: "orders.report", ownerNote: "no operator-owner column" },
  columns: [{ key: "n", label: "N", type: "integer" }],
  heavyAboveDays: 60,
  run() {
    runs.light += 1;
    return Promise.resolve({ rows: [{ n: 1 }] });
  },
});

/** Fails every time, so the handle has a failure to explain (AC4). */
const exploding = defineReport({
  key: "commerce.test_exploding",
  label: "Always fails",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "scoped", permission: "orders.report", ownerNote: "no operator-owner column" },
  columns: [{ key: "n", label: "N", type: "integer" }],
  heavy: true,
  run() {
    runs.exploding += 1;
    return Promise.reject(new Error("the aggregate ran out of memory"));
  },
});

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestReports([heavy, wideOnly, exploding]);
});

afterAll(async () => {
  removeTestReports([heavy.key, wideOnly.key, exploding.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  runs.heavy = 0;
  runs.light = 0;
  runs.exploding = 0;
  mockQueues.reportRunQueue.add.mockClear();
});

const WINDOW = "from=2026-03-01&to=2026-03-31";

function run(cookie: string, key: string, extra = "") {
  return app.inject({
    method: "GET",
    url: `/admin/reports/${key}?${WINDOW}${extra}`,
    headers: { cookie },
  });
}

describe("T43.1d — heavy reports as jobs", () => {
  it("AC1: a heavy report returns a handle without running", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const answer = await run(admin.cookie, heavy.key);
    expect(answer.statusCode).toBe(202);
    expect(answer.json().handle).toMatchObject({ key: heavy.key, status: "queued" });
    // Nothing was computed on the request thread — that is the whole point.
    expect(runs.heavy).toBe(0);
    expect(mockQueues.reportRunQueue.add).toHaveBeenCalledTimes(1);
    // The ordering is by who is blocked waiting, and this one is money.
    expect(mockQueues.reportRunQueue.add.mock.calls[0]![2]).toMatchObject({
      priority: QUEUE_PRIORITY.Money,
    });
  });

  it("🔴 runs for somebody an organisation invited, who holds nothing at the root (#222)", async () => {
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    const { headers } = await asOperatorIn(app, shop, ["orders:manage"]);
    const answer = await app.inject({ url: `/admin/reports/${heavy.key}?${WINDOW}`, headers });
    expect(answer.statusCode).toBe(202);
    await runReportJob(
      mockQueues.reportRunQueue.add.mock.calls[0]![1] as Parameters<typeof runReportJob>[0],
    );
    expect(runs.heavy).toBe(1);
  });

  it("🔴 runs nothing once the right is gone, or for a run that names no organisation, and says why", async () => {
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    // Held at the root as well, which is what a run must never fall back on.
    const { headers, id } = await asOperatorIn(app, shop, ["orders:manage"], { allOrgs: true });
    const url = `/admin/reports/${heavy.key}?${WINDOW}`;
    expect((await app.inject({ url, headers })).statusCode).toBe(202);
    const queued = mockQueues.reportRunQueue.add.mock.calls[0]![1] as Parameters<
      typeof runReportJob
    >[0];

    const { organizationId: _, ...old } = queued;
    // Final, each: the queue would try a plain failure twice more. The record
    // keeps the reason, which is what the person who asked reads.
    const refused = async (job: typeof queued, reason: RegExp) => {
      const error = await runReportJob(job).then(
        () => null,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(UnrecoverableError);
      expect(await readRunRecord(job.handleId)).toMatchObject({
        status: "failed",
        reason: expect.stringMatching(reason),
      });
    };
    await refused(old as typeof queued, /which organisation/);
    await prisma.membership.deleteMany({ where: { userId: id, organizationId: shop.id } });
    await refused(queued, /no longer hold orders\.report/);
    expect(runs.heavy).toBe(0);
  });

  it("AC2: two identical concurrent requests produce ONE job, and both are served", async () => {
    const one = await asAdmin(app, ["orders:manage"]);
    const two = await asAdmin(app, ["orders:manage"]);
    const [a, b] = await Promise.all([run(one.cookie, heavy.key), run(two.cookie, heavy.key)]);

    expect(a.statusCode).toBe(202);
    expect(b.statusCode).toBe(202);
    // The same handle: it is a hash of the cache key, and two operators with
    // the same scope asking the same question have the same key.
    expect(a.json().handle.id).toBe(b.json().handle.id);
    expect(mockQueues.reportRunQueue.add).toHaveBeenCalledTimes(1);
  });

  it("AC3: once the run has landed, the next request is served inline from cache", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const handle = (await run(admin.cookie, heavy.key)).json().handle.id as string;
    const job = mockQueues.reportRunQueue.add.mock.calls[0]![1] as Parameters<
      typeof runReportJob
    >[0];

    await runReportJob(job);
    expect(runs.heavy).toBe(1);

    const polled = await app.inject({
      method: "GET",
      url: `/admin/reports/runs/${handle}`,
      headers: { cookie: admin.cookie },
    });
    expect(polled.json()).toMatchObject({ status: "ready" });
    expect(polled.json().result.rows).toEqual([{ n: 42 }]);

    // And a fresh request for the same thing is an ordinary cache hit — no
    // second job, no second aggregate.
    mockQueues.reportRunQueue.add.mockClear();
    const again = await run(admin.cookie, heavy.key);
    expect(again.statusCode).toBe(200);
    expect(again.json().cache.cached).toBe(true);
    expect(mockQueues.reportRunQueue.add).not.toHaveBeenCalled();
    expect(runs.heavy).toBe(1);
  });

  it("🔴 F-255: an answer that has expired is computed again, through the poll and through a new request", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const handle = (await run(admin.cookie, heavy.key)).json().handle.id as string;
    const first = mockQueues.reportRunQueue.add.mock.calls[0]!;
    await runReportJob(first[1] as Parameters<typeof runReportJob>[0]);
    expect(runs.heavy).toBe(1);

    // The answer's TTL runs out; the run record, which lives longer, stays.
    // Re-stored with a one-second TTL and waited out: a real expiry.
    const landed = await readRunRecord(handle);
    expect(landed?.status).toBe("ready");
    const answer = await getCachedReport(landed!.cacheKey);
    expect(answer, "the answer was cached under the record's key").not.toBeNull();
    await setCachedReport(landed!.cacheKey, answer!, 1);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await getCachedReport(landed!.cacheKey)).toBeNull();
    mockQueues.reportRunQueue.add.mockClear();

    const poll = () =>
      app.inject({
        method: "GET",
        url: `/admin/reports/runs/${handle}`,
        headers: { cookie: admin.cookie },
      });
    const polled = await poll();
    expect(polled.json(), "not ready: there is no answer to serve").toMatchObject({
      status: "queued",
    });
    expect(
      mockQueues.reportRunQueue.add,
      "and queued for real: a job exists to produce one",
    ).toHaveBeenCalledTimes(1);
    const second = mockQueues.reportRunQueue.add.mock.calls[0]!;
    expect(second[2].jobId, "a new job id: the queue keeps a finished job's for a day").not.toBe(
      first[2].jobId,
    );

    // A fresh request for the same thing joins that job rather than answering ready.
    const asked = await run(admin.cookie, heavy.key);
    expect(asked.statusCode).toBe(202);
    expect(asked.json().handle).toMatchObject({ id: handle, status: "queued" });
    expect(mockQueues.reportRunQueue.add).toHaveBeenCalledTimes(1);

    await runReportJob(second[1] as Parameters<typeof runReportJob>[0]);
    expect(runs.heavy, "computed again").toBe(2);
    expect((await poll()).json()).toMatchObject({ status: "ready", result: { rows: [{ n: 42 }] } });
  });

  it("AC4: a failed run is visible to the requester with its reason", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const handle = (await run(admin.cookie, exploding.key)).json().handle.id as string;
    const job = mockQueues.reportRunQueue.add.mock.calls[0]![1] as Parameters<
      typeof runReportJob
    >[0];

    await expect(runReportJob(job)).rejects.toThrow(/ran out of memory/);
    const polled = await app.inject({
      method: "GET",
      url: `/admin/reports/runs/${handle}`,
      headers: { cookie: admin.cookie },
    });
    // Not a silent "still queued" for ever: the operator is told what happened.
    expect(polled.json()).toMatchObject({
      status: "failed",
      reason: "the aggregate ran out of memory",
    });
  });

  it("AC5: a light report still runs inline — the handle is not imposed on everything", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const answer = await run(admin.cookie, wideOnly.key);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rows).toEqual([{ n: 1 }]);
    expect(mockQueues.reportRunQueue.add).not.toHaveBeenCalled();
  });

  it("the runtime threshold queues the same report over a long window", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const wide = await app.inject({
      method: "GET",
      url: `/admin/reports/${wideOnly.key}?from=2020-01-01&to=2026-03-31`,
      headers: { cookie: admin.cookie },
    });
    // Instant over a month, not over six years. The size of the ask is the only
    // thing that knows which one this is.
    expect(wide.statusCode).toBe(202);
    expect(runs.light).toBe(0);
  });

  it("a handle whose key is not the caller's own resolves to 404, not somebody's aggregate", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const handle = (await run(admin.cookie, heavy.key)).json().handle.id as string;
    const record = (await readRunRecord(handle))!;
    // Somebody else's scope would have produced a different cache key. Rather
    // than simulate a second organisation, the record's key is corrupted — the
    // guard is the comparison, and this is the comparison failing.
    await writeRunRecord({ ...record, cacheKey: `${record.cacheKey}-someone-else` });

    const polled = await app.inject({
      method: "GET",
      url: `/admin/reports/runs/${handle}`,
      headers: { cookie: admin.cookie },
    });
    expect(polled.statusCode).toBe(404);
  });

  it("an unknown handle is a keyed 404", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const missing = await app.inject({
      method: "GET",
      url: "/admin/reports/runs/deadbeefdeadbeefdeadbeef",
      headers: { cookie: admin.cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("NOT_FOUND");
  });
});
