import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { memoryPutStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { FastifyInstance } from "fastify";

/**
 * The report engine end to end (M43 T43.1a, T43.1b, T43.1c, T43.1e).
 *
 * The milestone's structural promise is that adding a report costs a
 * declaration and nothing else. So the report this file exercises hardest
 * exists only inside it: `addTestReports` puts a definition in the live
 * registry, and the SAME endpoints serve it — no route, no controller, no
 * response schema, no cache strategy. If that ever stops being true, this file
 * is where it shows.
 *
 * The precedent is worth restating here because it is the reason the promise
 * matters: Quark built this exact framework and shipped two reports in six
 * years. What a report COSTS is the design.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

/**
 * Since M43 T43.3d the CSV branch is an EXPORT: the request queues an M42
 * transfer job, runs it inline and streams the file back. That is why this
 * suite needs object storage and the whole queue set — the CSV it asserts on is
 * now built by the same builder, written to the same object store and audited
 * like every other export in the system.
 */
const objects = new Map<string, Buffer>();
const storage = {
  putStream: memoryPutStream(objects),
  getObject: (key: string) =>
    Promise.resolve({
      body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
      contentLength: objects.get(key)?.length,
    }),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { defineReport } = await import("../../src/services/reports/define.js");
const { addTestReports, removeTestReports } =
  await import("../../src/services/reports/registry.js");
const { invalidateReportDataset, CLOSED_PERIOD_TTL } =
  await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");

let app: FastifyInstance;

/** How many times each test report's `run` was actually invoked. */
const runs = { counted: 0, unscoped: 0 };

const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * A report that exists only here. It counts the orders it can see, which makes
 * every scope assertion a comparison against a number the test itself set up.
 */
const countedOrders = defineReport({
  key: "commerce.test_counted_orders",
  label: "Orders the caller can see",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: { note: { type: "string", default: "none" } },
  },
  defaultRangeDays: 30,
  granularities: ["month", "day"],
  // One second, so the OPEN-period lifetime is visibly different from the
  // closed one without a test ever having to sleep.
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 1 },
  scope: {
    kind: "scoped",
    permission: "orders.report",
    ownerNote: "an order's user_id is its customer, not an operator",
  },
  columns: [
    { key: "currency", label: "Currency", type: "text" },
    { key: "orders", label: "Orders", type: "integer" },
    { key: "netMinor", label: "Net", type: "money", currencyKey: "currency" },
  ],
  async run(ctx) {
    runs.counted += 1;
    const rows = await prisma.order.findMany({
      where: { paidAt: { gte: ctx.window.from, lte: ctx.window.to }, ...ctx.scopeWhere },
      select: { netCents: true },
    });
    return {
      rows: [
        {
          currency: "EUR",
          orders: rows.length,
          netMinor: rows.reduce((sum, r) => sum + r.netCents, 0),
        },
      ],
      meta: { note: String(ctx.filters.note) },
    };
  },
});

/** A deliberately unrestricted aggregate — the audited kind (T43.1e AC3). */
const unscopedTotals = defineReport({
  key: "commerce.test_unscoped_totals",
  label: "Instance-wide totals",
  category: "commerce",
  permission: "audit.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: {
    kind: "unscoped",
    reason: "reconciliation across every organisation, for the instance's own books",
  },
  columns: [{ key: "orders", label: "Orders", type: "integer" }],
  run() {
    runs.unscoped += 1;
    return Promise.resolve({ rows: [{ orders: 1 }] });
  },
});

/** A report with many rows, for the pagination scenario. */
const manyRows = defineReport({
  key: "commerce.test_many_rows",
  label: "Many rows",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: {
    kind: "scoped",
    permission: "orders.report",
    ownerNote: "nothing is read; the rows are synthetic",
  },
  columns: [{ key: "n", label: "N", type: "integer" }],
  run() {
    return Promise.resolve({ rows: Array.from({ length: 25 }, (_, i) => ({ n: i })) });
  },
});

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestReports([countedOrders, unscopedTotals, manyRows]);
});

