import type { FastifyInstance } from "fastify";
import { getAuditLogById, getAuditLogs } from "../../controllers/admin/audit.controller.js";
import {
  auditLogListResponseSchema,
  auditLogParamsSchema,
  auditLogResponseSchema,
  listAuditLogsQuerySchema,
} from "../../models/audit/audit-log.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Admin audit trail (read-only). Records of privileged admin actions are
 * written best-effort by the mutating endpoints; this exposes them, newest
 * first, with filtering. Fully admin-guarded.
 */
export default function adminAuditLogRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("audit.list", "audit.list");
  const can_view = fastify.requirePermission("audit.view", "audit.view");

  fastify.get<{
    Querystring: {
      actorId?: string;
      action?: string;
      targetType?: string;
      page?: number;
      pageSize?: number;
    };
  }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-audit"],
        summary: "List audit-log entries (paginated; filter by actor/action/targetType)",
        operationId: "listAuditLogs",
        security: [{ cookieAuth: [] }],
        querystring: listAuditLogsQuerySchema,
        response: { 200: auditLogListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getAuditLogs,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-audit"],
        summary: "One audit-log entry",
        operationId: "getAuditLog",
        description:
          "The entry the list shows, with the organisation it was recorded in and the operator " +
          "who acted as the actor in a support visit. It is read in the same reach as the list: " +
          "an entry of another organisation is the 404 an unknown id is. The file version of the " +
          "list is the export `system.audit_logs` (`POST /admin/exports`).",
        security: [{ cookieAuth: [] }],
        params: auditLogParamsSchema,
        response: {
          200: auditLogResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAuditLogById,
  );
}
