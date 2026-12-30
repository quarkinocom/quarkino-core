import type { FastifyInstance } from "fastify";
import {
  getHelpdeskTeams,
  getOperators,
  putOperatorChatLimit,
} from "../../controllers/helpdesk/admin-operators.controller.js";
import {
  chatLimitBodySchema,
  chatLimitResponseSchema,
  helpdeskTeamListResponseSchema,
  operatorListQuerySchema,
  operatorListResponseSchema,
  operatorParamsSchema,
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
 * reads conversations, works none), not by `departments.*`. And an operator's own chat limit, set with
 * `helpdesk:configure` (`helpdesk_settings.edit`), the right over every other
 * concurrency setting (`livechat-product.md` §7.2, §7.4). Mounted only where
 * the opt-in `helpdesk` module runs.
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
          "…/assign` by a holder of `helpdesk:assign` accepts whoever is listed and refuses anyone " +
          "else (422 `helpdesk.assignee_not_eligible`); an agent handing over the chat they serve " +
          "is held to `takesChatNow` there too. Each says what they declared, whether a heartbeat " +
          "keeps them present, their live chats against their limit (their own, else the " +
          "team's, else 3, with which), and `takesChatNow`, the transfer's own test (ONLINE, " +
          "present, under that same limit): false is `POST …/transfer`'s 422 " +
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

  fastify.get(
    "/departments",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.list",
        "GET /admin/helpdesk/departments",
      ),
      schema: {
        tags: [tag],
        summary: "The teams a conversation may be moved to",
        operationId: "listHelpdeskTeams",
        description:
          "Every active team of the organisation `X-Organization` names, in its own order: what " +
          "`departmentId` of an assignment and `toDepartmentId` of a transfer accept. `name` is " +
          "by locale, as on `GET /admin/helpdesk/me`. Asks `helpdesk_conversations.list` and " +
          "`helpdesk:work`, not `departments.list`: an agent who hands over the chat they serve " +
          "names a team too. Not paged: an organisation's teams are a handful. Writes nothing.",
        "x-stability": STABILITY,
        security: sec,
        response: { 200: helpdeskTeamListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getHelpdeskTeams,
  );

  fastify.put<{ Params: { userId: string }; Body: { maxConcurrentChats: number | null } }>(
    "/operators/:userId/chat-limit",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_settings.edit",
        "PUT /admin/helpdesk/operators/:userId/chat-limit",
      ),
      schema: {
        tags: [tag],
        summary: "Set how many live chats an operator serves at once",
        operationId: "putHelpdeskOperatorChatLimit",
        description:
          "The operator's own chat limit in the organisation `X-Organization` names, whatever " +
          "team a chat comes from: routing and a claim hand them no chat past it (409 " +
          "`helpdesk.over_capacity` on a claim), and a transfer to them is refused at it. Null " +
          "removes it: routing, a claim and a transfer then take the team's limit, else 3. The " +
          "operator reads it, and where it " +
          "comes from, on `GET /admin/helpdesk/me`, and cannot set it. Somebody who cannot work " +
          "this organisation's helpdesk (no active membership here, or no `helpdesk:work`), " +
          "another organisation's operator included, is 404 `helpdesk.operator_not_found`. A " +
          "change is audited (`helpdesk.operator.chat_limit_updated`, before and after) and asks " +
          "routing to pass over the operator's teams; the same value again changes nothing. " +
          "Asks `helpdesk_settings.edit`, which `helpdesk:configure` grants.",
        "x-stability": STABILITY,
        security: sec,
        params: operatorParamsSchema,
        body: chatLimitBodySchema,
        response: {
          200: chatLimitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    putOperatorChatLimit,
  );
}