afterAll(async () => {
  removeTestReports([countedOrders.key, unscopedTotals.key, manyRows.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  runs.counted = 0;
  runs.unscoped = 0;
  // Redis outlives the database truncation, so the previous test's cached
  // answers would otherwise be served to this one under the same key. Bumping
  // the epoch is exactly the invalidation hook a backdated order uses.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A paid order in an organisation, inside the window every test uses. */
async function paidOrder(organizationId: string, cents: number, paidAt = "2026-03-05T10:00:00Z") {
  return prisma.order.create({
    data: {
      organizationId,
      orderNumber: `O-${uid()}`,
      email: `o-${uid()}@x.com`,
      stateKey: "processing",
      paidAt: new Date(paidAt),
      currency: "EUR",
      subtotalCents: cents,
      totalCents: cents,
      netCents: cents,
      vatCents: 0,
    },
  });
}

async function organization(key: string): Promise<string> {
  const org = await prisma.organization.create({
    data: { key: `${key}-${uid()}`, name: key },
  });
  return org.id;
}

/**
 * Put an admin inside an organisation, WITH the role they hold globally.
 *
 * Acting inside an organisation REPLACES the caller's capabilities with the
 * ones their role there grants (M33 T33.4c), so a membership carrying no role
 * is a membership that can read nothing — which would make every scope
 * assertion below pass for the wrong reason.
 */
async function memberOf(userId: string, organizationId: string): Promise<void> {
  const assignment = await prisma.roleAssignment.findFirstOrThrow({
    where: { userId },
    select: { roleId: true },
  });
  await prisma.membership.upsert({
    where: { userId_organizationId: { userId, organizationId } },
    update: { roleId: assignment.roleId },
    create: { userId, organizationId, roleId: assignment.roleId },
  });
}

const CLOSED = { from: "2026-03-01", to: "2026-03-31" };

/** Today's window — open by construction, whatever day the suite runs. */
function openWindow() {
  const today = new Date().toISOString().slice(0, 10);
  return { from: today, to: today };
}

function run(
  cookie: string,
  key: string,
  query: Record<string, string> = {},
): Promise<ReturnType<FastifyInstance["inject"]> extends Promise<infer R> ? R : never> {
  const search = new URLSearchParams(query).toString();
  return app.inject({
    method: "GET",
    url: `/admin/reports/${key}${search ? `?${search}` : ""}`,
    headers: { cookie },
  });
}

describe("T43.1a AC2 — a registered report needs no route, controller or schema", () => {
  it("appears in the list and runs end to end", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await paidOrder(ROOT_ORGANIZATION_ID, 1000);
    await paidOrder(ROOT_ORGANIZATION_ID, 2500);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/reports",
      headers: { cookie: admin.cookie },
    });
    expect(listed.statusCode).toBe(200);
    const entry = listed
      .json()
      .reports.find((r: { key: string }) => r.key === countedOrders.key) as
      { filterSchema: unknown; columns: unknown[] } | undefined;
    // The panel renders the form from THIS, which is why it is on the list at
    // all — a report the panel needs code for is a report nobody adds.
    // As declared; a filter that names no message is called by its key.
    expect(entry?.filterSchema).toEqual({
      ...countedOrders.filterSchema,
      properties: { note: { type: "string", default: "none", label: "note", labelKey: null } },
    });
    expect(entry?.columns).toHaveLength(3);

    const answer = await run(admin.cookie, countedOrders.key, CLOSED);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().rows).toEqual([{ currency: "EUR", orders: 2, netMinor: 3500 }]);
    expect(answer.json().columns).toHaveLength(3);
  });
});

