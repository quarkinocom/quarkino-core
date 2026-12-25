import type { FastifyInstance } from "fastify";
import { getOperators } from "../../controllers/helpdesk/admin-operators.controller.js";
import {
  operatorListQuerySchema,
  operatorListResponseSchema,
} from "../../models/helpdesk/admin-operators.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { OperatorQuery } from "../../services/helpdesk/routing/operators.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

/**
 * "Who can take this?" (#183): the operators of the acting organisation who
 * may work a conversation or a team's queue, for the desk's transfer and
 * assignment dialogs. Guarded by the desk's read (`helpdesk_conversations.list`)
 * and refused in the service to anybody without `helpdesk:work` (an overseer
 * reads conversations, works none), not by `departments.*`. Mounted only where the opt-in `helpdesk` module runs.
 */
export default function adminHelpdeskOperatorRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: OperatorQuery }>(
    "/operators",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.list",
        "GET /admin/helpdesk/operators",
      ),
      schema: {
        tags: [tag],
        summary: "Who may take a conversation, or a team's work",
        operationId: "listHelpdeskOperators",
        description:
          "The operators of the organisation `X-Organization` names who may work it in the team " +
          "it would end up in (`departmentId`, else the conversation's): `helpdesk:work` there, " +
          "and on that team when it has one. That is the assignment's own test: `POST " +
          "…/assign` accepts whoever is listed and refuses anyone else (422 " +
          "`helpdesk.assignee_not_eligible`). Each says what they declared, whether a heartbeat " +
          "keeps them present, their live chats against their limit (their own, else the " +
          "team's, else 3, with which), and `takesChatNow`, the transfer's own test (ONLINE, " +
          "present, under their own limit): false is `POST …/transfer`'s 422 " +
          "`helpdesk.transfer_target_unavailable`. For a team, `team.takesChatNow` says whether " +
          "a transfer to the team is taken (somebody other than the caller can take it). Names " +
          "only: no address and no phone. Ordered by name, then id; paged. A conversation the " +
          "caller cannot see is 404 `helpdesk.conversation_not_found`; another organisation's " +
          "team is 404 `department.not_found`. Writes nothing. Asks " +
          "`helpdesk_conversations.list` and `helpdesk:work` (403 for an overseer without it).",
        "x-stability": STABILITY,
        security: sec,
        querystring: operatorListQuerySchema,
        response: {
          200: operatorListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getOperators,
  );
}
