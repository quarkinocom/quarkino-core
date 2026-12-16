import type { FastifyInstance } from "fastify";
import { getAdminMemberships } from "../../controllers/admin/admin-customer-membership.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  listMembershipsQuerySchema,
  listMembershipsResponseSchema,
} from "../../models/membership/subscription-admin.schemas.js";
import type { ListMembershipsQuery } from "../../services/membership/admin-subscription.service.js";

/**
 * The memberships of every customer, in one list (#1470 D8). Read only, guarded
 * by `subscriptions.list` like a customer's own list. Granting and revoking
 * stay on the customer (`/admin/commerce/customers/{userId}/memberships`).
 */
export default function adminMembershipRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const list = fastify.requirePermission("subscriptions.list", "GET /admin/memberships");

  fastify.get<{ Querystring: ListMembershipsQuery }>(
    "/",
    {
      onRequest: list,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-memberships"],
        summary: "List memberships across customers, by plan, status, source and end date",
        operationId: "listMemberships",
        description:
          "The memberships of the organisation you act in, newest first. `expiringBefore` " +
          "selects those whose end is before an instant (a membership with no end never " +
          "matches); with `status=ACTIVE` it is the list of who is about to lose one. Each " +
          "row names the customer by id; their details are on the customer.",
        security: [{ cookieAuth: [] }],
        querystring: listMembershipsQuerySchema,
        response: {
          200: listMembershipsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminMemberships,
  );
}
