import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  bulkActionsResponseSchema,
  bulkResourceParamsSchema,
  bulkRunBodySchema,
  bulkRunResponseSchema,
} from "../../models/admin/admin-bulk.schemas.js";
import { getBulkActions, postBulkAction } from "../../controllers/admin/admin-bulk.controller.js";

/**
 * Bulk actions (M21 T21.5). Any authenticated admin may call these; the service
 * gates each request on the target resource + action capability. A bulk POST is
 * a mutation under `/admin`, so it also inherits the M20 step-up wall when the
 * acting admin's 2FA policy is `required`.
 */
export default function adminBulkRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { resource: string } }>(
    "/:resource/actions",
    {
      schema: {
        tags: ["admin-bulk"],
        summary: "List the bulk actions the admin may run on a resource",
        operationId: "listBulkActions",
        description:
          "The actions of `users` are the instance's: an operator who does not speak for it is " +
          "403 `user.instance_only`. Every other resource answers.",
        security: [{ cookieAuth: [] }],
        params: bulkResourceParamsSchema,
        response: { 200: bulkActionsResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getBulkActions,
  );

  fastify.post<{
    Params: { resource: string };
    Body: { action: string; ids: string[]; params?: Record<string, unknown>; dryRun?: boolean };
  }>(
    "/:resource",
    {
      schema: {
        tags: ["admin-bulk"],
        summary: "Run a bulk action across ids (partial-success, per-record results)",
        operationId: "runBulkAction",
        description:
          "Runs a registered, capability-gated action for each id in isolation. Returns HTTP 200 " +
          "with per-record `results` even when some ids fail. `dryRun` rehearses: it answers which ids would succeed and which would fail, with the real run's keys, and writes nothing. " +
          "The resource `users` is the instance's: an operator who does not speak for it is 403 " +
          "`user.instance_only`.",
        security: [{ cookieAuth: [] }],
        params: bulkResourceParamsSchema,
        body: bulkRunBodySchema,
        response: {
          200: bulkRunResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    postBulkAction,
  );
}
