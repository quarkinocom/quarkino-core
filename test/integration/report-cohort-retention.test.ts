import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Cohort retention, end to end (M59 T59.5, #401).
 *
 * The triangle's arithmetic is `report-cohort-table.test.ts`, on a fixed clock
 * and with no database. This file is the parts that only exist once the report
 * is a REPORT: the cohort read against real orders, the organisation narrowing,
 * the personal-column promise, and the queueing threshold.
 *
 * Every case passes its own `now`. "Has this cohort lived long enough" is a
 * function of it, and a suite that reads the wall clock passes in one month and
 * fails in the next.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getReport } = await import("../../src/services/reports/registry.js");
const { shouldQueue } = await import("../../src/services/reports/report-jobs.js");

const KEY = "people.cohort_retention";
const WINDOW = { from: "2026-01-01", to: "2026-04-30" };
const NOW = new Date("2026-06-15T12:00:00Z");

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

async function order(opts: {
  email: string;
  paidAt: string;
  organizationId?: string;
  cancelled?: boolean;
}) {
  return prisma.order.create({
    data: {
      orderNumber: `o-${uid()}`,
      email: opts.email,
      currency: "EUR",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      paidAt: new Date(opts.paidAt),
      ...(opts.cancelled ? { cancelledAt: new Date(opts.paidAt) } : {}),
      ...(opts.organizationId ? { organizationId: opts.organizationId } : {}),
    },
  });
}

function run(opts: { as?: typeof actor; filters?: Record<string, unknown> } = {}) {
  return runReport(
    { key: KEY, ...WINDOW, filters: opts.filters ?? {}, refresh: "hard" },
    opts.as ?? actor,
    NOW,
  );
}

const cell = (rows: Record<string, unknown>[], cohort: string, since: number) =>
  rows.find((r) => r.cohort === cohort && r.periodsSince === since)!;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["users.report"] };
});

describe("the cohort read (AC 1)", () => {
  it("groups by first order ever and rates the returns over the cohort", async () => {
    await order({ email: "a@x.com", paidAt: "2026-01-05T00:00:00Z" });
    await order({ email: "a@x.com", paidAt: "2026-02-09T00:00:00Z" });
    await order({ email: "b@x.com", paidAt: "2026-01-20T00:00:00Z" });
    // Buying since 2024: NOT a January 2026 cohort member, and their February
    // order is not retention. A window-local "first order" would make it both.
    await order({ email: "old@x.com", paidAt: "2024-07-01T00:00:00Z" });
    await order({ email: "old@x.com", paidAt: "2026-02-11T00:00:00Z" });

    const result = await run();
    expect(cell(result.rows, "2026-01", 0)).toMatchObject({ cohortSize: 2, ratePercent: 100 });
    expect(cell(result.rows, "2026-01", 1)).toMatchObject({ returned: 1, ratePercent: 50 });
    expect(result.meta).toMatchObject({ cohorts: 4, emptyCohorts: 3 });
  });

  it("ignores a cancelled order on both sides of the question", async () => {
    // A cancelled order is not a purchase: it neither starts a cohort nor
    // counts as a return. Counting it would create members who never bought.
    await order({ email: "c@x.com", paidAt: "2026-01-05T00:00:00Z", cancelled: true });
    await order({ email: "d@x.com", paidAt: "2026-01-06T00:00:00Z" });
    await order({ email: "d@x.com", paidAt: "2026-02-06T00:00:00Z", cancelled: true });

    const result = await run();
    expect(cell(result.rows, "2026-01", 0)).toMatchObject({ cohortSize: 1 });
    expect(cell(result.rows, "2026-01", 1)).toMatchObject({ returned: 0, ratePercent: 0 });
  });

  it("marks what the newest cohort has not lived through (AC 2)", async () => {
    await order({ email: "e@x.com", paidAt: "2026-04-02T00:00:00Z" });
    const result = await run();
    // June is in progress and July has not happened.
    expect(cell(result.rows, "2026-04", 2)).toMatchObject({
      status: "not_yet_measurable",
      returned: null,
      ratePercent: null,
    });
    // The default table runs twelve periods across, so the April cohort can
    // answer only April (its own) and May: eleven of its thirteen cells are
    // ahead of the clock. The other three cohorts are empty, and an empty
    // cohort is `no_cohort` permanently rather than unmeasurable for now.
    expect(result.meta?.notYetMeasurable).toBe(11);
  });

  it("honours the periods filter rather than a fixed width", async () => {
    await order({ email: "f@x.com", paidAt: "2026-01-05T00:00:00Z" });
    const narrow = await run({ filters: { maxPeriods: 2 } });
    // Four cohort periods across three columns each: 0, 1, 2.
    expect(narrow.rows).toHaveLength(12);
  });
});

