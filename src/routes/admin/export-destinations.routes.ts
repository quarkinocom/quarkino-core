import type { FastifyInstance } from "fastify";
import {
  createDestinationHandler,
  deleteDestinationHandler,
  getDestinationHandler,
  listDestinationsHandler,
  updateDestinationHandler,
  type CreateDestinationBody,
  type UpdateDestinationBody,
} from "../../controllers/export/export-destination.controller.js";
import {
  createExportDestinationBodySchema,
  exportDestinationListResponseSchema,
  exportDestinationResponseSchema,
  updateExportDestinationBodySchema,
} from "../../models/export/export.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Where a scheduled export may deliver (M57 T57.10, #370).
 *
 * ## Its own resource in the permission catalogue, not an action on `settings`
 *
 * A destination holds a credential to somebody else's storage, and pointing a
 * nightly file at a different bucket is the most consequential edit on this
 * whole surface — it silently redirects a standing disclosure and looks
 * identical from every screen except the audit log. That is not the same right
 * as changing a currency symbol, so it is not the same permission.
 *
 * ## No endpoint returns a credential, in any shape
 *
 * Not the secret, not the sealed blob, not a masked form of either. What comes
 * back is a truncated digest of the access key ID, which is enough to tell two
 * destinations apart and no help at all in using one.
 */
export default function adminExportDestinationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-export-destinations"];
  const idParams = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", maxLength: 64 } },
  } as const;

  fastify.get(
    "/",
    {
      onRequest: fastify.requirePermission(
        "export_destinations.list",
        "GET /admin/export-destinations",
      ),
      schema: {
        tags,
        summary: "Where scheduled exports may deliver",
        operationId: "listExportDestinations",
        description:
          "The destinations this organisation has configured. Never a credential — each row " +
          "carries a truncated fingerprint of its access key id, which is enough to tell two " +
          "apart and no help in using one. Unpaginated: the ceiling is the number of buckets " +
          "one organisation delivers to.",
        security: [secured],
        response: { 200: exportDestinationListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    listDestinationsHandler,
  );

  fastify.post<{ Body: CreateDestinationBody }>(
    "/",
    {
      onRequest: fastify.requirePermission(
        "export_destinations.create",
        "POST /admin/export-destinations",
      ),
      schema: {
        tags,
        summary: "Add a delivery destination",
        operationId: "createExportDestination",
        description:
          "The endpoint must be `https` and must resolve to a publicly routable address. Both " +
          "refusals are absolute: a scheduled export runs unattended with a file of real data, " +
          "so plaintext transport and an endpoint inside the private network are not options " +
          "that can be switched on. The credential is sealed on arrival and is never returned.",
        security: [secured],
        body: createExportDestinationBodySchema,
        response: {
          201: exportDestinationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    createDestinationHandler,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission(
        "export_destinations.view",
        "GET /admin/export-destinations/:id",
      ),
      schema: {
        tags,
        summary: "One delivery destination",
        operationId: "getExportDestination",
        security: [secured],
        params: idParams,
        response: {
          200: exportDestinationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDestinationHandler,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateDestinationBody }>(
    "/:id",
    {
      onRequest: fastify.requirePermission(
        "export_destinations.edit",
        "PATCH /admin/export-destinations/:id",
      ),
      schema: {
        tags,
        summary: "Change a destination",
        operationId: "updateExportDestination",
        description:
          "Changing the endpoint, bucket or path prefix writes an audit entry naming BOTH " +
          "values — this is the edit that redirects a standing disclosure without looking any " +
          "different from a screen. The credential moves as a pair or not at all.",
        security: [secured],
        params: idParams,
        body: updateExportDestinationBodySchema,
        response: {
          200: exportDestinationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    updateDestinationHandler,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission(
        "export_destinations.destroy",
        "DELETE /admin/export-destinations/:id",
      ),
      schema: {
        tags,
        summary: "Remove a destination",
        operationId: "deleteExportDestination",
        description:
          "Refused while a schedule still delivers here, with the number named. The foreign key " +
          "would refuse it too, but with no schedule in the message and nothing an operator " +
          "could act on.",
        security: [secured],
        params: idParams,
        response: {
          204: { type: "null", description: "Removed." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteDestinationHandler,
  );
}
