import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * A filter's index claim, checked against the PLANNER (M44 T44.6c AC2).
 *
 * ## Why this file exists beside the boot guard
 *
 * The boot guard proves the index EXISTS. That is necessary and it is not the
 * claim: a filter can name a real index whose predicate the planner will never
 * use it for — a leading wildcard, a cast that does not match the expression,
 * a column buried behind an `OR`. The declaration would be true and useless.
 *
 * So the claim is checked where it is actually settled: `EXPLAIN`, against a
 * dataset large enough that the planner has a real choice, with `ANALYZE` run
 * first so it makes that choice from statistics rather than from defaults.
 *
 * ## Why not timing
 *
 * A stopwatch passes on a fast box with a sequential scan still in it, and
 * fails on a busy one with nothing wrong. The plan does not move with the
 * machine.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { allFilters } = await import("../../src/services/content/filters/registry.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");
type Sql = ReturnType<typeof Prisma.sql>;

/**
 * Enough products that a sequential scan is measurably the wrong plan.
 *
 * Four thousand across two hundred brands: selective enough that an index scan
 * on `brand` is clearly right, and large enough that Postgres stops treating
 * the whole table as free.
 */
const PRODUCTS = 4000;

async function seed(): Promise<void> {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  await prisma.$executeRawUnsafe(
    `
    INSERT INTO entries (id, content_type_id, title, slug, url_encode, locale, status, data, path, translation_group_id, created_at, updated_at)
    SELECT
      'perf-' || i,
      $1,
      'product ' || i,
      'product-' || i,
      'product-' || i,
      'en',
      'PUBLISHED',
      jsonb_build_object(
        'price_cents', (i * 37) % 500000,
        'compare_at_cents', (i * 41) % 600000,
        'brand', 'brand-' || (i % 200),
        'availability', CASE WHEN i % 3 = 0 THEN 'in_stock' ELSE 'sold' END,
        'color', 'colour-' || (i % 17)
      ),
      '/perf-' || i || '/',
      'perf-group-' || i,
      NOW(),
      NOW()
    FROM generate_series(1, ${PRODUCTS}) AS i
  `,
    type.id,
  );
  await prisma.$executeRawUnsafe("ANALYZE entries");
}

/** The plan for a predicate, run against the seeded catalogue. */
async function planFor(predicate: Sql): Promise<string> {
  const rows = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`
    EXPLAIN SELECT id FROM entries WHERE status = 'PUBLISHED' AND (${predicate})
  `);
  return rows.map((r) => r["QUERY PLAN"]).join("\n");
}

beforeAll(async () => {
  await resetDatabase();
  await seed();
});

describe("M44 T44.6c AC2 — a filter's index claim is checked by the planner", () => {
  /** A representative value per filter, so the plan is the one a real request produces. */
  const SAMPLES: Record<string, unknown> = {
    brand: "brand-7",
    availability: "in_stock",
    // SELECTIVE values on purpose. A range matching forty per cent of the table
    // is one Postgres is right to answer with a sequential scan, so asserting
    // an index there would be asserting that the planner is wrong. The claim
    // being tested is "when this filter narrows, it narrows through its index".
    price_min: 480_000,
    price_max: 20_000,
  };

  const claiming = allFilters().filter((f) => f.index.kind === "index" && f.key in SAMPLES);

  it("has filters to check, so this file is not vacuously green", () => {
    expect(claiming.length).toBeGreaterThanOrEqual(4);
  });

  it.each(claiming.map((f) => [f.key, f] as const))(
    "%s uses the index it declares",
    async (_key, filter) => {
      const declared = (filter.index as { name: string }).name;
      // `toSql` takes the request's context since #933; these filters are the
      // declared catalog ones and name no content-type field, so it is empty.
      const plan = await planFor(
        filter.toSql(filter.parse(SAMPLES[filter.key]), {
          fieldKeys: new Set<string>(),
          variantFieldKeys: new Set<string>(),
        }),
      );
      expect(
        plan,
        `"${filter.key}" declares "${declared}" and the planner did not use it:\n${plan}`,
      ).toContain(declared);
    },
  );

  it("the harness can tell an index scan from a sequential one", async () => {
    // A predicate no index serves. If this came back naming an index, every
    // assertion above would be passing for a reason unrelated to the indexes
    // they name.
    const plan = await planFor(Prisma.sql`data->>'colour_nobody_indexed' = 'x'`);
    expect(plan).toMatch(/Seq Scan on entries/);
  });
});

describe("M44 T44.6c AC3 — an unindexed filter is bounded by the surface's size", () => {
  it("refuses on a surface larger than the filter's declared bound", async () => {
    const { assertWithinBounds } = await import("../../src/services/content/filters/registry.js");
    const unindexed = allFilters().find((f) => f.index.kind === "unindexed");
    expect(unindexed, "there is an unindexed filter to bound").toBeDefined();
    const max = (unindexed!.index as { maxRows: number }).maxRows;

    // Inside the bound: allowed.
    expect(() => assertWithinBounds({ [unindexed!.key]: "x" }, max)).not.toThrow();
    // Beyond it: refused, naming the filter rather than timing out.
    expect(() => assertWithinBounds({ [unindexed!.key]: "x" }, max + 1)).toThrow();
    // An INDEXED filter is never bounded — the bound exists because there is no
    // index, so applying it to one that has an index would be arbitrary.
    const indexed = allFilters().find((f) => f.index.kind === "index")!;
    expect(() => assertWithinBounds({ [indexed.key]: "x" }, max * 1000)).not.toThrow();
  });
});
