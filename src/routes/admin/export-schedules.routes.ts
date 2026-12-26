import type { FastifyInstance } from "fastify";
import {
  createExportScheduleHandler,
  deleteExportScheduleHandler,
  getExportScheduleHandler,
  listExportScheduleRunsHandler,
  listExportSchedulesHandler,
  updateExportScheduleHandler,
  type CreateExportScheduleBody,
} from "../../controllers/export/export-schedule.controller.js";
import type { ExportScheduleChange } from "../../services/export/schedule.service.js";
import {
  createExportScheduleBodySchema,
  exportScheduleListResponseSchema,
  exportScheduleResponseSchema,
  exportScheduleRunListResponseSchema,
  updateExportScheduleBodySchema,
} from "../../models/export/export.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Recurring exports to an external destination (M57 T57.10, #370).
 *
 * ## Its own file, beside `exports.routes.ts` and `export-destinations.routes.ts`
 *
 * Three surfaces, three scenario classes: an export DISCLOSES once on request, a
 * destination is a CREDENTIAL, and a schedule is a STANDING INSTRUCTION that
 * discloses unattended. They are the same feature and they fail differently, so
 * a bundle covering one must not be able to claim the others — `T30.125`'s note
 * about `/admin/reports` is the precedent.
 *
 * ## No permission on the file, and no destination edit anywhere on it
 *
 * The gate is per exporter, as it is next door, so the file cannot name one.
 * And there is deliberately no route that re-points a schedule: everything it
 * delivers was resolved once under its creator's authority, and re-opening any
 * of it re-opens all of it. `PATCH` switches a schedule off and on; changing
 * what it sends is a delete and a create.
 */
export default function adminExportScheduleRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-export-schedules"];
  const idParams = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", maxLength: 64 } },
  } as const;

  fastify.get(
    "/",
    {
      schema: {
        tags,
        summary: "The recurring exports this administrator may see",
        operationId: "listExportSchedules",
        description:
          "Narrowed to the exporters the caller may run: a schedule for an export they have no " +
          "access to describes a file they have no access to, so it is not listed. Unpaginated.",
        security: [secured],
        response: { 200: exportScheduleListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    listExportSchedulesHandler,
  );

  fastify.post<{ Body: CreateExportScheduleBody }>(
    "/",
    {
      schema: {
        tags,
        summary: "Schedule a recurring export",
        operationId: "createExportSchedule",
        description:
          "The columns are resolved ONCE here, through the same gate a manual export passes, and " +
          "stored as keys — never as a preset reference, so editing a saved column set cannot " +
          "silently change what a nightly file carries. A schedule whose resolved columns " +
          "identify people requires a stated `reason`, recorded on every job it produces. Two " +
          "schedules delivering the same file to the same bucket are refused naming the first.",
        security: [secured],
        body: createExportScheduleBodySchema,
        response: {
          201: exportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    createExportScheduleHandler,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "One recurring export",
        operationId: "getExportSchedule",
        description:
          "`disabledAt` and `disabledReason` say why a schedule stopped — a standing instruction " +
          "that simply goes quiet is the failure those two columns exist to prevent.",
        security: [secured],
        params: idParams,
        response: {
          200: exportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getExportScheduleHandler,
  );

  fastify.patch<{ Params: { id: string }; Body: ExportScheduleChange }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Switch a recurring export off or on, or point it at another destination",
        operationId: "updateExportSchedule",
        description:
          "Switching one back on recomputes its next firing from now, so a schedule that was off " +
          "for a week does not fire seven times when it returns. `destinationId` moves the " +
          "deliveries to another destination and asks everything creating the schedule asked: " +
          "the right to the exporter and its personal columns, and a destination this caller " +
          "may see. What is sent, and when, does not change: delete and create for that.",
        security: [secured],
        params: idParams,
        body: updateExportScheduleBodySchema,
        response: {
          200: exportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    updateExportScheduleHandler,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Stop a recurring export for good",
        operationId: "deleteExportSchedule",
        description:
          "The firing history goes with it. Files already delivered are unaffected: they are at " +
          "the far end, and this endpoint has never been able to reach them.",
        security: [secured],
        params: idParams,
        response: {
          204: { type: "null", description: "Deleted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteExportScheduleHandler,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/runs",
    {
      schema: {
        tags,
        summary: "What this schedule has actually delivered",
        operationId: "listExportScheduleRuns",
        description:
          "Newest first, bounded. Each firing carries its byte count and the object key it was " +
          "written to, so an operator can find the file at the far end — never a credential and " +
          "never a signed URL. A `FAILED` run names a reason and does not disable the schedule: " +
          "a network failure is not a permission failure.",
        security: [secured],
        params: idParams,
        response: {
          200: exportScheduleRunListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    listExportScheduleRunsHandler,
  );
}
