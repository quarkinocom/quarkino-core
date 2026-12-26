import type { FastifyReply, FastifyRequest } from "fastify";
import { disabledReasonFields, reasonFields } from "../../services/export/schedule-reason.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { AuditTargetType, recordAudit, AuditAction } from "../../services/audit/audit.service.js";
import {
  createSchedule,
  deleteSchedule,
  listScheduleRuns,
  listSchedulesFor,
  changeSchedule,
  type ExportScheduleChange,
  type ExportScheduleInput,
} from "../../services/export/schedule.service.js";
import {
  requireOwnExportSchedule,
  type ScheduleActor,
} from "../../services/export/schedule-access.js";
import type { ExportFormat } from "../../services/export/types.js";

/**
 * Recurring exports (M57 T57.10, #370).
 *
 * ## The file declares no permission, for `exports.routes.ts`'s reason
 *
 * A schedule is an export somebody asked for repeatedly, so its gate is the
 * exporter's own — `users.export` for the customers, `orders.export` for the
 * orders — and a route-level guard can only name one of them. The check moved
 * one layer in, to the same `gate.ts` a manual export passes, and it runs twice:
 * once here at creation and again at every firing under the creator's
 * re-resolved grants.
 *
 * ## Creating and deleting are audited; a firing is audited by the run itself
 *
 * A standing instruction to send a file somewhere is the entry worth having.
 * The individual deliveries are recorded as `ExportScheduleRun` rows against the
 * schedule, which is a better history than an audit line because it carries the
 * byte count and the object key.
 */

function actorFrom(request: FastifyRequest): ScheduleActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization.id,
    grants: admin.grants,
    roleIds: admin.roleIds,
  };
}

const presented = <T extends { disabledReason: string | null }>(schedule: T, locale: string) => ({
  ...schedule,
  ...disabledReasonFields(schedule.disabledReason, locale),
});

export async function listExportSchedulesHandler(request: FastifyRequest, reply: FastifyReply) {
  const schedules = await listSchedulesFor(actorFrom(request));
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send({ schedules: schedules.map((schedule) => presented(schedule, locale)) });
}

export async function getExportScheduleHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const schedule = await requireOwnExportSchedule(request.params.id, actorFrom(request));
  return reply
    .code(200)
    .send({ schedule: presented(schedule, await resolveRequestLocale(request)) });
}

export interface CreateExportScheduleBody {
  name: string;
  exporterKey: string;
  filters?: Record<string, unknown>;
  presetId?: string | null;
  columns?: string[];
  format?: ExportFormat;
  cadence: "DAILY" | "WEEKLY" | "MONTHLY";
  sendAtMinute?: number;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  destinationId: string;
  reason?: string | null;
}

export async function createExportScheduleHandler(
  request: FastifyRequest<{ Body: CreateExportScheduleBody }>,
  reply: FastifyReply,
) {
  const body = request.body;
  const input: ExportScheduleInput = {
    name: body.name,
    exporterKey: body.exporterKey,
    filters: body.filters ?? {},
    presetId: body.presetId ?? null,
    columns: body.columns ?? null,
    format: body.format ?? "csv",
    cadence: body.cadence,
    sendAtMinute: body.sendAtMinute ?? 120,
    dayOfWeek: body.dayOfWeek ?? null,
    dayOfMonth: body.dayOfMonth ?? null,
    destinationId: body.destinationId,
    reason: body.reason ?? null,
  };
  const actor = actorFrom(request);
  const schedule = await createSchedule(input, actor);
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.ExportScheduleCreate,
      targetType: AuditTargetType.ExportSchedule,
      targetId: schedule.id,
      organizationId: actor.organizationId,
      // The reason travels into the audit entry rather than only onto the row:
      // AC4 asks for the stated purpose to be visible wherever the disclosure
      // is, and the row is deletable by the person who created it.
      metadata: {
        exporterKey: schedule.exporterKey,
        destinationId: schedule.destinationId,
        includesPersonal: schedule.includesPersonal,
        reason: schedule.reason,
        cadence: schedule.cadence,
      },
    },
    request.log,
  );
  return reply
    .code(201)
    .send({ schedule: presented(schedule, await resolveRequestLocale(request)) });
}

export async function updateExportScheduleHandler(
  request: FastifyRequest<{ Params: { id: string }; Body: ExportScheduleChange }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const { isEnabled, destinationId } = request.body;
  const schedule = await changeSchedule(request.params.id, request.body, actor);
  if (destinationId !== undefined) {
    await recordAudit(
      {
        actorId: actor.id,
        action: AuditAction.ExportScheduleRetarget,
        targetType: AuditTargetType.ExportSchedule,
        targetId: schedule.id,
        organizationId: actor.organizationId,
        metadata: { destinationId },
      },
      request.log,
    );
  }
  if (isEnabled !== undefined) {
    await recordAudit(
      {
        actorId: actor.id,
        action: isEnabled ? "export_schedule.enable" : "export_schedule.disable",
        targetType: AuditTargetType.ExportSchedule,
        targetId: schedule.id,
        organizationId: actor.organizationId,
      },
      request.log,
    );
  }
  return reply
    .code(200)
    .send({ schedule: presented(schedule, await resolveRequestLocale(request)) });
}

export async function deleteExportScheduleHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  await deleteSchedule(request.params.id, actor);
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.ExportScheduleDelete,
      targetType: AuditTargetType.ExportSchedule,
      targetId: request.params.id,
      organizationId: actor.organizationId,
    },
    request.log,
  );
  return reply.code(204).send();
}

export async function listExportScheduleRunsHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const runs = await listScheduleRuns(request.params.id, actorFrom(request));
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send({ runs: runs.map((run) => ({ ...run, ...reasonFields(run.reason, locale) })) });
}
