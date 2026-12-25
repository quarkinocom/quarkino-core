import type { FastifyBaseLogger } from "fastify";
import {
  findDepartmentSettings,
  findRoutingDepartment,
  writeDepartmentSettings,
} from "../../../repositories/helpdesk/routing.repository.js";
import { NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { MANUAL_ROUTING, routingStrategyFor, routingStrategyKeys } from "./strategies.js";
import { requestRouting } from "./triggers.js";

/**
 * A department's helpdesk settings (#182 C8, `ticketing-technical.md` §2.6,
 * §5.3): `GET` and `PUT /admin/helpdesk/departments/{id}/settings`, guarded by
 * `helpdesk:configure`. Today they hold how the team's queue is routed.
 *
 * The department is the acting organisation's, or 404 `department.not_found`
 * (another organisation's is the same 404). A team that has never been set is
 * answered with the defaults (`manual`) and `updatedAt: null`; reading writes
 * nothing.
 */

export interface DepartmentSettingsView {
  settings: { departmentId: string; routingStrategy: string; updatedAt: string | null };
  strategies: readonly string[];
}

const notFound = () => new NotFoundError({ messageKey: "department.not_found" });

async function requireDepartment(organizationId: string, departmentId: string) {
  const department = await findRoutingDepartment(organizationId, departmentId);
  if (!department) throw notFound();
  return department;
}

function view(
  departmentId: string,
  row: { routingStrategy: string; updatedAt: Date } | null,
): DepartmentSettingsView {
  return {
    settings: {
      departmentId,
      routingStrategy: row?.routingStrategy ?? MANUAL_ROUTING,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    },
    strategies: routingStrategyKeys(),
  };
}

export async function getDepartmentSettings(
  organizationId: string,
  departmentId: string,
): Promise<DepartmentSettingsView> {
  await requireDepartment(organizationId, departmentId);
  return view(departmentId, await findDepartmentSettings(organizationId, departmentId));
}

/**
 * Set how the team's queue is routed. A strategy this instance does not
 * compose is 422 `helpdesk.routing_strategy_unknown` (on `routingStrategy`).
 * Audited with the strategy before and after; a change to an automatic
 * strategy routes what is waiting at once.
 */
export async function putDepartmentSettings(
  organizationId: string,
  actorId: string,
  departmentId: string,
  input: { routingStrategy: string },
  logger?: FastifyBaseLogger,
): Promise<DepartmentSettingsView> {
  await requireDepartment(organizationId, departmentId);
  if (!routingStrategyFor(input.routingStrategy)) {
    throw new ValidationError(
      { routingStrategy: "helpdesk.routing_strategy_unknown" },
      {
        messageKey: "helpdesk.routing_strategy_unknown",
        params: { strategy: input.routingStrategy },
      },
    );
  }
  const { before, after } = await writeDepartmentSettings(organizationId, departmentId, {
    routingStrategy: input.routingStrategy,
  });
  const from = before?.routingStrategy ?? MANUAL_ROUTING;
  if (from !== after.routingStrategy || before === null) {
    await recordAudit(
      {
        actorId,
        action: AuditAction.HelpdeskDepartmentSettingsUpdated,
        targetType: AuditTargetType.Department,
        targetId: departmentId,
        organizationId,
        metadata: { routingStrategy: { from, to: after.routingStrategy } },
      },
      logger,
    );
  }
  if (from !== after.routingStrategy && after.routingStrategy !== MANUAL_ROUTING) {
    await requestRouting({ organizationId, departmentId });
  }
  return view(departmentId, after);
}
