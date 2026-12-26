import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteUploadPolicyById,
  getUploadPolicies,
  getUploadPolicyById,
  patchUploadPolicy,
  postUploadPolicy,
  postUploadPolicyRegeneration,
  postUploadPolicySimulation,
} from "../../controllers/media/upload-policy.controller.js";
import {
  createUploadPolicyBodySchema,
  listUploadPoliciesQuerySchema,
  updateUploadPolicyBodySchema,
  uploadPolicyIdParamsSchema,
  uploadPolicyListResponseSchema,
  uploadPolicyReadResponseSchema,
  uploadPolicyResponseSchema,
  regenerationAcceptedSchema,
  simulateUploadBodySchema,
  simulateUploadResponseSchema,
} from "../../models/media/upload-policy.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateUploadPolicyBody,
  UpdateUploadPolicyBody,
} from "../../models/media/upload-policy.types.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { UploadSimulationInput } from "../../services/media/policy-enforcement.js";

/**
 * Named upload policies (M36 T36.1d).
 *
 * Gated on `media.config` throughout — not on `media.create`. Uploading a file
 * and deciding what any file may be are different rights: the second is what
 * the first is checked against, and an operator who may add a photo to the
 * library should not thereby be able to let anybody upload an executable.
 */
export default function adminUploadPolicyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("media.list", "media.list");
  const can_view = fastify.requirePermission("media.view", "media.view");
  const can_config = instanceWrite(fastify, "media.config", "media.config");

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "List upload policies (paginated)",
        operationId: "listUploadPolicies",
        security: [{ cookieAuth: [] }],
        querystring: listUploadPoliciesQuerySchema,
        response: {
          200: uploadPolicyListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getUploadPolicies,
  );

  fastify.post<{ Body: CreateUploadPolicyBody }>(
    "/",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Create an upload policy",
        operationId: "createUploadPolicy",
        description:
          "Sizes are whole numbers of BYTES, never megabytes. `kindMaxBytes` overrides `maxBytes` " +
          "for the asset kinds it names, which is how one policy expresses a different ceiling " +
          "for an image, a video and a document. `key` cannot be changed afterwards — it is the " +
          "address every field configuration points at.",
        security: [{ cookieAuth: [] }],
        body: createUploadPolicyBodySchema,
        response: {
          201: uploadPolicyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postUploadPolicy,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Get an upload policy, with how many assets were accepted under it",
        operationId: "getUploadPolicy",
        security: [{ cookieAuth: [] }],
        params: uploadPolicyIdParamsSchema,
        response: {
          200: uploadPolicyReadResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getUploadPolicyById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateUploadPolicyBody }>(
    "/:id",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Change an upload policy",
        operationId: "updateUploadPolicy",
        description:
          "Applies to SUBSEQUENT uploads only; assets already accepted keep the policy they " +
          "passed. Every change is audited with the limits before and after, because loosening " +
          "a policy is as security-relevant as granting a permission.",
        security: [{ cookieAuth: [] }],
        params: uploadPolicyIdParamsSchema,
        body: updateUploadPolicyBodySchema,
        response: {
          200: uploadPolicyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchUploadPolicy,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Delete an upload policy (refused for a system one, or one still in use)",
        operationId: "deleteUploadPolicy",
        security: [{ cookieAuth: [] }],
        params: uploadPolicyIdParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteUploadPolicyById,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/regenerate",
    {
      onRequest: can_config,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Rebuild the renditions of every asset this policy accepted",
        operationId: "regenerateUploadPolicyRenditions",
        description:
          "Queued and answered 202: regenerating a library is a sustained CPU load over " +
          "thousands of images. The job is resumable and safe to re-run — an asset already " +
          "carrying the declared renditions is skipped — and the originals are never modified. " +
          "The operator is notified on completion with processed/skipped/failed counts.",
        security: [{ cookieAuth: [] }],
        params: uploadPolicyIdParamsSchema,
        response: {
          202: regenerationAcceptedSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postUploadPolicyRegeneration,
  );
  /**
   * "Would this file be accepted, and why not" (M56 T56.3, #213).
   *
   * An upload failure was a 4xx with no way to ask in advance. This turns it
   * into a self-serve answer — and it answers with the SAME functions the real
   * upload composes, in the same order, so it cannot promise an acceptance the
   * upload then refuses.
   *
   * POST rather than GET because a filename is the caller's data and a query
   * string reaches access logs, `Referer` headers and browser history.
   */
  fastify.post<{ Params: { id: string }; Body: UploadSimulationInput }>(
    "/:id/simulate",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-upload-policies"],
        summary: "Would this file be accepted by this policy, and if not, why not",
        operationId: "simulateUploadPolicy",
        description:
          "Runs the real acceptance path over a DESCRIPTION of a file. `accepted: true` means " +
          "accepted by every rule that can be decided without the file itself — the byte-content " +
          "checks cannot run, and `checksNotEvaluated` names them on every answer. A refusal " +
          "carries the same message key and the same parameters the upload would return, so a " +
          "client renders one sentence for both paths.",
        security: [{ cookieAuth: [] }],
        params: uploadPolicyIdParamsSchema,
        body: simulateUploadBodySchema,
        response: {
          200: simulateUploadResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postUploadPolicySimulation,
  );
}
