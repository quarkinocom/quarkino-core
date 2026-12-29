import { beforeAll, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Every catalogue sort is read off an index (#11).
 *
 * `20260922110000_entries_published_listing_index` gives each of the first
 * four sorts an index whose order IS the sort, so the first page is read off it and
 * the other pieces' documents are never opened. Before it, three of the four
 * ranked every published product's `data` — 21 ms a query on 2 000 products,
 * and a storefront p95 of 55 ms against a 50 ms budget.
 *
 * ## What would break it without anybody noticing
 *
 * The planner matches an ORDER BY to an index by its expression tree. Edit an
 * expression in `SORTS` — a `::boolean` where the index has a `CASE`, a
 * `NULLS FIRST` where it has `NULLS LAST` — and nothing fails: the query still
 * returns the right rows, in the right order, by sorting them again. The page
 * gets slower and every test of what it returns stays green.
 *
 * So this asks the planner the one question the migration answers: with
 * sorting switched off, can this ORDER BY still be satisfied? If an index
 * matches, the plan has no Sort node. If none does, Postgres sorts anyway —
 * a disabled plan node is penalised, not forbidden — and the Sort node is
 * there to see. That makes the answer independent of the table's size, where
 * a free choice on a test-sized table would be a coin toss.
 *
 * The SQL asserted on is the SQL the service sends, captured from the
 * anonymous listing: that is the reader the partial predicate was written for.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { searchProducts } = await import("../../src/services/catalog/product-query.service.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");
type Sql = ReturnType<typeof Prisma.sql>;

/**
 * Two thousand, each a kilobyte: the volume the budgets are measured over. On
 * two hundred small ones, a search compares the stored text of every product for less than the trigram
 * index costs to open (#297), and the planner is right not to open it.
 */
const PRODUCTS = 2000;

async function seed(): Promise<void> {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  await prisma.$executeRawUnsafe(
    `
    INSERT INTO entries (id, content_type_id, title, slug, url_encode, locale, status, published_at, data, path, translation_group_id, created_at, updated_at)
    SELECT
      'sort-' || i,
      $1,
      'product ' || i,
      'product-' || i,
      'product-' || i,
      'en',
      'PUBLISHED',
      NOW() - (i || ' minutes')::interval,
      jsonb_build_object('price_cents', (i * 37) % 5000, 'featured', i % 110 = 0, 'body', repeat(md5(i::text), 32)),
      '/sort-' || i || '/',
      'sort-group-' || i,
      NOW(),
      NOW()
    FROM generate_series(1, ${PRODUCTS}) AS i
  `,
    type.id,
  );
  await prisma.$executeRawUnsafe("ANALYZE entries");
}

/** The listing statement the service sends for a sort — the one with the ORDER BY. */
async function listingSqlFor(sort: string): Promise<Sql> {
  const spy = vi.spyOn(prisma, "$queryRaw");
  try {
    await searchProducts({ sort, pageSize: 24 }, null);
    const listing = spy.mock.calls
      .map((call) => call[0] as unknown)
      .find((arg): arg is Sql => arg instanceof Prisma.Sql && arg.sql.includes("ORDER BY"));
    if (!listing) throw new Error(`searchProducts sent no ORDER BY statement for "${sort}"`);
    return listing;
  } finally {
    spy.mockRestore();
  }
}

/** Its plan, with sorting — plain and incremental — off, and sequential scans with it. */
async function unsortedPlanFor(statement: Sql): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL enable_sort = off");
    await tx.$executeRawUnsafe("SET LOCAL enable_incremental_sort = off");
    await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
    const rows = await tx.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN ${statement}`);
    return rows.map((row) => row["QUERY PLAN"]).join("\n");
  });
}

beforeAll(async () => {
  await resetDatabase();
  await seed();
});

describe("#11 — every catalogue sort is read off an index", () => {
  it.each([
    ["newest", "entries_published_listing_idx"],
    ["price_asc", "entries_published_price_asc_idx"],
    ["price_desc", "entries_published_price_desc_idx"],
    ["featured", "entries_published_featured_idx"],
    ["best_selling", "entries_published_best_selling_idx"],
    ["popular", "entries_published_popular_idx"],
  ])("%s is served by %s, with no sort", async (sort, index) => {
    const plan = await unsortedPlanFor(await listingSqlFor(sort));
    expect(plan, `"${sort}" did not read ${index}:\n${plan}`).toContain(index);
    expect(
      plan,
      `"${sort}" still sorts — its ORDER BY no longer matches ${index}:\n${plan}`,
    ).not.toMatch(/\bSort\b/);
  });

  it("the harness sees a sort when no index matches — the pre-#11 featured cast", async () => {
    // The expression `SORTS.featured` had before this migration. Nothing
    // indexes `(data->>'featured')::boolean`, so the plan must show a Sort; if
    // it did not, every assertion above would be passing without having
    // checked anything.
    const listing = await listingSqlFor("featured");
    const drifted = new Prisma.Sql(
      listing.strings.map((part) =>
        part.replace(
          "(CASE data->>'featured' WHEN 'true' THEN true WHEN 'false' THEN false END)",
          "(data->>'featured')::boolean",
        ),
      ),
      listing.values,
    );
    expect(drifted.sql, "the substitution found the featured key").toContain("::boolean");

    // Only the Sort is asserted. The planner may still SCAN the featured index
    // — it is partial on exactly this predicate, so it is a fine source of the
    // rows — but it can no longer hand them over in order.
    const plan = await unsortedPlanFor(drifted);
    expect(plan).toMatch(/\bSort\b/);
  });

  it("a search under three letters is not sent to the trigram index, which holds nothing for it", async () => {
    // A trigram index asked for `LIKE '%a%'` extracts no trigram and reads
    // every entry it holds. On a small table the planner declines it
    // anyway, so a plan here would pass for the wrong reason (seen: it stayed
    // green with the short path removed). What is held instead is the
    // statement: the short query is a `strpos`, which no index serves, and
    // never the `LIKE` the trigram index answers. The bound it carries is
    // S3d in `test/endpoint/public/catalog.test.ts`.
    for (const search of ["p", "pr", "p r"]) {
      const spy = vi.spyOn(prisma, "$queryRaw");
      try {
        await searchProducts({ search, pageSize: 24 }, null);
        const counted = spy.mock.calls
          .map((call) => call[0] as unknown)
          .find((arg): arg is Sql => arg instanceof Prisma.Sql && arg.sql.includes("COUNT(*)"));
        if (!counted) throw new Error("searchProducts sent no COUNT statement");
        expect(counted.sql, `"${search}" is not compared by strpos`).toContain(
          "strpos(search_text",
        );
        expect(counted.sql, `"${search}" reaches the trigram index's LIKE`).not.toContain(
          "search_text LIKE",
        );
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("in stock first is a sort over the matching rows, as its repository note says, not an index read", async () => {
    // No index serves the availability key ahead of a sort's own, by design
    // (`IN_STOCK_FIRST` in product-query.repository.ts). Held here so that an
    // index added for it is noticed, and a claim that one serves it is checked.
    const spy = vi.spyOn(prisma, "$queryRaw");
    try {
      await searchProducts({ inStockFirst: true, pageSize: 24 }, null);
      const listing = spy.mock.calls
        .map((call) => call[0] as unknown)
        .find((arg): arg is Sql => arg instanceof Prisma.Sql && arg.sql.includes("ORDER BY"));
      if (!listing) throw new Error("searchProducts sent no ORDER BY statement");
      expect(listing.sql).toContain("CASE data->>'availability' WHEN 'in_stock' THEN 0 ELSE 1 END");
      expect(await unsortedPlanFor(listing)).toMatch(/\bSort\b/);
    } finally {
      spy.mockRestore();
    }
  });

  it("search reads the trigram index on the search text, not every document", async () => {
    const spy = vi.spyOn(prisma, "$queryRaw");
    try {
      await searchProducts({ search: "product 123", pageSize: 24 }, null);
      const counted = spy.mock.calls
        .map((call) => call[0] as unknown)
        .find((arg): arg is Sql => arg instanceof Prisma.Sql && arg.sql.includes("COUNT(*)"));
      if (!counted) throw new Error("searchProducts sent no COUNT statement");
      const plan = await unsortedPlanFor(counted);
      expect(plan, `search did not read the trigram index:\n${plan}`).toContain(
        "entries_search_text_stored_trgm_idx",
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("returns the page in the order it promises", async () => {
    // The plan says where the rows come from; this says they are the right
    // ones, so the index cannot have been matched by changing what "featured
    // first" means.
    const { rows } = await searchProducts({ sort: "featured", pageSize: 24 }, null);
    const flags = rows.map((row) => (row.data as { featured?: boolean }).featured === true);
    expect(flags.slice(0, flags.filter(Boolean).length).every(Boolean)).toBe(true);
    expect(flags.filter(Boolean).length).toBe(Math.floor(PRODUCTS / 110));

    const { rows: cheapest } = await searchProducts({ sort: "price_asc", pageSize: 24 }, null);
    const prices = cheapest.map((row) => (row.data as { price_cents: number }).price_cents);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });
});
