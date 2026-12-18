import { createHash, randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { reportRunQueue } from "../../lib/queue/queues.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { PeriodOptions, Granularity } from "./period.js";
import type { ReportDefinition } from "./types.js";

/**
 * Heavy reports as jobs (M43 T43.1d).
 *
 * A report over a year of orders must not hold an HTTP connection, and an
 * operator should not be watching a spinner to find out how long it takes. So
 * a heavy run returns a HANDLE, the work happens on the queue, and the result
 * lands in the same cache every other run reads — which is what makes the
 * third request for the same thing an ordinary cache hit rather than a third
 * job.
 *
 * ## Deduplication is the property that matters
 *
 * Three operators opening the same screen must not start three identical
 * year-wide aggregates. The handle id is a hash of the CACHE KEY, so two
 * identical requests produce the same id, and the id is used as BullMQ's
 * `jobId` — enqueuing the second is a no-op and both callers wait on the same
 * work. Without this a slow report becomes a self-inflicted load test.
 */

const STATUS_PREFIX = "report:v1:run:";

/** A handle lives long enough to be polled, not long enough to be storage. */
const STATUS_TTL = 60 * 60 * 6;

export type ReportRunStatus = "queued" | "running" | "ready" | "failed";

export interface ReportRunRecord {
  id: string;
  key: string;
  status: ReportRunStatus;
  /** Why it failed, in the operator's terms. Absent otherwise. */
  reason?: string;
  /** Where the result landed, so a ready handle is one cache read away. */
  cacheKey: string;
  /**
   * What was asked for. The handle read re-prepares the run from these, both
   * to present the right window and — the security half — to check that the
   * caller's OWN prepared cache key is the one this handle names. A handle is
   * therefore not a bearer token for somebody else's aggregate: guessing the
   * id gets you a 404 unless your scope would have produced the same key.
   */
  request: {
    fromDay: string;
    toDay: string;
    granularity: Granularity;
    calendar: PeriodOptions["calendar"];
    filters: Record<string, unknown>;
  };
}

/** The payload a queued run carries. Ids only — never a result, never PII. */
export interface ReportRunJob {
  handleId: string;
  key: string;
  fromDay: string;
  toDay: string;
  granularity: Granularity;
  calendar: PeriodOptions["calendar"];
  filters: Record<string, unknown>;
  actorId: string;
  organizationId: string;
}

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Test seam — drop the memoised connection so a suite can swap it. */
export function resetReportRunClient(): void {
  client = undefined;
}

/**
 * Where a report sits in the queue when several heavy runs compete.
 *
 * Lower runs first. The scale is deliberately small and named rather than
 * numeric at the call site, because the ordering is an argument — by who is
 * blocked waiting, not by what a query costs.
 */
export const QUEUE_PRIORITY = {
  /** Money read against a deadline: revenue, tax, sales. */
  Money: 1,
  /** Returns and claims (M40) — an ops queue somebody is working through. */
  Returns: 2,
  /** Merchandising: best sellers, unsold stock, unmet demand. */
  Merchandising: 3,
  /** Slow-moving aggregates nobody is sitting in front of. */
  Background: 4,
} as const;

export const DEFAULT_QUEUE_PRIORITY: number = QUEUE_PRIORITY.Merchandising;

/** The handle id for a cache key. Same request in, same handle out. */
export function handleIdFor(cacheKey: string): string {
  return createHash("sha1").update(cacheKey).digest("hex").slice(0, 24);
}

export async function readRunRecord(id: string): Promise<ReportRunRecord | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(`${STATUS_PREFIX}${id}`);
    return raw ? (JSON.parse(raw) as ReportRunRecord) : null;
  } catch {
    return null;
  }
}

