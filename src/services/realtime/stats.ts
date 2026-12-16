import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { RealtimeStoreError, withStore } from "./log.js";

/**
 * What an operator sees of the layer (M81 T81.4): per process, what it holds
 * and what it said and could not say in the last hour.
 *
 * Connections live in whichever API process the balancer chose, and events are
 * published by the worker as well, so no process can answer for the instance
 * alone. Each process that has had something to do with the layer (a
 * connection, a publish) writes a small report of itself to one Redis hash
 * every ten seconds; the operator's view reads the hash, drops what was not
 * renewed for three periods (a process that died says nothing more), and puts
 * the answering process's own figures in live.
 *
 * The counts are kept in memory and reported, not incremented in the store per
 * event: a publish per piece of text must not become two round trips, and the
 * count of what could not be published because the store was down cannot be
 * kept in the store.
 */

export const REPORT_EVERY_MS = 10_000;
/** A report older than this is of a process that is gone. */
export const REPORT_STALE_MS = REPORT_EVERY_MS * 3;
const REPORTS_KEY = "rt:procs";

// ---------------------------------------------------------------------------
// The last hour, in this process
// ---------------------------------------------------------------------------

export const COUNTERS = [
  /** Events appended to a topic's log. */
  "published",
  /** Not published: the layer, or the kind's own feature, was switched off. */
  "droppedFeatureOff",
  /** Not published: the store could not be reached. */
  "droppedStoreUnreachable",
  /** Dropped from a slow reader's queue, on a kind where only the latest matters. */
  "droppedSlowReader",
  /** Readers disconnected for not keeping up (`rt.lagging`). */
  "laggingDisconnects",
  /** Connections refused: the person held as many as one may (429). */
  "refusedPerPerson",
  /** Connections refused: the process held as many as it may (503). */
  "refusedPerProcess",
] as const;

export type RealtimeCounter = (typeof COUNTERS)[number];
export type LastHour = Record<RealtimeCounter, number>;

const MINUTE_MS = 60_000;
const MINUTES = 60;

interface Bucket {
  minute: number;
  counts: Partial<LastHour>;
}

/** One bucket a minute, sixty kept: the last hour to the minute, in a few hundred bytes. */
const buckets: Bucket[] = [];
let clock: () => number = Date.now;

/** Count something the layer did, or could not do. Never throws, never waits. */
export function noteRealtime(counter: RealtimeCounter, by = 1): void {
  const minute = Math.floor(clock() / MINUTE_MS);
  let bucket = buckets.at(-1);
  if (!bucket || bucket.minute !== minute) {
    bucket = { minute, counts: {} };
    buckets.push(bucket);
    while (buckets.length > 0 && buckets[0]!.minute <= minute - MINUTES) buckets.shift();
  }
  bucket.counts[counter] = (bucket.counts[counter] ?? 0) + by;
  // A process that only publishes (the worker) has no hub to report for it.
  if (counter === "published") startReporting();
}

export function lastHour(): LastHour {
  const oldest = Math.floor(clock() / MINUTE_MS) - MINUTES;
  const total = Object.fromEntries(COUNTERS.map((counter) => [counter, 0])) as LastHour;
  for (const bucket of buckets) {
    if (bucket.minute <= oldest) continue;
    for (const counter of COUNTERS) total[counter] += bucket.counts[counter] ?? 0;
  }
  return total;
}

// ---------------------------------------------------------------------------
// A process's report of itself
// ---------------------------------------------------------------------------

/** What a hub holds now. */
export interface HubSnapshot {
  readonly connections: number;
  readonly byTransport: { readonly sse: number; readonly ws: number };
  /** Subscriptions by the kind of their topic: a connection carries several. */
  readonly byKind: Readonly<Record<string, number>>;
  readonly topics: number;
  readonly queuedEvents: number;
  readonly queuedBytes: number;
  /** The most any one reader's queue has held since the process started. */
  readonly queueHighWaterBytes: number;
  readonly redisConnections: number;
}

export interface ProcessReport extends HubSnapshot {
  readonly id: string;
  /** `api` holds connections; `worker` only publishes. */
  readonly role: "api" | "worker";
  readonly host: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly reportedAt: string;
  readonly lastHour: LastHour;
}

const PROCESS_ID = randomUUID();
const STARTED_AT = new Date().toISOString();
const sources = new Set<() => HubSnapshot>();
let servedConnections = false;
let reporter: NodeJS.Timeout | null = null;

