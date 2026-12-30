import pg from "pg";

/**
 * How many statements `run` sends to the database, over every connection of the
 * process. For a test that says a read costs the same however long its answer
 * is: warm the caches with a first call, then compare.
 */
export async function countQueries(run: () => Promise<unknown>): Promise<number> {
  const query = pg.Client.prototype.query;
  let count = 0;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    count += 1;
    return (query as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof query;
  try {
    await run();
  } finally {
    pg.Client.prototype.query = query;
  }
  return count;
}
