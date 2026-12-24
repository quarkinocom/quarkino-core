import { helpdeskQueue } from "../../../lib/queue/queues.js";
import { logger } from "../../../lib/logger.js";
import { rememberReleaser } from "./presence.service.js";

/**
 * What asks routing to look again (#182 C8, D-011 §10): the jobs on the
 * `helpdesk` queue, their ids and their schedules. Kept apart from the engine
 * so the assignment service and the desk can ask without importing it.
 *
 * Every request here is **best-effort**: it never fails the write that made
 * it. A request lost to Redis being away, or dropped because an identical one
 * is already waiting, is made good by the sweep within
 * {@link HELPDESK_ROUTE_SWEEP_MS}.
 */

/** Hand out what waits in a department's queue. */
export const HELPDESK_ROUTE_JOB = "helpdesk.route";
/** Take back what somebody who may no longer work it still owns. */
export const HELPDESK_UNASSIGN_DEPARTED_JOB = "helpdesk.unassign-departed";

/** The safety net: every routing department is passed over this often. */
export const HELPDESK_ROUTE_SWEEP_MS = 30 * 1000;
/** The scheduler keys, as the module's manifest names them. */
export const HELPDESK_ROUTE_SCHEDULE = "helpdesk-route";
export const HELPDESK_UNASSIGN_DEPARTED_SCHEDULE = "helpdesk-unassign-departed";
/** Nightly, at 03:20 in the server's zone, away from the hour's other sweeps. */
export const HELPDESK_UNASSIGN_DEPARTED_CRON = "20 3 * * *";

/** What one `helpdesk.route` job passes over. */
export type RouteTarget =
  /** One conversation; `notTo` is who just gave it back, not handed it again by this pass. */
  | { conversationId: string; notTo?: string; departmentId?: undefined }
  /** A department's whole queue: somebody on it became available. */
  | { organizationId: string; departmentId: string; conversationId?: undefined }
  /** Every routing department (the sweep): the scheduler's `{}`. */
  | { conversationId?: undefined; departmentId?: undefined };

/** What one `helpdesk.unassign-departed` job looks at; empty is everybody (nightly). */
/** One person in one organisation, or (the nightly sweep) everybody everywhere. */
export type DepartedTarget =
  { organizationId: string; userId: string } | { organizationId?: undefined; userId?: undefined };

/**
 * A job id per target, so a second request for the same target while one
 * waits is the same job. A dash, not a colon: BullMQ refuses a custom id with
 * one colon. Removed on completion, so the next request after a pass runs
 * again rather than meeting a finished job of the same id.
 */
export function routeJobId(target: RouteTarget): string | undefined {
  if (target.conversationId !== undefined) return `route-${target.conversationId}`;
  if (target.departmentId !== undefined) return `route-dept-${target.departmentId}`;
  return undefined;
}

const ONE_SHOT = { removeOnComplete: true, removeOnFail: true, attempts: 1 } as const;

/**
 * Ask routing to look at `target`. Never throws. A `notTo` (the operator who
 * gave the conversation back) is also remembered for
 * ten minutes (`RELEASE_HOLD_SECONDS`), so the sweep leaves them out too, not only
 * this pass.
 */
export async function requestRouting(target: RouteTarget): Promise<void> {
  if (target.conversationId !== undefined && target.notTo) {
    await rememberReleaser(target.conversationId, target.notTo);
  }
  try {
    const jobId = routeJobId(target);
    await helpdeskQueue.add(HELPDESK_ROUTE_JOB, target, {
      ...ONE_SHOT,
      ...(jobId ? { jobId } : {}),
    });
  } catch (error) {
    logger.warn({ err: error, target }, "helpdesk routing not requested; the sweep will pass");
  }
}

/**
 * Enqueue the departed-member sweep for one person in one organisation. Throws
 * when the queue cannot take it: the kernel's event handler that calls it is
 * then retried, which is what it is for.
 */
export async function enqueueDepartedSweep(target: {
  organizationId: string;
  userId: string;
}): Promise<void> {
  await helpdeskQueue.add(HELPDESK_UNASSIGN_DEPARTED_JOB, target, {
    ...ONE_SHOT,
    jobId: `departed-${target.organizationId}-${target.userId}`,
  });
}

/** Install the 30 s routing sweep (idempotent). */
export async function scheduleHelpdeskRouteSweep(everyMs = HELPDESK_ROUTE_SWEEP_MS): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    HELPDESK_ROUTE_SCHEDULE,
    { every: everyMs },
    { name: HELPDESK_ROUTE_JOB, data: {}, opts: { removeOnComplete: true, removeOnFail: 100 } },
  );
}

/** Install the nightly departed-member sweep (idempotent). */
export async function scheduleHelpdeskDepartedSweep(): Promise<void> {
  await helpdeskQueue.upsertJobScheduler(
    HELPDESK_UNASSIGN_DEPARTED_SCHEDULE,
    { pattern: HELPDESK_UNASSIGN_DEPARTED_CRON },
    { name: HELPDESK_UNASSIGN_DEPARTED_JOB, data: {} },
  );
}
