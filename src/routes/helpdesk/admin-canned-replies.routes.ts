import type { FastifyInstance } from "fastify";
import {
  deleteCannedReplyById,
  getCannedReplies,
  patchCannedReplyById,
  postCannedReply,
} from "../../controllers/helpdesk/admin-canned-replies.controller.js";
import {
  cannedReplyListQuerySchema,
  cannedReplyListResponseSchema,
  cannedReplyParamsSchema,
  cannedReplyResponseSchema,
  createCannedReplyBodySchema,
  patchCannedReplyBodySchema,
} from "../../models/helpdesk/canned-replies.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CannedReplyInput,
  CannedReplyListQuery,
  CannedReplyPatch,
} from "../../services/helpdesk/canned/canned-reply.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const WHO_NOTE =
  " Always the replies of the organisation `X-Organization` names. A personal reply is its " +
  "owner's alone (`helpdesk:work`); a shared one is the organisation's, or one team's, and is " +
  "written with `helpdesk:configure`. Seen: one's own, the organisation's shared ones, and a " +
  "team's where one is on the team (with `helpdesk:configure` or `helpdesk:oversee`, every " +
  "team's).";
const NOT_FOUND_NOTE =
  " A reply the caller does not see is the same 404 `helpdesk.canned_reply_not_found` as one " +
  "that does not exist; one they see and may not change is 403.";

/**
 * An organisation's canned replies (#182 C11, `ticketing-technical.md` §5.3).
 * Each route is guarded per reply in the service, since one path serves both
 * a personal reply (`helpdesk:work`) and a shared one (`helpdesk:configure`):
 * `x-authorization: target` (`src/services/authz/route-authorization.ts`).
 */
export default function adminHelpdeskCannedReplyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: CannedReplyListQuery }>(
    "/canned-replies",
    {
      schema: {
        tags: [tag],
        summary: "List the canned replies the caller sees (paginated)",
        operationId: "listHelpdeskCannedReplies",
        description:
          "The composer's list: `q` finds text in the shortcut or the title, `kind` keeps the " +
          "caller's own or the shared ones, `departmentId` one team's. By `shortcut` by default. " +
          "Each reply says whether the caller may change it (`editable`). Needs `helpdesk:work`, " +
          "`helpdesk:configure` or `helpdesk:oversee`; reading writes nothing." +
          WHO_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: cannedReplyListQuerySchema,
        response: {
          200: cannedReplyListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getCannedReplies,
  );

  fastify.post<{ Body: CannedReplyInput }>(
    "/canned-replies",
    {
      schema: {
        tags: [tag],
        summary: "Write a canned reply",
        operationId: "createHelpdeskCannedReply",
        description:
          "`shared: false` (the default) is the caller's own, with `helpdesk:work`; `shared: " +
          "true` is the organisation's, with `helpdesk:configure`, optionally for one active team " +
          "(`departmentId`; 422 `helpdesk.department_inactive` otherwise, and 422 " +
          "`helpdesk.canned_team_needs_shared` on a personal one). A shortcut already used by the " +
          "caller, or by another shared reply of the organisation, is 409 " +
          "`helpdesk.canned_shortcut_taken`. A shared reply's writing is audited." +
          WHO_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: createCannedReplyBodySchema,
        response: {
          201: cannedReplyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCannedReply,
  );

  fastify.patch<{ Params: { id: string }; Body: CannedReplyPatch }>(
    "/canned-replies/:id",
    {
      schema: {
        tags: [tag],
        summary: "Change a canned reply",
        operationId: "updateHelpdeskCannedReply",
        description:
          "Its shortcut, title, text, or (a shared one's) team. A personal reply stays personal " +
          "and a shared one shared. The same 409 and 422 as writing one. A shared reply's change " +
          "is audited." +
          WHO_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: cannedReplyParamsSchema,
        body: patchCannedReplyBodySchema,
        response: {
          200: cannedReplyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchCannedReplyById,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/canned-replies/:id",
    {
      schema: {
        tags: [tag],
        summary: "Delete a canned reply",
        operationId: "deleteHelpdeskCannedReply",
        description:
          "For good: a message already sent with it keeps its text. A shared reply's deletion is " +
          "audited." +
          WHO_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: cannedReplyParamsSchema,
        response: {
          204: { type: "null", description: "Deleted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteCannedReplyById,
  );
}
