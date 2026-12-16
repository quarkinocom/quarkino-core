import type { PrismaClient } from "../generated/prisma/client.js";
import { unscheduleJob } from "../lib/queue/queues.js";
import type { CompositionUnit } from "../modules/types.js";

/**
 * The job schedulers the worker installed from module manifests (#1283).
 *
 * A scheduler is state in Redis. The worker removes a disabled module's by its
 * manifest (M70 T70.5), but a module the build no longer contains, or a key a
 * release renamed, has no manifest left to name it, and would keep enqueuing
 * onto a queue nothing consumes. So the worker records what it installs, and
 * a recorded scheduler that no enabled module declares any more is removed,
 * from Redis and from the record: at the worker's start, and by
 * `quarkino upgrade`.
 *
 * Removal is by the record, never by absence. A scheduler created at runtime
 * (a scheduled report, an export) is not in it, so it is never touched.
 */

export interface SchedulerRef {
  queue: string;
  key: string;
}

export interface InstalledSchedulerEntry extends SchedulerRef {
  /** The unit whose manifest declares it. */
  module: string;
}

export interface RemovedScheduler extends InstalledSchedulerEntry {
  /** False when Redis no longer had it: removed by hand, or lost with Redis's data. */
  wasScheduled: boolean;
}

type Client = Pick<PrismaClient, "installedScheduler">;

const idOf = (ref: SchedulerRef) => `${ref.queue}\u0000${ref.key}`;

/** The schedulers `units` declare, each under its unit: what an enabled build installs. */
export function declaredSchedulers(
  units: readonly Pick<CompositionUnit, "id" | "schedules">[],
): InstalledSchedulerEntry[] {
  return units.flatMap((unit) =>
    unit.schedules.map((schedule) => ({
      queue: schedule.queue,
      key: schedule.key,
      module: unit.id,
    })),
  );
}

/**
 * What the worker just installed, recorded under the unit that declares it
 * now. Two workers starting at once write the same rows, so neither reads
 * first: a row there already is left, and only its unit is brought up to date.
 */
export async function recordInstalledSchedulers(
  client: Client,
  entries: readonly InstalledSchedulerEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await client.installedScheduler.createMany({ data: [...entries], skipDuplicates: true });
  for (const entry of entries) {
    await client.installedScheduler.updateMany({
      where: { queue: entry.queue, key: entry.key, NOT: { module: entry.module } },
      data: { module: entry.module },
    });
  }
}

/**
 * Every recorded scheduler that `declared` does not name, removed from Redis
 * and then from the record. One Redis no longer has is dropped from the
 * record all the same (#1283 AC4): the record and Redis disagreeing is not a
 * failure, since the removal is what was wanted.
 */
export async function removeUndeclaredSchedulers(
  client: Client,
  declared: readonly SchedulerRef[],
  remove: (queue: string, key: string) => Promise<boolean> = unscheduleJob,
): Promise<RemovedScheduler[]> {
  const keep = new Set(declared.map(idOf));
  const recorded = await client.installedScheduler.findMany({
    orderBy: [{ queue: "asc" }, { key: "asc" }],
  });
  const removed: RemovedScheduler[] = [];
  for (const row of recorded) {
    if (keep.has(idOf(row))) continue;
    const wasScheduled = await remove(row.queue, row.key);
    await client.installedScheduler.deleteMany({ where: { queue: row.queue, key: row.key } });
    removed.push({ queue: row.queue, key: row.key, module: row.module, wasScheduled });
  }
  return removed;
}