describe("T43.1b — the generic run endpoints", () => {
  it("AC1: the list contains exactly the reports the actor's capabilities allow", async () => {
    const orders = await asAdmin(app, ["orders:manage"]);
    const editor = await asAdmin(app, ["content:manage"]);

    const forOrders = (
      await app.inject({ method: "GET", url: "/admin/reports", headers: { cookie: orders.cookie } })
    )
      .json()
      .reports.map((r: { key: string }) => r.key);
    const forEditor = (
      await app.inject({ method: "GET", url: "/admin/reports", headers: { cookie: editor.cookie } })
    )
      .json()
      .reports.map((r: { key: string }) => r.key);

    expect(forOrders).toContain(countedOrders.key);
    expect(forEditor).not.toContain(countedOrders.key);
    // A counterfactual, so the test cannot pass because the list was empty.
    expect(forOrders.length).toBeGreaterThan(forEditor.length);
  });

  it("AC3: running a report the actor may not run is a 404, not an empty result", async () => {
    // The AC's point is unchanged and is asserted below: an empty 200 would
    // teach the client the report has no data, which is a different and wrong
    // statement. What changed is the refusal's CODE (#998): the listing
    // publishes only the reports a caller may run, so a 403 handed back the set
    // it withheld one guess at a time. The refusal is now the same one an
    // unknown key gets — see AC4 immediately below, which is now the same
    // answer by design.
    const editor = await asAdmin(app, ["content:manage"]);
    const refused = await run(editor.cookie, countedOrders.key, CLOSED);
    expect(refused.statusCode).toBe(404);
    expect(refused.json().error.code).toBe("NOT_FOUND");
    expect(refused.statusCode).not.toBe(200);
  });

  it("AC4: an unknown report key is a keyed 404", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const missing = await run(admin.cookie, "commerce.no_such_report", CLOSED);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("NOT_FOUND");
  });

  it("AC5: a row-heavy report paginates and reports the total", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const page = await run(admin.cookie, manyRows.key, { ...CLOSED, page: "2", pageSize: "10" });
    expect(page.statusCode).toBe(200);
    const body = page.json();
    expect(body.rows).toHaveLength(10);
    expect(body.rows[0].n).toBe(10);
    expect(body.total).toBe(25);
    // `rowCount` is the whole report; `total` is what the paging counted. The
    // two agree here and the CSV path is never paginated, which is how a
    // client reconciles against the totals.
    expect(body.rowCount).toBe(25);
  });

  it("AC3 of T43.1a: a filter the report does not declare is refused, not ignored", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const refused = await run(admin.cookie, countedOrders.key, { ...CLOSED, brand: "brand-x" });
    expect(refused.statusCode).toBe(400);
  });

  it("serves CSV from the declared columns, with every row", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const csv = await run(admin.cookie, manyRows.key, { ...CLOSED, format: "csv" });
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.body.split("\r\n")).toHaveLength(26); // header + 25 rows, unpaginated
  });
});

