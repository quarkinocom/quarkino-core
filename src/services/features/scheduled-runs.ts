import type { Job } from "bullmq";
import { logger } from "../../lib/logger.js";
import type { CompositionUnit } from "../../modules/types.js";
import { isFeatureEnabled } from "./feature-state.js";

/**
 * A scheduled run stops while the feature it serves is off (M72 T72.9).
 *
 * A route group gated on a feature answers 404 the moment the feature is
 * switched off; the worker's sweeps kept running, so an instance with checkout
 * off still transitioned and closed orders on the clock. Each schedule now
 * names the feature it serves in its manifest (`ScheduleEntry.feature`), and
 * its processor asks here first, before any query of its own.
 *
 * The schedule stays installed. Switching the feature back on needs no
 * restart, and the next run does the work that waited: a sweep selects what is
 * due, not what is new.
 *
 * Only a run the scheduler started is judged, found by its scheduler id
 * (`repeatJobKey`). A one-off job on the same queue was enqueued by something
 * that already decided it should happen.
 */

type ScheduleFeatures = ReadonlyMap<string, string>;

let installed: ScheduleFeatures | undefined;
let firstParty: Promise<ScheduleFeatures> | undefined;

/** `queue/scheduler id` → the feature it serves. */
function featuresOf(units: readonly Pick<CompositionUnit, "schedules">[]): ScheduleFeatures {
  return new Map(
    units.flatMap((unit) =>
      unit.schedules.flatMap((schedule) =>
        schedule.feature ? [[`${schedule.queue}/${schedule.key}`, schedule.feature] as const] : [],
      ),
    ),
  );
}

/**
 * The worker's own units (`startWorker` installs them), so a module from
 * outside the core is judged too. Outside a worker, every first-party unit.
 */
export function installScheduleFeatures(
  units: readonly Pick<CompositionUnit, "schedules">[],
): void {
  installed = featuresOf(units);
}

function scheduleFeatures(): Promise<ScheduleFeatures> {
  if (installed) return Promise.resolve(installed);
  // Read when first asked, not imported: the manifests import the workers that
  // call this, and a static import back would be a cycle.
  firstParty ??= import("../../modules/index.js").then(({ MODULES }) => featuresOf(MODULES.units));
  return firstParty;
}

/**
 * Whether this run should return now: it is a scheduled run, its schedule
 * serves a feature, and that feature is off. The skip is logged, so a switch
 * that is off is told apart from a sweep that found nothing due.
 */
export async function skipWhenFeatureOff(
  job: Pick<Job, "repeatJobKey" | "queueName">,
): Promise<boolean> {
  const schedule = job.repeatJobKey;
  if (!schedule) return false;
  // A scheduler id is unique on its queue, not across queues.
  const feature = (await scheduleFeatures()).get(`${job.queueName}/${schedule}`);
  if (!feature || (await isFeatureEnabled(feature))) return false;
  logger.info({ schedule, feature }, "scheduled run skipped: the feature it serves is off");
  return true;
}
