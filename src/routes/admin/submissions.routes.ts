import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  getSubmission,
  getSubmissionFile,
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
  submissionFileParamsSchema,
  submissionIdParamsSchema,
  submissionListResponseSchema,
} from "../../models/form/form-submission.schemas.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";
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
      // `?ownerId=` is the SENDER here (F-450), not a colleague's workload, so
      // naming another account needs no supervision: whoever may list leads may
      // ask "everything this customer sent", and the scope still decides which
      // of them they see. The preHandler stays so a future `createdBy` is covered.
      preHandler: fastify.requireSupervisionToNameAnother("GET /admin/submissions", {
        freeToNameOthers: ["ownerId"],
      }),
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
          200: withLabelsOnDetail(submissionDetailResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSubmission,
  );

  fastify.get<{ Params: { id: string; assetId: string } }>(
    "/:id/files/:assetId",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "Download a file a visitor attached to a submission (forced attachment)",
        operationId: "downloadSubmissionFile",
        description:
          "Opens one of the submission's own FILE answers, whether or not its upload policy is " +
          "private. Checked on every request: the session, `submissions.view`, the organisation " +
          "of the submission and that the file belongs to it. Recorded in the audit log; when that record cannot be " +
          "written, 503 and none of the file.",
        security: [{ cookieAuth: [] }],
        params: submissionFileParamsSchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The file, as an attachment under its own type."),
          401: errorRef,
          403: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    getSubmissionFile,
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
        description:
          "409 `form.reply_needs_an_email` when the sender gave a phone and no email: there is no " +
          "address to mail, and nothing is saved.",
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
          409: errorRef,
        },
      },
    },
    postSubmissionReply,
  );
}
