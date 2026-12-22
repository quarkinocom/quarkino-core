import { Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";
import { QueueName } from "../queue/queue-names.js";
import { queueNamed } from "../queue/queues.js";
import { withTimeout } from "../../utils/with-timeout.js";
import { storageFallbackReads, storageMirrorFailures } from "./storage-counters.js";

/**
 * The process's metrics (B7), in Prometheus' text format, served by
 * `GET /metrics` when the instance sets `METRICS_TOKEN` and by nothing else.
 *
 * What is measured, and what is deliberately not:
 *
 * - **HTTP duration** by route TEMPLATE (`/orders/{id}`), method and status
 *   class (`2xx`). Never the raw URL: a label per id is a series per id, and
 *   Prometheus keeps every series it has seen.
 * - **Process defaults** (event loop lag, memory, GC, file descriptors).
 * - **Queue depths** per queue and state, read from Redis when a scrape asks,
 *   and no more often than every {@link QUEUE_CACHE_MS}: a scrape every few
 *   seconds must not become a Redis command per queue every few seconds. The
 *   API reads every queue, the worker's included, so a worker that is failing
 *   jobs shows in the `failed` gauge here and needs no listener of its own.
 * - **No database pool figures.** The driver adapter owns its `pg` pool and
 *   does not hand it out; a number read by reaching into it would be a guess.
 */

export const QUEUE_CACHE_MS = 5_000;
const QUEUE_STATES = ["waiting", "active", "failed", "delayed"] as const;

export const registry = new Registry();

export const httpDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "How long a request took, by route template, method and status class.",
  labelNames: ["route", "method", "status_class"] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

/** The queues' connections wait for a Redis that is away; a scrape does not. */
const QUEUE_READ_TIMEOUT_MS = 2000;

let queueCache: { at: number; counts: Map<string, Record<string, number>> } | undefined;

/** The queue the scrape reads; a test hands in its own. */
export interface QueueCounter {
  getJobCounts(...states: string[]): Promise<Record<string, number>>;
}

async function readQueueCounts(
  queues: () => Iterable<[string, QueueCounter]>,
  now: number,
): Promise<Map<string, Record<string, number>>> {
  if (queueCache && now - queueCache.at < QUEUE_CACHE_MS) return queueCache.counts;
  const counts = new Map<string, Record<string, number>>();
  await Promise.all(
    [...queues()].map(async ([name, queue]) => {
      counts.set(name, await queue.getJobCounts(...QUEUE_STATES));
    }),
  );
  queueCache = { at: now, counts };
  return counts;
}

/** Forget the cached counts: a test that changes the queues between scrapes. */
export function forgetQueueCounts(): void {
  queueCache = undefined;
}

let installed = false;

/**
 * Add the queue gauges and the process defaults to the registry, once. The
 * queues are read lazily and only when a scrape is made, so an instance that
 * never turns metrics on opens no Redis connection for them.
 */
export function installMetrics(
  options: {
    queues?: () => Iterable<[string, QueueCounter]>;
    now?: () => number;
  } = {},
): void {
  if (installed) return;
  installed = true;
  collectDefaultMetrics({ register: registry });
  registry.registerMetric(storageFallbackReads);
  registry.registerMetric(storageMirrorFailures);
  const queues =
    options.queues ??
    (() =>
      Object.values(QueueName).map((name) => [name, queueNamed(name)] as [string, QueueCounter]));
  const now = options.now ?? Date.now;
  new Gauge({
    name: "quarkino_queue_jobs",
    help: "Jobs in a queue by state: waiting, active, failed (kept for inspection) and delayed.",
    labelNames: ["queue", "state"] as const,
    registers: [registry],
    async collect() {
      this.reset();
      try {
        const counts = await withTimeout(readQueueCounts(queues, now()), QUEUE_READ_TIMEOUT_MS);
        for (const [queue, byState] of counts) {
          for (const state of QUEUE_STATES) this.set({ queue, state }, byState[state] ?? 0);
        }
      } catch {
        // Redis did not answer: no queue series at all this time, which a
        // dashboard shows as a gap, rather than the last depth shown as current.
      }
    },
  });
}

/** `2xx`, `4xx`, `5xx`: the class, so a status code is never a label of its own. */
export function statusClass(statusCode: number): string {
  return `${Math.floor(statusCode / 100)}xx`;
}
