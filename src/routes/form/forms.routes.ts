import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import { getFormBySlug } from "../../controllers/form/form-public.controller.js";
import {
  postFormFieldUpload,
  postSubmission,
} from "../../controllers/form/form-submission.controller.js";
import { publicFormSchema, slugParamsSchema } from "../../models/form/form.schemas.js";
import { formFileUploadResponseSchema } from "../../models/media/media.schemas.js";
import {
  submitAcceptedResponseSchema,
  submitFormBodySchema,
} from "../../models/form/form-submission.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { SubmitFormBody } from "../../models/form/form-submission.types.js";

/**
 * Public, tokenless form endpoints for the frontend. Only PUBLISHED forms
 * resolve; anything else 404s. Submission accepts an optional token — a
 * logged-in submitter's request is linked to their account.
 */
export default function formRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { slug: string } }>(
    "/:slug",
    {
      schema: {
        tags: ["forms"],
        summary: "Get a published form definition by slug",
        operationId: "getPublicForm",
        description:
          "Returns the form's fields, options, and validation hints so the frontend can render it. " +
          "No auth required. DRAFT/DISABLED forms 404.",
        params: slugParamsSchema,
        response: { 200: publicFormSchema, 400: errorRef, 404: errorRef },
      },
    },
    getFormBySlug,
  );

  fastify.post<{ Params: { slug: string }; Body: SubmitFormBody }>(
    "/:slug/submissions",
    {
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["forms"],
        summary: "Submit a form (guest or logged-in)",
        operationId: "submitForm",
        description:
          "Validates the answers against the form and stores the submission. If a valid session " +
          "cookie is present the submission is linked to that user. Sends an acknowledgement email. " +
          "Returns 422 with a per-field error map on validation failure.",
        params: slugParamsSchema,
        body: submitFormBodySchema,
        response: {
          201: submitAcceptedResponseSchema,
          400: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
      config: {
        // Bound public-form abuse without blocking legitimate resubmits.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
        abuseActions: ["engagement.form_submission"],
        abuseFailureStatuses: [400, 422, 429],
      },
    },
    postSubmission,
  );

  fastify.post<{ Params: { slug: string; fieldKey: string } }>(
    "/:slug/upload/:fieldKey",
    {
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["forms"],
        summary: "Upload a file for a form FILE field (step one of a two-step submit)",
        operationId: "uploadFormFile",
        description:
          "Accepts a single image or PDF (multipart/form-data, field: file), stores it, and returns " +
          "{ assetId, kind, url }. Submit the returned assetId as the FILE field's value.",
        params: {
          type: "object",
          required: ["slug", "fieldKey"],
          properties: { slug: { type: "string" }, fieldKey: { type: "string" } },
        },
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: {
            name: "file",
            description:
              "An image or a PDF, for the form's file field. The answer carries the `assetId` to submit as the field's value.",
          },
        }),
        response: {
          201: formFileUploadResponseSchema,
          400: errorRef,
          404: errorRef,
          415: errorRef,
          413: errorRef,
          422: errorRef,
          409: errorRef,
        },
      },
      config: {
        rateLimit: { max: 20, timeWindow: "10 minutes" },
        abuseActions: ["media.public_upload"],
        abuseFailureStatuses: [400, 413, 415, 422, 429],
      },
    },
    postFormFieldUpload,
  );
}
