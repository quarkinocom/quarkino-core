import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * The price indexes refuse no write (#1130).
 *
 * Four indexes read a price out of an entry's document. They were built on
 * `(data->>'price_cents')::int`, and an index expression runs on every write
 * its predicate admits: two of them admit every write of every entry, so any
 * row whose `price_cents` or `compare_at_cents` was not an integer could not be
 * saved. Proved before the fix, in a rolled-back transaction on the old
 * indexes: `"on request"` and `1250.5` each aborted the INSERT with `invalid
 * input syntax for type integer`.
 *
 * The writers that take a price from a person refuse a bad one with the field
 * named (the editor, the importer); this is the layer under them. A row that
 * arrives by any other road — a restored version, a duplicate, legacy data —
 * is stored, and the total key reads its price as NULL.
 */
vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { intKeySql } = await import("../../src/repositories/catalog/price-key.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");

beforeEach(async () => {
  await resetDatabase();
});

describe("the total price key (#1130)", () => {
  it("stores a row whatever its price keys hold, and reads each as the integer it is, or NULL", async () => {
    const type = await prisma.contentType.create({
      data: { key: "anything", name: "Anything", kind: "COLLECTION" },
    });
    const cases: [unknown, number | null][] = [
      ["on request", null],
      [1250.5, null],
      [1250, 1250],
      ["1250", 1250],
      [-40, -40],
      [999_999_999, 999_999_999],
      [1_000_000_000, null],
      [true, null],
    ];
    for (const [index, [price]] of cases.entries()) {
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: `row ${index}`,
          slug: `row-${index}`,
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { price_cents: price, compare_at_cents: price } as never,
        },
      });
    }

    const read = await prisma.$queryRaw<
      { slug: string; price: number | null; was: number | null }[]
    >(
      Prisma.sql`SELECT slug, ${intKeySql("price_cents")} AS price, ${intKeySql("compare_at_cents")} AS was
                 FROM entries ORDER BY created_at, slug`,
    );
    expect(read.map((r) => [r.price, r.was])).toEqual(cases.map(([, key]) => [key, key]));
  });

  it("is the expression every price index is built on", async () => {
    // The planner uses an expression index only for a query writing the same
    // tree, so an index and a reader that drifted apart would still both pass
    // their own tests. Read back from the catalogue rather than restated.
    const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE tablename = 'entries'
        AND indexname IN ('entries_price_cents_idx', 'entries_compare_at_cents_idx',
                          'entries_published_price_asc_idx', 'entries_published_price_desc_idx')
      ORDER BY indexname`;
    expect(rows.map((r) => r.indexname)).toEqual([
      "entries_compare_at_cents_idx",
      "entries_price_cents_idx",
      "entries_published_price_asc_idx",
      "entries_published_price_desc_idx",
    ]);
    for (const { indexname, indexdef } of rows) {
      expect(indexdef, indexname).toMatch(
        /CASE\s+WHEN \(\(data ->> '\w+'::text\) ~ '\^-\?\[0-9\]\{1,9\}\$'::text\)/,
      );
      expect(indexdef, indexname).not.toMatch(/\(\(\(data ->> '\w+'::text\)\)::integer\)\)$/);
    }
  });
});
