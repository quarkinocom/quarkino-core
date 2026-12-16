import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The query-cost budget for the report set (M43 T43.2g).
 *
 * ## Why this is a plan-and-count harness, not a latency one
 *
 * `scripts/perf/bench.ts` drives autocannon against a built server and reports
 * p95 latency. That is the right tool for an endpoint's budget and the wrong
 * one here, for two reasons. It is serial by design — several suites competing
 * for one machine's CPU produce numbers that say more about the machine than
 * about the query — and a latency ceiling passes on a fast box with a
 * sequential scan still in it.
 *
 * What does not move with the machine is the QUERY PLAN and the QUERY COUNT.
 * A report that has stopped using its index says so in the plan whatever else
 * is running; a report that has grown an N+1 says so in the count. Both are the
 * failures worth catching. The elapsed time is recorded too, with a ceiling
 * loose enough to catch an accidental O(n²) and not so tight that a busy
 * machine fails a correct query.
 *
 * ## The dataset size is the most important parameter
 *
 * Measuring against twenty rows produces budgets that mean nothing: Postgres
 * will sequentially scan a small table on purpose, because it is faster. The
 * seed below is sized so the planner has a real choice to make, and
 * `ANALYZE` runs before anything is measured so it makes that choice from
 * statistics rather than from defaults.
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

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { PIECE_UNIT_KEY } = await import("../../src/services/inventory/constants.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The reports are the modules' (M76 D76.4): this file runs them with no app.
await composeFirstParty();

/**
 * The seeded dataset. Large enough that a sequential scan is measurably the
 * wrong plan, small enough that the seed itself is not the slow part of the
 * suite. Roughly a year of a shop taking twenty orders a day.
 */
const ORDERS = 6000;
const LINES_PER_ORDER = 2;
const PRODUCTS = 300;
const UNITS = 800;
const MOVEMENTS_PER_UNIT = 3;

/**
 * The declared budget per report.
 *
 * `queries` is the assertion that matters and is exact: a report is a fixed
 * number of statements whatever the data volume, and any growth in it is an
 * N+1. `maxMs` is a sanity ceiling on a machine that may be running two other
 * suites, not a latency target — the endpoint tier targets in
 * `scripts/perf/budget.ts` are where latency is governed.
 */
interface Budget {
  key: string;
  queries: number;
  maxMs: number;
  filters?: Record<string, unknown>;
}

const BUDGETS: Budget[] = [
  // 1 → 2 (#11), both from `loadPaidOrdersForReport`. The second statement
  // reads seven values out of each order's frozen snapshot instead of shipping
  // the whole column to Node, keyed by the ids the scoped first one returned —
  // fixed at two whatever the window holds, and 142 → ~85 ms over a year.
  { key: "tax.vat_by_period", queries: 2, maxMs: 4000 },
  { key: "commerce.sales_by_period", queries: 2, maxMs: 4000 },
  // 2 → 1 (M55 T55.7). The second statement was `windowHasRefunds`, a probe
  // that existed only to decide whether the report could honestly claim to be
  // net. It is now net for real — the returned units are a LEFT JOIN inside the
  // single ranking statement — so the probe is deleted rather than kept for the
  // count's sake.
  { key: "commerce.best_sellers", queries: 1, maxMs: 4000 },
  { key: "commerce.revenue_over_time", queries: 1, maxMs: 4000 },
  { key: "people.customer_value", queries: 1, maxMs: 4000 },
  { key: "catalog.unsold_stock", queries: 1, maxMs: 4000 },
  { key: "catalog.unmet_demand", queries: 3, maxMs: 4000 },
];

const WINDOW = { from: "2026-01-01", to: "2026-12-31" };
let actor: { id: string; organizationId: string; grants: string[] };

/** Everything measured, printed at the end so the numbers reach the record. */
const measurements: { key: string; queries: number; ms: number; rows: number }[] = [];

const uid = () => Math.random().toString(36).slice(2, 10);

beforeAll(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "inventory");

  const user = await prisma.user.create({
    data: { email: `perf-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: ["orders.report", "inventory.report", "users.report", "users.export"],
  };

  const type = await prisma.contentType.create({
    data: { key: `product_${uid()}`, name: "Product", kind: "COLLECTION" },
  });
  const products = await Promise.all(
    Array.from({ length: PRODUCTS }, (_, i) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          slug: `p-${i}-${uid()}`,
          title: `Product ${i}`,
          status: "PUBLISHED",
          data: {},
          organizationId: ROOT_ORGANIZATION_ID,
        },
      }),
    ),
  );

  // Written with `createMany` rather than the repositories: this is a volume
  // fixture, and driving six thousand orders through checkout would make the
  // seed the slowest thing in the repository.
  const orderRows = Array.from({ length: ORDERS }, (_, i) => {
    const day = (i % 360) + 1;
    const at = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000);
    const cents = 1000 + (i % 50) * 100;
    return {
      id: `perf-order-${i}`,
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `PERF-${i}`,
      email: `buyer-${i % 900}@x.com`,
      stateKey: "processing",
      paidAt: at,
      currency: "EUR",
      subtotalCents: cents,
      discountCents: i % 7 === 0 ? 100 : 0,
      shippingCents: 500,
      totalCents: cents - (i % 7 === 0 ? 100 : 0) + 500,
      netCents: cents,
      vatCents: 0,
      refundedCents: 0,
    };
  });
  for (let i = 0; i < orderRows.length; i += 1000) {
    await prisma.order.createMany({ data: orderRows.slice(i, i + 1000) });
  }

  const lineRows = orderRows.flatMap((order, i) =>
    Array.from({ length: LINES_PER_ORDER }, (_, l) => ({
      orderId: order.id,
      productEntryId: products[(i * LINES_PER_ORDER + l) % PRODUCTS]!.id,
      title: `Line ${l}`,
      quantity: 1 + (l % 3),
      unitPriceCents: 500 + (i % 40) * 25,
      netCents: 500 + (i % 40) * 25,
      taxCents: 0,
    })),
  );
  for (let i = 0; i < lineRows.length; i += 2000) {
    await prisma.orderLine.createMany({ data: lineRows.slice(i, i + 2000) });
  }

  const uom = await prisma.unitOfMeasure.findUniqueOrThrow({ where: { key: PIECE_UNIT_KEY } });
  const location = await prisma.stockLocation.findFirstOrThrow({
    where: { organizationId: ROOT_ORGANIZATION_ID, isDefault: true },
  });
  const reason = await prisma.stockReason.findUniqueOrThrow({ where: { key: "delivery" } });
  const unitRows = Array.from({ length: UNITS }, (_, i) => ({
    id: `perf-unit-${i}`,
    organizationId: ROOT_ORGANIZATION_ID,
    translationGroupId: `perf-group-${i}`,
    unitOfMeasureId: uom.id,
    code: `PU-${i}`,
  }));
  await prisma.productUnit.createMany({ data: unitRows });
  const movementRows = unitRows.flatMap((unit, i) =>
    Array.from({ length: MOVEMENTS_PER_UNIT }, (_, m) => ({
      productUnitId: unit.id,
      stockLocationId: location.id,
      quantity: 1,
      kind: "stock_in",
      reasonId: reason.id,
      occurredAt: new Date(Date.UTC(2026, 0, 1) + ((i + m) % 300) * 86_400_000),
      unitCostMinor: 1000 + m * 10,
    })),
  );
  for (let i = 0; i < movementRows.length; i += 2000) {
    await prisma.stockMovement.createMany({ data: movementRows.slice(i, i + 2000) });
  }

  // Unmet demand reads two tables of its own, and a report measured against no
  // rows measures nothing. Half the holds expired (released at or after
  // expiry), half were given up early, so the report has both outcomes to tell
  // apart at volume.
  const holdRows = unitRows.slice(0, 400).map((unit, i) => {
    const expiresAt = new Date(Date.UTC(2026, 0, 1) + (i % 300) * 86_400_000);
    return {
      productEntryId: products[i % PRODUCTS]!.id,
      productUnitId: unit.id,
      status: "RELEASED" as const,
      expiresAt,
      releasedAt: new Date(expiresAt.getTime() + (i % 2 === 0 ? 60_000 : -60_000)),
    };
  });
  await prisma.reservation.createMany({ data: holdRows });
  await prisma.stockWaitlistEntry.createMany({
    data: unitRows.slice(0, 300).map((unit, i) => ({
      productUnitId: unit.id,
      email: `waiter-${i}@x.com`,
      unsubscribeToken: `wt-${i}-${uid()}`,
      createdAt: new Date(Date.UTC(2026, 0, 1) + (i % 300) * 86_400_000),
      ...(i % 3 === 0 ? { notifiedAt: new Date(Date.UTC(2026, 6, 1)) } : {}),
    })),
  });

  // Without this the planner works from defaults and will choose a sequential
  // scan on a table it believes is tiny — which would make every plan
  // assertion below pass or fail for the wrong reason.
  await prisma.$executeRawUnsafe(
    "ANALYZE orders, order_lines, product_units, stock_movements, reservations, stock_waitlist_entries",
  );
}, 300_000);

afterAll(() => {
  // Printed rather than written to a file from inside a test: the record in
  // `docs/endpoints/perf/M43-report-query-budget.md` is committed by hand from
  // a run, so a number in the repository is one somebody looked at.
  console.log(
    "\nM43 report query budget — measured\n" +
      measurements
        .map((m) => `  ${m.key.padEnd(32)} ${m.queries} queries  ${m.ms}ms  ${m.rows} rows`)
        .join("\n"),
  );
});

/** Run a report with every Prisma entry point counted. */
async function measure(budget: Budget): Promise<{ queries: number; ms: number; rows: number }> {
  const spies = [
    vi.spyOn(prisma, "$queryRaw"),
    vi.spyOn(prisma.order, "findMany"),
    vi.spyOn(prisma.order, "count"),
    vi.spyOn(prisma.reservation, "findMany"),
    vi.spyOn(prisma.stockWaitlistEntry, "findMany"),
    vi.spyOn(prisma.productUnit, "findMany"),
  ];
  try {
    const started = Date.now();
    const answer = await runReport(
      { key: budget.key, ...WINDOW, filters: budget.filters, refresh: "hard" },
      actor,
    );
    const ms = Date.now() - started;
    const queries = spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
    return { queries, ms, rows: answer.rowCount };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("T43.2g — the query-cost budget for the set", () => {
  it("AC1/AC2: every report is measured and stays inside its declared budget", async () => {
    for (const budget of BUDGETS) {
      const result = await measure(budget);
      measurements.push({ key: budget.key, ...result });
      // The exact query count is the assertion that catches a regression: a
      // report is a fixed number of statements whatever the data volume, and
      // any growth in it is an N+1 somebody introduced.
      expect(result.queries, `${budget.key} query count`).toBe(budget.queries);
      expect(result.ms, `${budget.key} elapsed`).toBeLessThan(budget.maxMs);
      expect(result.rows, `${budget.key} produced no rows`).toBeGreaterThan(0);
    }
  }, 120_000);

  it("AC3: no unexplained sequential scan of a large table", async () => {
    const plans: { name: string; sql: ReturnType<typeof Prisma.sql> }[] = [
      {
        name: "orders in a window, narrowed by organisation",
        sql: Prisma.sql`SELECT count(*) FROM orders o
                         WHERE o.organization_id = ${ROOT_ORGANIZATION_ID}
                           AND o.paid_at BETWEEN ${new Date("2026-03-01")} AND ${new Date("2026-03-31")}`,
      },
      {
        name: "order lines grouped by product",
        sql: Prisma.sql`SELECT ol.product_entry_id, sum(ol.quantity)
                          FROM order_lines ol
                         WHERE ol.product_entry_id = (SELECT id FROM entries LIMIT 1)
                         GROUP BY ol.product_entry_id`,
      },
    ];

    for (const plan of plans) {
      const rows = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(
        Prisma.sql`EXPLAIN ${plan.sql}`,
      );
      const text = rows.map((r) => r["QUERY PLAN"]).join("\n");
      // A sequential scan of `orders` or `order_lines` at this size is the
      // shape T43.2g exists to prevent: it is fine on a development database
      // and quadratic on a real one.
      expect(text, `${plan.name}\n${text}`).not.toMatch(/Seq Scan on (orders|order_lines)/);
    }
  });

  it("AC4: the indexes' cost on the WRITE path is measured, not only their benefit", async () => {
    // Both new indexes are plain b-trees, so the write cost is one extra entry
    // per insert each. Measured rather than asserted from theory: the number
    // below is what goes in the record beside the read figures.
    const batch = Array.from({ length: 500 }, (_, i) => ({
      id: `write-cost-${i}-${uid()}`,
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `WC-${uid()}-${i}`,
      email: `wc-${i}@x.com`,
      stateKey: "processing",
      paidAt: new Date("2026-06-01T00:00:00Z"),
      currency: "EUR",
      subtotalCents: 100,
      totalCents: 100,
      netCents: 100,
      vatCents: 0,
    }));
    const started = Date.now();
    await prisma.order.createMany({ data: batch });
    const ms = Date.now() - started;
    measurements.push({ key: "write: 500 orders (indexed)", queries: 1, ms, rows: 500 });
    // A ceiling, not a target: what matters is that maintaining two more b-tree
    // entries per order has not turned an insert into something an operator
    // would notice. Six thousand rows already sit behind it.
    expect(ms).toBeLessThan(5000);
  }, 60_000);
});
