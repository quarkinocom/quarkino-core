import type { FastifyInstance } from "fastify";
import {
  getSubmission,
  getSubmissions,
  patchSubmission,
  patchSubmissionStatus,
  postSubmissionReply,
} from "../../controllers/form/form-submission.controller.js";
import {
  listSubmissionsQuerySchema,
  markReadBodySchema,
  replyBodySchema,
  statusUpdateBodySchema,
  submissionDetailResponseSchema,
  submissionIdParamsSchema,
  submissionListResponseSchema,
} from "../../models/form/form-submission.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  ListSubmissionsQuery,
  MarkReadBody,
  ReplyBody,
  UpdateStatusBody,
} from "../../models/form/form-submission.types.js";

/**
 * Admin management of received submissions: list/filter, read a single one
 * with its answers and reply thread, flag read/unread, and reply (which emails
 * the submitter). Every route is admin-guarded.
 */
export default function adminSubmissionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("submissions.list", "submissions.list");
  const can_view = fastify.requirePermission("submissions.view", "submissions.view");
  const can_edit = fastify.requirePermission("submissions.edit", "submissions.edit");
  const can_process = fastify.requirePermission("submissions.process", "submissions.process");

  fastify.get<{ Querystring: ListSubmissionsQuery }>(
    "/",
    {
      onRequest: can_list,
      // #560 — naming somebody other than yourself in `?ownerId=` needs the
      // supervisory permission. A preHandler, so it reads the validated query.
      preHandler: fastify.requireSupervisionToNameAnother("GET /admin/submissions"),
      schema: {
        tags: ["admin"],
        summary: "List submissions (filter by form/type, read state and submitter)",
        operationId: "listSubmissions",
        description: "Paginated, newest first. Filter with formSlug and isRead.",
        security: [{ cookieAuth: [] }],
        querystring: listSubmissionsQuerySchema,
        response: {
          200: submissionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getSubmissions,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "Get a submission with its answers and reply thread",
        operationId: "getSubmission",
        security: [{ cookieAuth: [] }],
        params: submissionIdParamsSchema,
        response: {
          200: submissionDetailResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSubmission,
  );

  fastify.patch<{ Params: { id: string }; Body: MarkReadBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin"],
        summary: "Flag a submission read/unread",
        operationId: "markSubmissionRead",
        security: [{ cookieAuth: [] }],
        params: submissionIdParamsSchema,
        body: markReadBodySchema,
        response: {
          200: submissionDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchSubmission,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateStatusBody }>(
    "/:id/status",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin"],
        summary: "Set a submission's lead status (NEW/IN_PROGRESS/CLOSED/ARCHIVED)",
        operationId: "updateSubmissionStatus",
        security: [{ cookieAuth: [] }],
        params: submissionIdParamsSchema,
        body: statusUpdateBodySchema,
        response: {
          200: submissionDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchSubmissionStatus,
  );

  fastify.post<{ Params: { id: string }; Body: ReplyBody }>(
    "/:id/replies",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin"],
        summary: "Reply to a submission (saved + emailed to the submitter)",
        operationId: "replyToSubmission",
        security: [{ cookieAuth: [] }],
        params: submissionIdParamsSchema,
        body: replyBodySchema,
        response: {
          201: submissionDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postSubmissionReply,
  );
}
