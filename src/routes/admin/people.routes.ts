import type { FastifyInstance } from "fastify";
import { getOnePerson, getPeople } from "../../controllers/user/people.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  peopleListQuerySchema,
  peopleListResponseSchema,
  personParamsSchema,
  personResponseSchema,
} from "../../models/user/people.schemas.js";
import type { PeopleSort } from "../../repositories/user/person-reach.repository.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * The people of the acting organisation (#222). The accounts are at
 * `/admin/users`, for whoever speaks for the instance.
 */
export default function adminPeopleRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: PageRequest & { q?: string; sort?: PeopleSort } }>(
    "/",
    {
      onRequest: fastify.requirePermission("users.list", "GET /admin/people"),
      schema: {
        tags: ["admin-people"],
        "x-stability": "experimental",
        summary: "The people of this organisation",
        operationId: "listPeople",
        description:
          "Everybody who has done something in the organisation the operator is acting in, signed " +
          "in as themselves (an order, a form, a case, a comment, a message to the helpdesk, a " +
          "membership), and those its operators entered as new accounts. A draft, a ticket opened " +
          "for somebody and an address somebody typed tie nobody. The answer is the same whoever " +
          "asks. Contact details are the organisation's own; the account itself is at " +
          "`GET /admin/users/{id}`, for the instance's own operators.",
        security: [{ cookieAuth: [] }],
        querystring: peopleListQuerySchema,
        response: { 200: peopleListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getPeople,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission("users.view", "GET /admin/people/:id"),
      schema: {
        tags: ["admin-people"],
        "x-stability": "experimental",
        summary: "One of this organisation's people",
        operationId: "getPerson",
        description:
          "What the list says of them, with each module's full figures. 404 `user.not_found` for " +
          "somebody who has done nothing here, exactly as for an id nobody has.",
        security: [{ cookieAuth: [] }],
        params: personParamsSchema,
        response: {
          200: personResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getOnePerson,
  );
}
