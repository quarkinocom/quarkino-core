import type { FastifyInstance } from "fastify";
import { getAdminPrivacyRequests } from "../../controllers/privacy/admin-privacy-request.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  listPrivacyRequestsQuerySchema,
  listPrivacyRequestsResponseSchema,
} from "../../models/privacy/privacy-request.schemas.js";
import type { ListPrivacyRequestsQuery } from "../../services/privacy/privacy-request.service.js";

/**
 * Privacy requests, for an operator (#1470 D10). Read only.
 *
 * What an operator CAN do about one already exists and is not here: a person's
 * own request for a copy is `POST /me/data-export` (they ask, with a step-up);
 * erasing an account is `DELETE /admin/users/{id}`, which carries out the
 * erasure at once or, where a fiscal document must be kept, records it here
 * with the date it can be carried out. Nothing lets an operator start an export
 * for somebody else or bring a postponed erasure forward.
 */
export default function adminPrivacyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const list = fastify.requirePermission("users.list", "GET /admin/privacy/requests");

  fastify.get<{ Querystring: ListPrivacyRequestsQuery }>(
    "/requests",
    {
      onRequest: list,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-privacy"],
        summary: "Privacy requests: data exports and postponed erasures, with status and due date",
        operationId: "listPrivacyRequests",
        "x-instance-only": "all_orgs",
        description:
          "A person's requests for a copy of their data, and the erasures a retention obligation " +
          "postponed, newest first. An export's due date is when its built file stops being " +
          "collectable; an erasure's is when the obligation ends and it is carried out, and " +
          "`overdue` says it was due and has not been. An erasure carried out at once leaves no " +
          "request: the audit log records it. The list is the instance's: an operator acting in " +
          "another organisation is refused. There is no write here: a person asks for their own " +
          "copy with `POST /me/data-export`, and an account is erased with " +
          "`DELETE /admin/users/{id}`.",
        security: [{ cookieAuth: [] }],
        querystring: listPrivacyRequestsQuerySchema,
        response: {
          200: listPrivacyRequestsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminPrivacyRequests,
  );
}
