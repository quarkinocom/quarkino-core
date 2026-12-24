import type { FastifyInstance } from "fastify";
import {
  getSupportVisit,
  getSupportVisits,
} from "../../controllers/admin/support-visit.controller.js";
import {
  listSupportVisitsQuerySchema,
  supportVisitDetailResponseSchema,
  supportVisitListResponseSchema,
  supportVisitPageQuerySchema,
  visitIdParamsSchema,
} from "../../models/admin/support-visit.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListSupportVisitsQuery } from "../../services/security/support-visit.service.js";

/**
 * What support DID, per visit (M64 T64.2, #171).
 *
 * F3: the rows have been here since M34 and the question was not askable. There
 * is no new table behind this — a visit is its own audit rows, grouped by the
 * id the token carries.
 *
 * 🔒 `audit.list` / `audit.view`. See the controller for why this is the audit
 * grant and not `supervision:read`.
 */
export default function adminSupportVisitRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: ListSupportVisitsQuery }>(
    "/",
    {
      onRequest: fastify.requirePermission("audit.list", "GET /admin/support-visits"),
      schema: {
        tags: ["admin-audit"],
        summary: "List support visits, newest first",
        operationId: "listSupportVisits",
        description:
          "One row per support session that was started, with who went in, whose account it " +
          "was, which KIND of visit it was, and how many audited actions it produced. Every " +
          "row carries `recording`, which states what is and is not recorded: an action count " +
          "of zero means no action was recorded, never that nothing happened. The visits are those " +
          "started in the acting organisation, as the audit log's rows are; the root organisation, " +
          "and the permission held across organisations, read every one.",
        security: [{ cookieAuth: [] }],
        querystring: listSupportVisitsQuerySchema,
        response: {
          200: supportVisitListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getSupportVisits,
  );

  fastify.get<{ Params: { visitId: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:visitId",
    {
      onRequest: fastify.requirePermission("audit.view", "GET /admin/support-visits/:visitId"),
      schema: {
        tags: ["admin-audit"],
        summary: "Every audited action taken during one support visit, in order",
        operationId: "getSupportVisit",
        description:
          "The visit's own audit rows, oldest first, bounded by the visit rather than by time — " +
          "two sessions five minutes apart do not merge. An act taken by the same operator " +
          "OUTSIDE any visit carries no visit id and cannot appear here. A visit outside the reach " +
          "the list has is the 404 of an unknown one.",
        security: [{ cookieAuth: [] }],
        params: visitIdParamsSchema,
        querystring: supportVisitPageQuerySchema,
        response: {
          200: supportVisitDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSupportVisit,
  );
}
