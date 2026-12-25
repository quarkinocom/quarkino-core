import type { FastifyInstance } from "fastify";
import {
  postChatConversion,
  postChatEnd,
  postChatTransfer,
} from "../../controllers/helpdesk/admin-chat.controller.js";
import {
  convertBodySchema,
  transferBodySchema,
  transferResponseSchema,
} from "../../models/helpdesk/admin-chat.schemas.js";
import {
  conversationDetailResponseSchema,
  conversationIdParamsSchema,
} from "../../models/helpdesk/admin-conversations.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ConvertInput } from "../../services/helpdesk/chat/lifecycle/convert.service.js";
import type { TransferInput } from "../../services/helpdesk/chat/lifecycle/transfer.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " Acts in the organisation `X-Organization` names, on a conversation the caller may see " +
  "there; one outside that is the same 404 `helpdesk.conversation_not_found` as one that does " +
  "not exist. Another organisation's (`helpdesk:oversee@all_orgs`) is 403 " +
  "`helpdesk.cross_organization_write`, its own operators' to do.";
const ANSWERS_DETAIL = " Answers the conversation as `GET` does.";

/**
 * A live chat's operator writes (#183 D6, `livechat-technical.md` §3.2, §4.5,
 * §4.6): end, transfer, convert to a ticket, under `/admin/helpdesk`. Mounted
 * only where the opt-in `helpdesk` module runs.
 */
export default function adminHelpdeskChatRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.post<{ Params: { id: string } }>(
    "/conversations/:id/end",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "POST /admin/helpdesk/conversations/:id/end",
      ),
      schema: {
        tags: [tag],
        summary: "End a live chat",
        operationId: "endHelpdeskChat",
        description:
          "Ends the conversation's live session (`endedBy: agent`): the one the caller serves, or " +
          "with `helpdesk:assign` anybody's, a queued one included; somebody else's without it is " +
          "409 `helpdesk.not_assigned_to_you`, and nothing live is 409 `helpdesk.chat_not_live`. " +
          "The visitor is told on the thread (a public `chat_ended` event, with `missed` when no " +
          "agent answered) and the session records its end. The conversation stays open for " +
          "`helpdesk_chat_reopen_minutes`, so the visitor may continue and the chat may still be " +
          "converted; the idle sweep closes it after that. Audited." +
          SCOPE_NOTE +
          ANSWERS_DETAIL,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postChatEnd,
  );

  fastify.post<{ Params: { id: string }; Body: TransferInput }>(
    "/conversations/:id/transfer",
    {
      schema: {
        tags: [tag],
        summary: "Transfer a live chat to another agent or team",
        operationId: "transferHelpdeskChat",
        description:
          "`helpdesk:assign`, or `helpdesk:work` handing over the chat the caller serves (decided " +
          "under the conversation's lock: of two transfers at once by its agent, the second is 409 " +
          "`helpdesk.not_assigned_to_you`). To an agent: they must be ONLINE, present, able to " +
          "work it there and under their chat limit (their own, else the limit of the team the " +
          "chat goes to, else 3: the one routing and a claim count); to a team: somebody on it " +
          "other than the caller must be; else 422 `helpdesk.transfer_target_unavailable`. A " +
          "lead who means to go past the limit assigns (`POST …/assign`), which does not count " +
          "it. A team must be the " +
          "organisation's and active (422 `helpdesk.department_inactive`); an agent must be able " +
          "to work it in the team it ends up with (422 `helpdesk.assignee_not_eligible`). Nothing " +
          "live is 409 `helpdesk.chat_not_live`; a chat being offered is 409 " +
          "`helpdesk.chat_transfer_refused`. To an agent the session stays ACTIVE with them; to a " +
          "team it waits QUEUED there and is routed. The note is written on the thread for the " +
          "next agent, the visitor sees a public `chat_transferred` event, and the move is " +
          "audited as an assignment and as a transfer, without the note. Answers where the chat " +
          "is now, not the conversation: the caller may no longer see it once it went to a team " +
          "they are not on." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: transferBodySchema,
        response: {
          200: transferResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postChatTransfer,
  );

  fastify.post<{ Params: { id: string }; Body: ConvertInput }>(
    "/conversations/:id/convert-to-ticket",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.create",
        "POST /admin/helpdesk/conversations/:id/convert-to-ticket",
      ),
      schema: {
        tags: [tag],
        summary: "Convert a chat to a ticket",
        operationId: "convertHelpdeskChatToTicket",
        description:
          "The conversation gets a ticket (numbered next, OPEN, source `chat`) and keeps its " +
          "thread: no message is copied. A live session ends (`endedBy: converted`); a chat that " +
          "already ended converts too. The visitor sees a public `chat_converted` event with the " +
          "ticket's number; the status move is written as an internal event. A conversation with " +
          "a ticket is 409 `helpdesk.ticket_exists`; a closed one 409 `helpdesk.closed_read_only`. " +
          "From then on a visitor's message is a reply on the ticket, never a new chat. 201; " +
          "audited." +
          SCOPE_NOTE +
          ANSWERS_DETAIL,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: convertBodySchema,
        response: {
          201: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postChatConversion,
  );
}
