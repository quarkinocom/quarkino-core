import { prisma } from "../../database/prisma.js";

export interface IpBlockDayCount {
  /** The civil day in the zone asked for, `YYYY-MM-DD`. */
  date: string;
  createdByKind: string;
  count: number;
}

/**
 * Blocks made since `since`, counted by civil day of `timeZone` and by who made
 * them. Counted in the database: an attack is thousands of rows for one day.
 * `created_at` is a zoneless UTC timestamp, hence the two conversions.
 */
export function countIpBlocksByDay(since: Date, timeZone: string): Promise<IpBlockDayCount[]> {
  return prisma.$queryRaw<IpBlockDayCount[]>`
    SELECT to_char(("created_at" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS "date",
           "created_by_kind" AS "createdByKind",
           count(*)::int AS "count"
      FROM "ip_blocks"
     WHERE "created_at" >= ${since}
     GROUP BY 1, 2`;
}
