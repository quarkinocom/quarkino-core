import {
  findExportScheduleById,
  listSchedulesOfDestination,
  type ScheduleWithDestination,
} from "../../repositories/export/export-schedule.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { orgScopeFor, scopeFor } from "../authz/scope.js";
import { assertMayExport } from "./gate.js";
import { getExporter } from "./registry.js";

/**
 * Who may open an export schedule, and what holds a destination.
 *
 * Apart from the schedule service, which needs the destination service, because
 * the destination service needs this to say who stands in its way.
 */

export interface ScheduleActor {
  id: string;
  organizationId: string;
  grants: readonly string[];
  roleIds: readonly string[];
}

/**
 * How far this actor's reach goes across organisations, for the list AND the
 * open — one rule, so a schedule the list shows is one the open answers (F-566).
 */
export function scheduleOrgScope(actor: ScheduleActor) {
  return orgScopeFor(actor.grants, "export_destinations.list");
}

/**
 * Whether this actor may open a schedule within their reach.
 *
 * An exporter this instance does not run names no permission to ask: its module
 * is off, or it was removed. Its schedules outlive it, and with nobody let in
 * they could not be read, paused or deleted, and held their destination for good
 * (#349). Such a one is its creator's, as a report's is (#737), and that of
 * whoever may delete the destination it holds.
 */
function mayOpen(
  schedule: { exporterKey: string; organizationId: string; createdById: string },
  actor: ScheduleActor,
): boolean {
  const definition = getExporter(schedule.exporterKey);
  if (!definition) {
    return (
      schedule.organizationId === actor.organizationId &&
      (schedule.createdById === actor.id ||
        scopeFor(actor.grants, "export_destinations.destroy") !== null)
    );
  }
  try {
    assertMayExport(definition, { ...actor });
    return true;
  } catch {
    return false;
  }
}

/** One schedule this actor may see, or a 404 — never a 403. */
export async function requireOwnExportSchedule(
  id: string,
  actor: ScheduleActor,
): Promise<ScheduleWithDestination> {
  const schedule = await findExportScheduleById(id);
  if (
    !schedule ||
    (schedule.organizationId !== actor.organizationId && scheduleOrgScope(actor) !== "all_orgs")
  ) {
    throw new NotFoundError({ messageKey: "transfer.schedule.not_found" });
  }
  // A schedule for an exporter this caller may not run is one they may not read
  // either: its filters and its column set describe a file they have no access
  // to. The same 404, so the surface does not confirm what the catalogue
  // withheld.
  if (!mayOpen(schedule, actor)) {
    throw new NotFoundError({ messageKey: "transfer.schedule.not_found" });
  }
  return schedule;
}

/**
 * The same open, for a write: the reach of a LIST grant is for reading, so
 * switching a schedule on or off and deleting it stay inside the actor's own
 * organisation.
 */
export async function requireOwnExportScheduleToWrite(
  id: string,
  actor: ScheduleActor,
): Promise<ScheduleWithDestination> {
  const schedule = await requireOwnExportSchedule(id, actor);
  if (schedule.organizationId !== actor.organizationId) {
    throw new NotFoundError({ messageKey: "transfer.schedule.not_found" });
  }
  return schedule;
}

/** How many schedules a refusal names; `total` says how many there are. */
const NAMED_AT_MOST = 20;

export interface HoldingSchedules {
  total: number;
  /** Those this actor may open, and so delete where they are of the acting organisation. */
  schedules: { id: string; name: string; exporterKey: string; installed: boolean }[];
  /** How many more there are that this actor may not open: a colleague must end those. */
  hidden: number;
}

/** The schedules that deliver to a destination, as far as this actor may be told. */
export async function schedulesHolding(
  destinationId: string,
  actor: ScheduleActor,
): Promise<HoldingSchedules> {
  const all = await listSchedulesOfDestination(destinationId);
  const open = all.filter(
    (schedule) => schedule.organizationId === actor.organizationId && mayOpen(schedule, actor),
  );
  return {
    total: all.length,
    schedules: open.slice(0, NAMED_AT_MOST).map(({ id, name, exporterKey }) => ({
      id,
      name,
      exporterKey,
      installed: getExporter(exporterKey) !== undefined,
    })),
    hidden: all.length - open.length,
  };
}