const NOTHING: HubSnapshot = Object.freeze({
  connections: 0,
  byTransport: Object.freeze({ sse: 0, ws: 0 }),
  byKind: Object.freeze({}),
  topics: 0,
  queuedEvents: 0,
  queuedBytes: 0,
  queueHighWaterBytes: 0,
  redisConnections: 0,
});

/** This process, now. A process holds one hub; a test's two are added up. */
export function ownReport(): ProcessReport {
  let sum: HubSnapshot = NOTHING;
  for (const snapshot of sources) {
    const next = snapshot();
    const byKind: Record<string, number> = { ...sum.byKind };
    for (const [kind, count] of Object.entries(next.byKind)) {
      byKind[kind] = (byKind[kind] ?? 0) + count;
    }
    sum = {
      connections: sum.connections + next.connections,
      byTransport: {
        sse: sum.byTransport.sse + next.byTransport.sse,
        ws: sum.byTransport.ws + next.byTransport.ws,
      },
      byKind,
      topics: sum.topics + next.topics,
      queuedEvents: sum.queuedEvents + next.queuedEvents,
      queuedBytes: sum.queuedBytes + next.queuedBytes,
      queueHighWaterBytes: Math.max(sum.queueHighWaterBytes, next.queueHighWaterBytes),
      // The layer's own connection is one for the process, whoever counts it.
      redisConnections: Math.max(sum.redisConnections, next.redisConnections),
    };
  }
  return {
    ...sum,
    id: PROCESS_ID,
    role: servedConnections ? "api" : "worker",
    host: hostname(),
    pid: process.pid,
    startedAt: STARTED_AT,
    reportedAt: new Date(clock()).toISOString(),
    lastHour: lastHour(),
  };
}

function writeReport(): void {
  void withStore((redis) => redis.hset(REPORTS_KEY, PROCESS_ID, JSON.stringify(ownReport()))).catch(
    () => {
      // The store did not answer: said again in ten seconds.
    },
  );
}

function startReporting(): void {
  if (reporter) return;
  // Not held open by this: a process that is otherwise finished exits.
  reporter = setInterval(writeReport, REPORT_EVERY_MS).unref();
  writeReport();
}

/** A hub that has a client: its figures are in this process's report from here on. */
export function reportHub(snapshot: () => HubSnapshot): () => Promise<void> {
  sources.add(snapshot);
  servedConnections = true;
  startReporting();
  return async () => {
    sources.delete(snapshot);
    if (sources.size > 0) return;
    // The last hub of a process that is stopping: it says so, where waiting to
    // be found stale would show an operator connections that are gone.
    if (reporter) clearInterval(reporter);
    reporter = null;
    await withStore((redis) => redis.hdel(REPORTS_KEY, PROCESS_ID)).catch(() => {});
  };
}

const isReport = (value: unknown): value is ProcessReport =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as ProcessReport).id === "string" &&
  typeof (value as ProcessReport).reportedAt === "string" &&
  typeof (value as ProcessReport).connections === "number";

/**
 * Every process that reported lately, this one first and live. Where the
 * store cannot be reached the answer is this process alone, and says so.
 */
export async function readReports(): Promise<{ reports: ProcessReport[]; complete: boolean }> {
  const own = ownReport();
  let stored: Record<string, string>;
  try {
    stored = await withStore((redis) => redis.hgetall(REPORTS_KEY));
  } catch (error) {
    if (!(error instanceof RealtimeStoreError)) throw error;
    return { reports: [own], complete: false };
  }
  const now = clock();
  const others: ProcessReport[] = [];
  const gone: string[] = [];
  for (const [id, json] of Object.entries(stored)) {
    if (id === own.id) continue;
    let report: unknown;
    try {
      report = JSON.parse(json);
    } catch {
      report = null;
    }
    if (isReport(report) && now - Date.parse(report.reportedAt) < REPORT_STALE_MS) {
      others.push(report);
    } else gone.push(id);
  }
  if (gone.length > 0) {
    void withStore((redis) => redis.hdel(REPORTS_KEY, ...gone)).catch(() => {});
  }
  others.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  return { reports: [own, ...others], complete: true };
}

/** Test seam: forget the hour, and score by another clock (`null`: the real one). */
export function resetRealtimeStatsForTests(next: (() => number) | null = null): void {
  buckets.length = 0;
  clock = next ?? Date.now;
}
