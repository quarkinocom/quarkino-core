import { Counter } from "prom-client";

/**
 * The storage layer's counters (#158 B), registered by `installMetrics` and
 * nothing else, so the storage library does not pull the queues in with them.
 *
 * - **Fallback reads**: an object a row's location did not have, read from the
 *   configured fallback location instead. During a migration window that is
 *   expected now and then; at any other time it means a location lost objects.
 *   Alert on any increase.
 * - **Mirror failures**: a write or delete the mirror location did not take.
 *   The primary write succeeded; the mirror is now behind.
 */
export const storageFallbackReads = new Counter({
  name: "quarkino_storage_fallback_reads_total",
  help: "Objects missing at their row's location and read from the fallback location instead.",
  labelNames: ["location", "fallback"] as const,
  registers: [],
});

export const storageMirrorFailures = new Counter({
  name: "quarkino_storage_mirror_failures_total",
  help: "Writes and deletes the mirror location did not take, by operation.",
  labelNames: ["mirror", "operation"] as const,
  registers: [],
});
