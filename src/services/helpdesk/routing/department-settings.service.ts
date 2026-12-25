import type { FastifyBaseLogger } from "fastify";
import {
  findDepartmentSettings,
  findRoutingDepartment,
  writeDepartmentSettings,
} from "../../../repositories/helpdesk/routing.repository.js";
import { NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { MANUAL_ROUTING, routingStrategyFor, routingStrategyKeys } from "./strategies.js";
import {
  chatSettingsPatch,
  type ChatSettingsInput,
} from "../chat/routing/chat-settings.js";
import type { Prisma } from "../../../generated/prisma/client.js";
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
  settings: {
    departmentId: string;
    routingStrategy: string;
    // #183 D5: the team's live-chat settings (`chat/routing/chat-settings.ts`).
    officeHours: Prisma.JsonValue | null;
    maxQueueLength: number | null;
    maxConcurrentChats: number | null;
    updatedAt: string | null;
  };
  strategies: readonly string[];
}

interface StoredSettings {
  routingStrategy: string;
  officeHours: Prisma.JsonValue | null;
  maxQueueLength: number | null;
  maxConcurrentChats: number | null;
  updatedAt: Date;
}

const notFound = () => new NotFoundError({ messageKey: "department.not_found" });

async function requireDepartment(organizationId: string, departmentId: string) {
  const department = await findRoutingDepartment(organizationId, departmentId);
  if (!department) throw notFound();
  return department;
}

function view(departmentId: string, row: StoredSettings | null): DepartmentSettingsView {
  return {
    settings: {
      departmentId,
      routingStrategy: row?.routingStrategy ?? MANUAL_ROUTING,
      officeHours: row?.officeHours ?? null,
      maxQueueLength: row?.maxQueueLength ?? null,
      maxConcurrentChats: row?.maxConcurrentChats ?? null,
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
  input: { routingStrategy: string } & ChatSettingsInput,
  logger?: FastifyBaseLogger,
): Promise<DepartmentSettingsView> {
  await requireDepartment(organizationId, departmentId);
  const chat = chatSettingsPatch(input);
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
    ...(chat.officeHours === undefined
      ? {}
      : { officeHours: chat.officeHours as Prisma.InputJsonValue | null }),
    ...(chat.maxQueueLength === undefined ? {} : { maxQueueLength: chat.maxQueueLength }),
    ...(chat.maxConcurrentChats === undefined
      ? {}
      : { maxConcurrentChats: chat.maxConcurrentChats }),
  });
  const from = before?.routingStrategy ?? MANUAL_ROUTING;
  const chatChanged = chatFieldsChanged(before, after);
  if (from !== after.routingStrategy || before === null || chatChanged.length > 0) {
    await recordAudit(
      {
        actorId,
        action: AuditAction.HelpdeskDepartmentSettingsUpdated,
        targetType: AuditTargetType.Department,
        targetId: departmentId,
        organizationId,
        metadata: {
          routingStrategy: { from, to: after.routingStrategy },
          // #183 D5: which chat settings changed (their values are in the settings).
          ...(chatChanged.length > 0 ? { chatSettings: chatChanged } : {}),
        },
      },
      logger,
    );
  }
  // A higher chat limit is room: what waits may be handed out now.
  const roomGrew = chatChanged.includes("maxConcurrentChats");
  if ((from !== after.routingStrategy || roomGrew) && after.routingStrategy !== MANUAL_ROUTING) {
    await requestRouting({ organizationId, departmentId });
  }
  return view(departmentId, after);
}

const CHAT_FIELDS = ["officeHours", "maxQueueLength", "maxConcurrentChats"] as const;

/** The chat settings a write changed (#183 D5); every one set, on the team's first write. */
function chatFieldsChanged(before: StoredSettings | null, after: StoredSettings): string[] {
  return CHAT_FIELDS.filter((field) => {
    const was = before?.[field] ?? null;
    return JSON.stringify(was) !== JSON.stringify(after[field] ?? null);
  });
}