describe("T43.1c — period-aware caching", () => {
  it("AC1: a closed period run twice does not re-query", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await paidOrder(ROOT_ORGANIZATION_ID, 1000);

    const first = await run(admin.cookie, countedOrders.key, CLOSED);
    const second = await run(admin.cookie, countedOrders.key, CLOSED);
    expect(first.json().cache.cached).toBe(false);
    expect(second.json().cache.cached).toBe(true);
    // The assertion is the RUN COUNT, not the flag: a cache that reported a hit
    // while still querying would satisfy the flag and none of the point.
    expect(runs.counted).toBe(1);
  });

  it("AC2: a closed period is kept far longer than an open one", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const closed = await run(admin.cookie, countedOrders.key, CLOSED);
    const open = await run(admin.cookie, countedOrders.key, openWindow());

    expect(closed.json().cache.periodClosed).toBe(true);
    expect(closed.json().cache.ttlSeconds).toBe(CLOSED_PERIOD_TTL);
    expect(open.json().cache.periodClosed).toBe(false);
    // The definition's own freshness tolerance, not a global TTL — which is
    // the whole reason the policy is per report.
    expect(open.json().cache.ttlSeconds).toBe(countedOrders.cachePolicy.openPeriodTtlSeconds);
  });

  it("AC3: two operators with different scopes never share a cache entry", async () => {
    // The single most damaging bug this milestone can ship. Asserted by the
    // NUMBERS on both sides, so a pass cannot come from an empty result.
    const orgA = await organization("alpha");
    const orgB = await organization("beta");
    await paidOrder(orgA, 1000);
    await paidOrder(orgB, 7000);
    await paidOrder(orgB, 500);

    const admin = await asAdmin(app, ["orders:manage"]);
    await memberOf(admin.id, orgA);
    await memberOf(admin.id, orgB);

    const inA = await app.inject({
      method: "GET",
      url: `/admin/reports/${countedOrders.key}?from=${CLOSED.from}&to=${CLOSED.to}`,
      headers: { cookie: admin.cookie, "x-organization": await organizationKey(orgA) },
    });
    const inB = await app.inject({
      method: "GET",
      url: `/admin/reports/${countedOrders.key}?from=${CLOSED.from}&to=${CLOSED.to}`,
      headers: { cookie: admin.cookie, "x-organization": await organizationKey(orgB) },
    });

    expect(inA.json().rows[0]).toMatchObject({ orders: 1, netMinor: 1000 });
    expect(inB.json().rows[0]).toMatchObject({ orders: 2, netMinor: 7500 });
    // Both were computed: neither was served the other's entry.
    expect(runs.counted).toBe(2);
  });

  it("AC4: an invalidation hook retires the cached answer for that dataset", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await paidOrder(ROOT_ORGANIZATION_ID, 1000);
    await run(admin.cookie, countedOrders.key, CLOSED);
    expect(runs.counted).toBe(1);

    // What a backdated order does: the closed period's answer changed, so
    // every cached answer derived from orders in this organisation is retired.
    await paidOrder(ROOT_ORGANIZATION_ID, 4000);
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");

    const after = await run(admin.cookie, countedOrders.key, CLOSED);
    expect(runs.counted).toBe(2);
    expect(after.json().rows[0]).toMatchObject({ orders: 2, netMinor: 5000 });
  });

  it("AC5: a hard refresh bypasses the cache and repopulates it", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await paidOrder(ROOT_ORGANIZATION_ID, 1000);
    await run(admin.cookie, countedOrders.key, CLOSED);
    const forced = await run(admin.cookie, countedOrders.key, { ...CLOSED, refresh: "hard" });
    expect(runs.counted).toBe(2);
    expect(forced.json().cache.cached).toBe(false);

    const afterwards = await run(admin.cookie, countedOrders.key, CLOSED);
    expect(afterwards.json().cache.cached).toBe(true);
    expect(runs.counted).toBe(2);
  });

  it("AC6: the response says whether it came from cache and how old it is", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await run(admin.cookie, countedOrders.key, CLOSED);
    const cached = (await run(admin.cookie, countedOrders.key, CLOSED)).json();
    expect(cached.cache.cached).toBe(true);
    expect(typeof cached.cache.cachedAt).toBe("string");
    expect(cached.cache.ageSeconds).toBeGreaterThanOrEqual(0);
  });

  it("AC7: the two calendars never share an entry", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await paidOrder(ROOT_ORGANIZATION_ID, 1000);
    const gregory = await run(admin.cookie, countedOrders.key, {
      ...CLOSED,
      calendar: "gregory",
    });
    const persian = await run(admin.cookie, countedOrders.key, {
      ...CLOSED,
      calendar: "persian",
    });
    expect(gregory.json().calendar).toBe("gregory");
    expect(persian.json().calendar).toBe("persian");
    // A cached Esfand result served to a Gregorian request is a wrong number
    // that looks right; both must be computed.
    expect(runs.counted).toBe(2);
  });

  it("the filters are part of the key — a different filter is a different answer", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    await run(admin.cookie, countedOrders.key, { ...CLOSED, note: "one" });
    await run(admin.cookie, countedOrders.key, { ...CLOSED, note: "two" });
    expect(runs.counted).toBe(2);
  });
});

