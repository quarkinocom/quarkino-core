import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { HELPDESK_REPUBLISH_JOB } from "../queues.js";
import { logger } from "../../logger.js";
import { runHelpdeskRepublish } from "../../../services/helpdesk/realtime/republish.js";
import { runDepartedSweep } from "../../../services/helpdesk/routing/departed.service.js";
import { runRouteJob } from "../../../services/helpdesk/routing/routing.service.js";
import {
  HELPDESK_ROUTE_JOB,
  HELPDESK_UNASSIGN_DEPARTED_JOB,
  type DepartedTarget,
  type RouteTarget,
} from "../../../services/helpdesk/routing/triggers.js";

/**
 * The helpdesk's worker (#182 C3, D-011 §10): every helpdesk job, on the one
 * `helpdesk` queue, run by name: `helpdesk.republish`, every 30 s, the
 * messages whose publish after the append failed (§5.6); `helpdesk.route`
 * (#182 C8), which hands a team's queue out; and `helpdesk.unassign-departed`,
 * which gives back what somebody who may no longer work it still owns.
 *
 * `concurrency: 1`: a sweep that overlapped itself would publish one row
 * twice. Harmless, since a client de-duplicates by id and `rev`, but noise.
 */
export async function processHelpdeskJob(job: Job): Promise<void> {
  if (job.name === HELPDESK_REPUBLISH_JOB) {
    await runHelpdeskRepublish();
    return;
  }
  if (job.name === HELPDESK_ROUTE_JOB) {
    await runRouteJob((job.data ?? {}) as RouteTarget);
    return;
  }
  if (job.name === HELPDESK_UNASSIGN_DEPARTED_JOB) {
    await runDepartedSweep((job.data ?? {}) as DepartedTarget);
    return;
  }
  throw new Error(`helpdesk worker: no handler for job "${job.name}"`);
}

export function startHelpdeskWorker(): Worker {
  const worker = new Worker(QueueName.Helpdesk, processHelpdeskJob, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, jobName: job?.name, attemptsMade: job?.attemptsMade, error: err.message },
      "helpdesk job failed",
    );
  });

  return worker;
}
