import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { cursorOrderBy, cursorPage, cursorWhere, resolveCursor } from "../../src/utils/cursor.js";

/**
 * Paging by cursor against a real table (M80 T80.7 AC3).
 *
 * The codec is unit-tested beside it. What only a database can show is the
 * order: that `(key, id)` is total where the key alone is not, and that a row
 * written above the reader's position does not move the rows below it. Any
 * table with a timestamp and an id will do; this one needs one column to make
 * a row.
 */
const LIST = "test.subscribers";
const COLUMNS = { key: "createdAt" } as const;

async function readAll(limit: number, between?: (page: number) => Promise<void>) {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let page = 1; page < 50; page++) {
    const resolved = resolveCursor(LIST, { cursor, limit });
    const rows = await prisma.newsletterSubscriber.findMany({
      where: cursorWhere(resolved.after, COLUMNS),
      orderBy: cursorOrderBy(COLUMNS),
      take: resolved.take,
    });
    const answer = cursorPage(LIST, rows, resolved, (row) => ({ key: row.createdAt, id: row.id }));
    expect(answer.items.length).toBeLessThanOrEqual(limit);
    seen.push(...answer.items.map((row) => row.email));
    if (answer.nextCursor === null) return seen;
    cursor = answer.nextCursor;
    await between?.(page);
  }
  throw new Error("the list never ended");
}

describe("paging a table by cursor", () => {
  beforeEach(async () => {
    await resetDatabase();
    const shared = new Date("2026-10-10T12:00:00.000Z");
    await prisma.newsletterSubscriber.createMany({
      data: [
        // Seven rows written in one instant: the case a key-only cursor loses.
        ...Array.from({ length: 7 }, (_, n) => ({
          email: `same-${n}@example.com`,
          createdAt: shared,
        })),
        { email: "older@example.com", createdAt: new Date("2026-10-09T12:00:00.000Z") },
        { email: "newer@example.com", createdAt: new Date("2026-10-11T12:00:00.000Z") },
      ],
    });
  });

  it("returns every row once when rows share a timestamp, at every page size (AC3)", async () => {
    const expected = (
      await prisma.newsletterSubscriber.findMany({ orderBy: cursorOrderBy(COLUMNS) })
    ).map((row) => row.email);
    expect(expected).toHaveLength(9);
    expect(expected[0]).toBe("newer@example.com");
    expect(expected.at(-1)).toBe("older@example.com");

    for (const limit of [1, 2, 3, 4, 7, 9, 20]) {
      expect(await readAll(limit), `limit ${limit}`).toEqual(expected);
    }
  });

  it("does not repeat or skip a row when one is written above the reader", async () => {
    const before = (
      await prisma.newsletterSubscriber.findMany({ orderBy: cursorOrderBy(COLUMNS) })
    ).map((row) => row.email);

    const seen = await readAll(3, async (page) => {
      await prisma.newsletterSubscriber.create({
        data: {
          email: `arrived-${page}@example.com`,
          createdAt: new Date(Date.UTC(2026, 10, page)),
        },
      });
    });

    // With page numbers the same read returns the third row twice.
    expect(seen).toEqual(before);
  });
});