describe("T43.1e — scope by construction", () => {
  it("AC1: a scoped operator's aggregate covers exactly what they could have listed", async () => {
    const orgA = await organization("alpha");
    const orgB = await organization("beta");
    await paidOrder(orgA, 1000);
    await paidOrder(orgA, 2000);
    await paidOrder(orgB, 9999);

    const admin = await asAdmin(app, ["orders:manage"]);
    await memberOf(admin.id, orgA);

    const answer = await app.inject({
      method: "GET",
      url: `/admin/reports/${countedOrders.key}?from=${CLOSED.from}&to=${CLOSED.to}`,
      headers: { cookie: admin.cookie, "x-organization": await organizationKey(orgA) },
    });
    // The comparison is against the LIST's own row count, which is the only
    // honest assertion for an aggregate: a total is one number and looks
    // correct whatever it summed.
    const listed = await prisma.order.count({ where: { organizationId: orgA } });
    expect(answer.json().rows[0].orders).toBe(listed);
    expect(listed).toBe(2);
  });

  it("AC3: an unscoped report needs its own permission and its use is audited", async () => {
    const orders = await asAdmin(app, ["orders:manage"]);
    const auditor = await asAdmin(app, ["audit:read"]);

    // `audit.report` is a different right from `orders.report`: an operator who
    // may read the shop's own reports does not thereby get the instance-wide one.
    // 404 since #998 — a report an operator may not run is hidden, not refused
    // by name. The claim here is about the RIGHT being separate, and it holds
    // either way: the same caller who is refused one report runs the other.
    expect((await run(orders.cookie, unscopedTotals.key, CLOSED)).statusCode).toBe(404);
    expect((await run(auditor.cookie, unscopedTotals.key, CLOSED)).statusCode).toBe(200);
    expect(runs.unscoped).toBe(1);

    const recorded = await prisma.auditLog.findFirst({
      where: { action: AuditAction.ReportUnscopedRun, actorId: auditor.id },
    });
    // An unrestricted aggregate leaves no other trace — the rows are unchanged
    // — so without this there is no way to answer "who took a total over
    // everything".
    expect(recorded).not.toBeNull();
    expect((recorded!.metadata as { report: string }).report).toBe(unscopedTotals.key);
  });

  it("AC4: the scope IS the shared helper's answer, for every grant set", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    const scope = await import("../../src/services/authz/scope.js");
    const { resolveScope } = await import("../../src/services/reports/report.service.js");

    // Not a spy: an ES module namespace cannot be reassigned, and a spy that
    // could be installed would prove only that a name was called. This asserts
    // the VALUE — for each grant set the report's narrowing is byte-identical
    // to what `scopedQuery` returns for the list path, including the org half.
    for (const grants of [
      ["orders.report"],
      ["orders.report:all_orgs"],
      ["*.report"],
      ["orders.*"],
    ]) {
      const fromEngine = resolveScope(countedOrders, {
        id: admin.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants,
      });
      const fromHelper = scope.scopedQuery(
        grants,
        "orders.report",
        "id",
        Prisma.raw('"id"'),
        admin.id,
        ROOT_ORGANIZATION_ID,
      );
      expect({ ...fromEngine, sql: undefined }).toEqual({ ...fromHelper, sql: undefined });
    }
  });

  it("an :all_orgs grant widens the report exactly as it widens a list", async () => {
    const orgA = await organization("alpha");
    await paidOrder(orgA, 1000);
    await paidOrder(ROOT_ORGANIZATION_ID, 5000);
    const admin = await asAdmin(app, ["orders:manage"]);

    // The observable half of AC4: the suffix that widens a LIST across
    // organisations widens the aggregate by the same amount, because both read
    // the same predicate rather than two copies of it.
    const narrow = await runReport(
      { key: countedOrders.key, from: CLOSED.from, to: CLOSED.to },
      {
        id: admin.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants: ["orders.report"],
      },
    );
    const wide = await runReport(
      { key: countedOrders.key, from: CLOSED.from, to: CLOSED.to },
      {
        id: admin.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants: ["orders.report:all_orgs"],
      },
    );
    expect(narrow.rows[0]!.orders).toBe(1);
    expect(wide.rows[0]!.orders).toBe(2);
    // And they did not share a cache entry on the way (T43.1c AC3 again, by a
    // different axis: the org REACH is part of the key too).
    expect(runs.counted).toBe(2);
  });

  it("refuses an :own grant on a report whose model has no operator-owner column", async () => {
    const admin = await asAdmin(app, ["orders:manage"]);
    // Narrowing an order aggregate by `user_id` would count the operator's own
    // PURCHASES; widening the grant to `all` would hand a deliberately-narrowed
    // operator the whole shop. Neither is an answer, so the caller is told no.
    await expect(
      runReport(
        { key: countedOrders.key, from: CLOSED.from, to: CLOSED.to },
        { id: admin.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["orders.report:own"] },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

/** The header the acting organisation is chosen with. */
async function organizationKey(organizationId: string): Promise<string> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { key: true },
  });
  return org.key;
}
