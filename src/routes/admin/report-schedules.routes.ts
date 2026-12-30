import type { FastifyInstance } from "fastify";
import {
  deleteReportScheduleEndpoint,
  getReportSchedule,
  getReportScheduleRuns,
  listReportSchedules,
  patchReportScheduleEnabled,
  postReportSchedule,
  putReportSchedule,
  type ScheduleBody,
} from "../../controllers/reports/report-schedule.controller.js";
import {
  createReportScheduleBodySchema,
  reportScheduleIdParamsSchema,
  reportScheduleListQuerySchema,
  reportScheduleListResponseSchema,
  reportScheduleResponseSchema,
  reportScheduleRunsQuerySchema,
  reportScheduleRunsResponseSchema,
  toggleReportScheduleBodySchema,
  updateReportScheduleBodySchema,
} from "../../models/reports/report-schedule.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Scheduled report delivery (M43 T43.3c).
 *
 * ## Why the file declares no permission of its own
 *
 * The `admin/reports` precedent, for the same reason: the gate is PER REPORT
 * and a route-level guard can only name one. An operator allowed to schedule
 * the stock report would otherwise first have to be given the right to read the
 * shop's revenue. The enforcement is one layer in, against the same
 * `holdsReportPermission` the run path uses.
 *
 * ## A schedule is a standing disclosure
 *
 * Nothing here stores what the creator was allowed to do. Every firing
 * re-resolves the creator's grants and each recipient's, so a schedule cannot
 * outlive the access that justified it — which is the whole control, and the
 * reason this task carried a security gate.
 */
export default function adminReportScheduleRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-report-schedules"];

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      config: { listCounts: { on: { enabled: true }, off: { enabled: false } } },
      schema: {
        tags,
        summary: "The report schedules this administrator may see",
        operationId: "listReportSchedules",
        description:
          "Every schedule in this organisation whose report the caller may run. One for a " +
          "report they may not run is absent rather than listed — its filters and its audience " +
          "describe an aggregate they have no access to.",
        security: [secured],
        querystring: reportScheduleListQuerySchema,
        response: {
          200: reportScheduleListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    listReportSchedules,
  );

  fastify.post<{ Body: ScheduleBody }>(
    "/",
    {
      schema: {
        tags,
        summary: "Schedule a report",
        operationId: "createReportSchedule",
        description:
          "Binds a report, a filter set, a cadence and an audience. The filters are validated " +
          "against the report's own declaration, and every recipient must themselves be " +
          "permitted to run the report — a schedule may not send somebody figures they could " +
          "not have asked for, and there is no free-text address field anywhere on this " +
          "surface. Creating one that delivers exactly what an existing schedule already " +
          "delivers, to exactly the same people, is refused with that schedule named rather " +
          "than accepted into two identical deliveries.",
        security: [secured],
        body: createReportScheduleBodySchema,
        response: {
          201: reportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postReportSchedule,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "One schedule",
        operationId: "getReportSchedule",
        description:
          "A schedule for a report the caller may not run answers 404 rather than 403: its " +
          "existence is not theirs to learn.",
        security: [secured],
        params: reportScheduleIdParamsSchema,
        response: {
          200: reportScheduleResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getReportSchedule,
  );

  fastify.put<{ Params: { id: string }; Body: ScheduleBody }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Rewrite a schedule",
        operationId: "replaceReportSchedule",
        description:
          "Every gate that ran on creation runs again — an edit that skipped them would be the " +
          "way to point a schedule at a report the operator may not run. The next firing is " +
          "re-armed from now, so a changed send time takes effect at the new time rather than " +
          "delivering once more at the old one. One of another organisation, which the caller " +
          "may read, is 403 `report_schedule.of_another_organization`, here and on the two " +
          "writes below. Recipients who may not run the report are named, all of them, in " +
          "`details.recipients`.",
        security: [secured],
        params: reportScheduleIdParamsSchema,
        body: updateReportScheduleBodySchema,
        response: {
          200: reportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    putReportSchedule,
  );

  fastify.patch<{ Params: { id: string }; Body: { enabled: boolean } }>(
    "/:id/enabled",
    {
      schema: {
        tags,
        summary: "Switch a schedule on or off",
        operationId: "setReportScheduleEnabled",
        description:
          "Off keeps the schedule and its history and records when and why it stopped. A " +
          "schedule that simply went quiet is the absence nobody notices, which is what this " +
          "endpoint exists to make impossible.",
        security: [secured],
        params: reportScheduleIdParamsSchema,
        body: toggleReportScheduleBodySchema,
        response: {
          200: reportScheduleResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchReportScheduleEnabled,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Delete a schedule",
        operationId: "deleteReportSchedule",
        description: "Its firing history goes with it. Switching it off keeps both.",
        security: [secured],
        params: reportScheduleIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteReportScheduleEndpoint,
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/:id/runs",
    {
      schema: {
        tags,
        summary: "What this schedule has actually done",
        operationId: "listReportScheduleRuns",
        description:
          "Newest first. A firing that went nowhere is a row with its reason, not a gap in a " +
          "sequence — which is what makes “why did nobody get the Monday report” " +
          "answerable a week later.",
        security: [secured],
        params: reportScheduleIdParamsSchema,
        querystring: reportScheduleRunsQuerySchema,
        response: {
          200: reportScheduleRunsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getReportScheduleRuns,
  );
}