/**
 * Claim the handle, atomically.
 *
 * `SET NX` is what makes AC2 true against genuinely concurrent requests rather
 * than merely sequential ones: read-then-write races, and two operators hitting
 * the same screen at the same instant is the case the AC is about. Exactly one
 * caller gets the claim and enqueues; the other reads the record it wrote.
 *
 * It is the only line. BullMQ's `jobId` deduplication was a second one until
 * F-255: a duplicate `add` with an existing id is a no-op, and the queue keeps a
 * finished job's id for a day, so the same id also refused the handle's next,
 * legitimate run. Each claim now names its own job.
 *
 * Returns false when somebody else already holds the handle, and true (with no
 * Redis at all) when there is nothing to race against.
 */
export async function claimRunRecord(record: ReportRunRecord): Promise<boolean> {
  const redis = getClient();
  if (!redis) return true;
  try {
    const claimed = await redis.set(
      `${STATUS_PREFIX}${record.id}`,
      JSON.stringify(record),
      "EX",
      STATUS_TTL,
      "NX",
    );
    return claimed === "OK";
  } catch {
    // A cache that cannot answer must not stop a report being produced; the
    // duplicate `add` that may follow is caught by the job id.
    return true;
  }
}

/** Drop a handle, so a failed run can be started again. */
export async function clearRunRecord(id: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(`${STATUS_PREFIX}${id}`);
  } catch {
    // best-effort
  }
}

export async function writeRunRecord(record: ReportRunRecord): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(`${STATUS_PREFIX}${record.id}`, JSON.stringify(record), "EX", STATUS_TTL);
  } catch {
    // Best-effort. A handle nobody can read degrades to "run it again", which
    // is worse than useful but far better than a failed request.
  }
}

/** The handle a run must be polled with, or read from if it already exists. */
export async function requireRunRecord(id: string): Promise<ReportRunRecord> {
  const record = await readRunRecord(id);
  if (!record) throw new NotFoundError({ messageKey: "report.run_not_found" });
  return record;
}

/**
 * Should this run go to the queue?
 *
 * Two ways in: the definition says so, or the requested window is longer than
 * the definition's own threshold. The second is what stops a report that is
 * ordinarily instant from blocking a request when somebody asks it for five
 * years at a time.
 */
export function shouldQueue(def: ReportDefinition, windowDays: number): boolean {
  if (def.heavy === true) return true;
  return def.heavyAboveDays !== undefined && windowDays > def.heavyAboveDays;
}

/**
 * Start (or join) a queued run.
 *
 * `jobId` is the handle, so a second identical request while the first is
 * still running enqueues nothing and both callers poll the same handle.
 * `priority` decides the order when several heavy runs compete — see
 * {@link QUEUE_PRIORITY} for what the ordering is by.
 */
export async function enqueueRun(
  job: ReportRunJob,
  cacheKey: string,
  priority: number = DEFAULT_QUEUE_PRIORITY,
): Promise<ReportRunRecord> {
  const existing = await readRunRecord(job.handleId);
  // A run already queued or running is the answer. A FAILED one is started
  // again, so a transient failure does not become permanent; and so is a READY
  // one (F-255): every caller reaches here having found no answer to serve, so
  // a ready record outlived its answer and records nothing any more.
  if (existing && (existing.status === "queued" || existing.status === "running")) {
    return existing;
  }
  if (existing) await clearRunRecord(job.handleId);
  const record: ReportRunRecord = {
    id: job.handleId,
    key: job.key,
    status: "queued",
    cacheKey,
    request: {
      fromDay: job.fromDay,
      toDay: job.toDay,
      granularity: job.granularity,
      calendar: job.calendar,
      filters: job.filters,
    },
  };
  // Exactly one caller wins the claim; anybody racing it is served the record
  // the winner wrote rather than starting a second identical aggregate.
  if (!(await claimRunRecord(record))) {
    return (await readRunRecord(job.handleId)) ?? record;
  }
  // A job id per claim, not the handle alone (F-255): the queue keeps a
  // finished job for a day, and an `add` under its id is then a silent no-op,
  // so the second run of a handle would never start. The claim above is what
  // keeps one job per handle at a time.
  await reportRunQueue.add("run", job, { jobId: `${job.handleId}-${randomUUID()}`, priority });
  return record;
}
