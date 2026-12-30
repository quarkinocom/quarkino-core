import { expect, vi } from "vitest";
import { prisma } from "./db.js";

/**
 * Waits until `count` sessions of this database wait on a lock: the rendezvous
 * of a race a test makes by holding a row in a transaction of its own. It waits
 * for the state, never for a time.
 */
export async function untilBlocked(count: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(row!.n).toBeGreaterThanOrEqual(count);
    },
    { timeout: 10_000, interval: 20 },
  );
}