describe("🔒 scope and personal columns (AC 5)", () => {
  it("declares no personal columns at all", () => {
    const def = getReport(KEY)!;
    expect(def.columns.some((c) => c.personal)).toBe(false);
    // And nothing to gate them with, because there is nothing to gate. The
    // identifying columns of the people in a cohort are what
    // `people.customer_value` is for, and that report gates them behind
    // `users.export`.
    expect(def.personalColumnPermission).toBeUndefined();
    expect(def.drillThrough).toBeUndefined();
  });

  it("gives the same figures to an actor who could never see a customer", async () => {
    await order({ email: "g@x.com", paidAt: "2026-01-05T00:00:00Z" });
    const bare = { ...actor, grants: ["users.report"] };
    const exporter = { ...actor, grants: ["users.report", "users.export"] };
    const a = await run({ as: bare });
    const b = await run({ as: exporter });
    // Nothing is stripped, because nothing identifying is there — the aggregate
    // is the whole report.
    expect(a.rows).toEqual(b.rows);
  });

  it("counts nobody from another organisation", async () => {
    const other = await prisma.organization.create({
      data: { id: `org_${uid()}`, key: `k_${uid()}`, name: "Other" },
    });
    await order({ email: "h@x.com", paidAt: "2026-01-05T00:00:00Z" });
    await order({
      email: "theirs@x.com",
      paidAt: "2026-01-06T00:00:00Z",
      organizationId: other.id,
    });

    const result = await run();
    // An aggregate hides a scope leak better than a list does: a size of 2
    // looks exactly as correct as a size of 1.
    expect(cell(result.rows, "2026-01", 0)).toMatchObject({ cohortSize: 1 });
  });

  it("refuses an actor without the report's permission — as an unknown key would be", async () => {
    // 🔴 The catalogue's own 404 rather than a 403 (#998): the run
    // endpoint must not name a key the list endpoint hides. The premise is
    // load-bearing now that the two refusals are identical — a misspelt KEY
    // would otherwise pass this test for the wrong reason.
    expect(getReport(KEY)).toBeDefined();
    await expect(run({ as: { ...actor, grants: ["orders.report"] } })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });
});

describe("the size of the ask decides where it runs (AC 6)", () => {
  it("queues above the declared threshold and runs inline below it", async () => {
    const def = getReport(KEY)!;
    // The existing mechanism, not a flag of its own.
    expect(def.heavy).toBeUndefined();
    expect(def.heavyAboveDays).toBe(400);
    expect(shouldQueue(def, 401)).toBe(true);
    expect(shouldQueue(def, 400)).toBe(false);
  });

  it("returns a handle rather than a body for a five-year window", async () => {
    const user = await prisma.user.create({ data: { email: `sa-${uid()}@x.com`, role: "ADMIN" } });
    await giveSystemRole(user.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const long = await app.inject({
      method: "GET",
      url: `/admin/reports/${KEY}?from=2021-01-01&to=2026-01-01&granularity=year`,
      headers: { cookie },
    });
    expect(long.statusCode).toBe(202);
    expect(long.json().handle).toMatchObject({ key: KEY });

    const short = await app.inject({
      method: "GET",
      url: `/admin/reports/${KEY}?from=2026-01-01&to=2026-04-30&granularity=month`,
      headers: { cookie },
    });
    expect(short.statusCode).toBe(200);
    expect(short.json().rows.length).toBeGreaterThan(0);
  });
});
